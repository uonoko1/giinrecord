import { createHash } from "node:crypto";
import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { isoDate, SHIGA_ASSEMBLY } from "./site.ts";
import { legendOf, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
// 氏名の突き合わせの規則は 8 県で共通（#636）。滋賀の PDF の氏名はフルネーム（縦書き 1 文字 1 アイテム）。
import { localNameKey as nameKey, matchBySubsequence as matchName, type NameMatch } from "../name-match.ts";
import { readByPublishedCounts } from "../published-counts.ts";
import { matchShigaName } from "./roster.ts";

export { nameKey, matchName };

/**
 * 滋賀県議会の表決 PDF の行 → LocalRollCall（Issue #741）。
 *
 * - 滋賀は `brokenGlyph` が実データで立つ最初の議会。`辻正隆` の `辻` が 2 本の PDF で `□`（U+25A1）に化ける
 *   （#680 が 147 本で数えて 2 本・3 個）。`□` を `辻` に戻さない（推定であり、別人の記録を作る側。#569／#674）。
 * - PDF に議案番号の欄が無い（議案等番号の欄に件名が入り、「議第105号から議第109号まで（人事案件）」のように
 *   複数の議案が 1 行にまとまることもある）。番号を作らず件名から id を作る。
 * - 議決日の年は PDF に無いので会期の年から補う。11月定例会の議決が翌年 1 月になることがある。
 * - 表決方法の欄は PDF に無いので `method` は書かない（推定しない）。
 */

/**
 * 凡例の意味の原文 → 国会の値。凡例の文言が完全一致するときだけ mapped を付ける（docs/DATA_CONTRACT.md）。
 * 滋賀の凡例は 2 種類しかない（#694 が 147 本から拾った実測）:
 *   `「○」は賛成を、「×」は反対を、「議」は議長（表決権なし）、「－」は表決に参加していないことを表す。`
 *   `「-」欠席を、「議」は議長（表決権なし）、「退」は退席を表す。`
 * `-` の意味が会期で違うので、記号ではなく凡例の意味で引く。凡例に説明の無い `○` `×` だけは、公表の人数で読む（`readByPublishedCounts`）。
 */
const MAPPED: Record<string, VoteValue> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長（表決権なし）": "投票なし",
  "表決に参加していない": "投票なし",
  "欠席": "投票なし",
  "退席": "投票なし",
};

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = raw === UNKNOWN_CELL || legend === UNKNOWN_LEGEND ? undefined : MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

export interface SessionInfo {
  sessionId: string;
  /** 年ページの h2 の原文（「令和８年　７月定例会議」） */
  sessionLabel: string;
  year: number;
  month: number;
}

export interface PdfSource {
  pdf: VotePdf;
  pdfUrl: string;
}

/** 会期の月より 6 か月以上前の月は翌年（docs/DATA_CONTRACT.md。宮城と同じ）。 */
export function resolveDate(session: { year: number; month: number }, month: number, day: number): string {
  const year = session.month - month >= 6 ? session.year + 1 : session.year;
  return isoDate(year, month, day);
}

/** 議決日の欄の原文（「8/10」）→ 月・日。読めなければ undefined（推定しない）。 */
export function parseDateText(text: string): { month: number; day: number } | undefined {
  const m = text.normalize("NFKC").replace(/[\s　]/g, "").match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) return undefined;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  return { month, day };
}

const idPart = (s: string): string => s.replace(/[\s　/\\]/g, "");

/**
 * id はそのままファイル名（`data/assemblies/pref-25/rollcalls/{sessionId}/{id}.json`）になり、
 * ext4 / APFS / NTFS は 1 つの名前を 255 バイトまでしか持てない（#901）。
 * 件名が議案の列挙そのもの（`議第２号、議第９号、…および議第77号を可決すべきものとする各委員長報告ならびに…`）
 * になる行があり、`--sessions 19` では 163 件中 15 件が超えた（最長 576B）。
 * `writeLocalAssembly` は `data/assemblies/{id}/` を消してから書くので、途中で `ENAMETOOLONG` になると
 * `meta.json` と `unmatched.json` の消えた半端な状態が残る（実測）。
 */
const MAX_FILENAME_BYTES = 255;
const EXT_BYTES = ".json".length;

const utf8 = new TextEncoder();
const byteLength = (s: string): number => utf8.encode(s).length;

/**
 * ファイル名が 255 バイトに収まるところで、文字の境で切る（バイトで切ると U+FFFD が出る）。
 * 切った id には切る前の id の SHA-256 の先頭 8 桁を `-h{8桁}` で足す。切るだけだと頭が同じ 2 件が同じ id になり、
 * `buildLocalAssembly` の重複 id の検査で県ぶんまるごと出せなくなる。連番にしないのは、会期・日付・件名から決まる指紋なら
 * 取り直しても件名が増えても id が動かないから。収まる id は 1 バイトも変えない。
 */
function capIdLength(id: string): string {
  if (byteLength(id) + EXT_BYTES <= MAX_FILENAME_BYTES) return id;
  const suffix = `-h${createHash("sha256").update(id, "utf8").digest("hex").slice(0, 8)}`;
  const budget = MAX_FILENAME_BYTES - EXT_BYTES - byteLength(suffix);
  let out = "";
  let used = 0;
  for (const ch of id) {
    const n = byteLength(ch);
    if (used + n > budget) break;
    out += ch;
    used += n;
  }
  return out + suffix;
}

const nameGroupKey = (nameText: string, group: string): string => `${nameText}\t${group}`;

export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionInfo): { rollCalls: LocalRollCall[]; unmatched: LocalUnmatchedName[] } {
  const rollCalls: LocalRollCall[] = [];
  const baseIds = new Map<string, number>();
  const candidatesByName = new Map<string, NameMatch["candidates"]>();
  for (const { pdf, pdfUrl } of sources) {
    const resolved = pdf.members.map((m) => {
      const match = matchShigaName(m.nameText, roster);
      candidatesByName.set(nameGroupKey(m.nameText, m.group), match.candidates);
      return match;
    });
    for (const row of pdf.rows) {
      // 本文の議決日が読めなければ見出しの議決日（「８月10日議決分」）を使う
      const md = parseDateText(row.dateText) ?? { month: pdf.month, day: pdf.day };
      const date = resolveDate(session, md.month, md.day);
      if (row.title === "") throw new Error(`${pdfUrl}: page ${row.page}: 件名が空の行がある`);
      const base = capIdLength(`${SHIGA_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${idPart(row.title)}`);
      baseIds.set(base, (baseIds.get(base) ?? 0) + 1);
      const readByCounts = readByPublishedCounts(row.cells, row.counts);
      const votes: LocalRollCall["votes"] = row.cells.map((raw, i) => {
        const legend = legendOf(raw, pdf.legend.votes);
        const member = pdf.members[i];
        return { memberId: resolved[i].memberId, nameText: member.nameText, group: member.group, value: (legend === UNKNOWN_LEGEND ? readByCounts(raw) : undefined) ?? mapLegend(raw, legend) };
      });
      rollCalls.push({
        id: base,
        assemblyId: SHIGA_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date,
        // 議案種別の欄も無い。推定せず、この議会が公表している単位をそのまま書く
        kind: "議案等",
        // 件名から番号を切り出さない。「議第105号から議第109号まで」のような範囲を 1 つに丸めると嘘になる
        number: "",
        title: row.title,
        result: row.result,
        // 議決結果が一次資料で空（#901）。`counts` があっても多数決から埋めない。`Kg835_0425sanpi2.pdf` の
        // 1 ページ目は列見出しがあるのに 3 行とも値が無く、2 ページ目の行には `承認` がある。書かれていないのであって読めないのではない
        ...(row.result === "" ? { resultAbsent: true as const } : {}),
        ...(row.counts ? { counts: { yes: row.counts.yes, no: row.counts.no, present: row.counts.present, voting: row.counts.voting } } : {}),
        votes,
        page: row.page,
        sourceUrl: pdfUrl,
      });
    }
  }
  // 同じ議決日で同じ件名の行が複数なら、出た順に全部へ -1, -2 … を足す（徳島・奈良・高知と同じ規則）
  const seen = new Map<string, number>();
  for (const rc of rollCalls) {
    if ((baseIds.get(rc.id) ?? 0) <= 1) continue;
    const n = (seen.get(rc.id) ?? 0) + 1;
    seen.set(rc.id, n);
    rc.id = `${rc.id}-${n}`;
  }
  const unmatched = new Map<string, LocalUnmatchedName>();
  for (const rc of rollCalls) {
    for (const v of rc.votes) {
      if (v.memberId !== "") continue;
      const key = nameGroupKey(v.nameText, v.group);
      let u = unmatched.get(key);
      if (!u) unmatched.set(key, (u = { nameText: v.nameText, group: v.group, rollCallIds: [] }));
      if (!u.rollCallIds.includes(rc.id)) u.rollCallIds.push(rc.id);
    }
  }
  // `reason` は付けない。8 県すべてが通る `buildLocalAssembly` の 1 か所で付ける（県ごとに書くと足し忘れが黙って落ちる。#680）
  const unmatchedList = [...unmatched.values()].map((u) => {
    const candidates = candidatesByName.get(nameGroupKey(u.nameText, u.group)) ?? [];
    return candidates.length > 0 ? { ...u, candidates } : u;
  });
  return { rollCalls, unmatched: unmatchedList };
}
