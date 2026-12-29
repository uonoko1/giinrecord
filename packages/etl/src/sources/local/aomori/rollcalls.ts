/**
 * 青森県議会「議決結果」PDF の行 → LocalRollCall（#750）。
 *
 * 名寄せは 9 県共通（#636）。青森の PDF はフルネーム（縦書き 1 文字 1 アイテム）。
 * `unmatched.json` の理由は `buildLocalAssembly` が付ける。青森で `sourceConflict` になる実例:
 * - `噰引ユキ子`: `櫛` U+6ADB が `噰` U+5670 に化ける（第322〜325回の 4 本。#749 の機序 ③）。
 * - `和田寛司`: 名簿は `和田寬司`。寛 U+5BDB / 寬 U+5BEC は別字なので `localNameKey` は畳まない（#529）。
 * どちらも戻さない・寄せない。推定であり別人の記録を作る側（#569／#674）。
 *
 * `継続審査` の行は採決にならない。記号が 1 つも無いので `votes-pdf.ts`（記号の帯から行を作る）が
 * 行にしない。「表決しなかった」を「全員が賛成しなかった」と読ませないため。56 本中 3 本
 * （`275` `279` `giketsukekka_27.09_283`）にある（#529 が第275回で 5 行、#743 が 56 本で確認）。
 */
import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { AOMORI_ASSEMBLY, isoDate } from "./site.ts";
import { legendOf, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
import { localNameKey as nameKey, matchBySubsequence as matchName } from "../name-match.ts";

export { nameKey, matchName };

/**
 * 凡例の意味の原文 → 国会の値。凡例の文言がここと完全一致するときだけ `mapped` を付ける（docs/DATA_CONTRACT.md）。
 * 青森の凡例は 56 本で 1 字も変わらない（#743 が 13 年ぶんで確認）:
 *   `賛否欄：「○」は賛成、「×」は反対、「議」は議長、「副」は副議長が議長の職務を代理、
 *    「除」は除斥、「欠」は欠席、「退」は退席`
 * `副` は 56 本に 1 個も出ないが、出たときに `抽出不能` にしないため載せる。
 * `-`（U+002D）は凡例に無いので載せない。`抽出不能` のまま `mapped` は付かない（#569）。
 */
const MAPPED: Record<string, VoteValue> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長": "投票なし",
  "副議長が議長の職務を代理": "投票なし",
  "除斥": "投票なし",
  "欠席": "投票なし",
  "退席": "投票なし",
};

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = raw === UNKNOWN_CELL || legend === UNKNOWN_LEGEND ? undefined : MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

export interface SessionInfo {
  sessionId: string;
  /** index の見出しの原文（「令和8年6月第326回定例会」） */
  sessionLabel: string;
  /** 会期の西暦。PDF に年が無い会期が 4 本あるので index の見出しから来る（#743） */
  year: number;
  month: number;
}

export interface PdfSource {
  pdf: VotePdf;
  pdfUrl: string;
}

/** 11月定例会の議決が翌年 1 月になるので、会期の月より 6 か月以上前の月は翌年（docs/DATA_CONTRACT.md。宮城・滋賀と同じ）。 */
export function resolveDate(session: { year: number; month: number }, month: number, day: number): string {
  const year = session.month - month >= 6 ? session.year + 1 : session.year;
  return isoDate(year, month, day);
}

/** 「6/29」→ 月・日。読めなければ undefined（推定しない）。 */
export function parseDateText(text: string): { month: number; day: number } | undefined {
  const m = text.normalize("NFKC").replace(/[\s　]/g, "").match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) return undefined;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  return { month, day };
}

/** 区切りと空白は id に使えない。原文は `number` / `title` に残る。 */
const idPart = (s: string): string => s.replace(/[\s　/\\]/g, "");

const nameGroupKey = (v: { nameText: string; group: string }): string => `${v.nameText}\t${v.group}`;

export interface Converted {
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  /**
   * 議決日が読めなくて採決にしなかった行の数。日付の無い記録は出さない。
   * 実測では 56 本 2,445 行すべてが `M/D` で 0（2026-09-13）。`継続審査` の行はここに来ない（docblock）。
   * 議決日の欄が別の形になった会期が出たときに気づくための数。
   */
  skippedRows: number;
}

/**
 * id は `{assemblyId}-{sessionId}-{議決日 yyyymmdd}-{議案等番号}`。番号と件名が 1 アイテムに繋がる本では
 * 番号が空になる（`276` は 46 行中 12 行、`287` は 9 行）ので件名で代える。同じ id が複数なら
 * 出た順に全部へ `-1`, `-2` … を足す（8 県と同じ規則）。
 */
export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionInfo): Converted {
  const rollCalls: LocalRollCall[] = [];
  const baseIds = new Map<string, number>();
  const matchOf = new Map<string, ReturnType<typeof matchName>>();
  let skippedRows = 0;
  for (const { pdf, pdfUrl } of sources) {
    const resolved = pdf.members.map((m) => {
      const hit = matchName(m.nameText, roster);
      matchOf.set(nameGroupKey(m), hit);
      return hit;
    });
    for (const row of pdf.rows) {
      const md = parseDateText(row.dateText);
      if (!md) { skippedRows++; continue; }
      const date = resolveDate(session, md.month, md.day);
      const key = row.number !== "" ? row.number : row.title;
      if (key === "") throw new Error(`${pdfUrl}: page ${row.page}: 議案等番号も件名も空の行がある`);
      const base = `${AOMORI_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${idPart(key)}`;
      baseIds.set(base, (baseIds.get(base) ?? 0) + 1);
      const votes: LocalRollCall["votes"] = row.cells.map((raw, i) => {
        const value = mapLegend(raw, legendOf(raw, pdf.legend.votes));
        const { nameText, group } = pdf.members[i];
        return { memberId: resolved[i].memberId, nameText, group, value };
      });
      rollCalls.push({
        id: base,
        assemblyId: AOMORI_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date,
        // PDF に議案種別の欄は無い。件名の「意見書（案）」「請願書」から種別を起こすのは推定なので、
        // この議会が公表している単位をそのまま書く
        kind: "議案等",
        number: row.number,
        title: row.title,
        result: row.result,
        // 請願・陳情・諮問の ○ は委員長報告への賛成（鳥取 #204 と同じ項目に残す）
        ...(row.voteSubject ? { voteSubject: row.voteSubject } : {}),
        ...(row.committeeReport ? { committeeReport: row.committeeReport } : {}),
        // 表決方法は原文のまま（56 本で `起立` 2,333 / `簡易` 111 / `記名投票` 1）。表決方法の凡例は PDF に
        // 無いので `legend` も原文（鳥取と同じ）。青森は簡易でも全員ぶんの記号が入る（#529 が第326回で実測、
        // #743 が 46 本で確認）。簡易に個人票が無い島根と同じ扱いにすると、実在する 111 行の個人票を捨てる
        ...(row.method !== "" ? { method: { raw: row.method, legend: row.method } } : {}),
        ...(row.counts ? { counts: { yes: row.counts.yes, no: row.counts.no, voting: row.counts.voting } } : {}),
        votes,
        page: row.page,
        sourceUrl: pdfUrl,
      });
    }
  }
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
      const key = nameGroupKey(v);
      const u = unmatched.get(key) ?? { nameText: v.nameText, group: v.group, rollCallIds: [] };
      if (!u.rollCallIds.includes(rc.id)) u.rollCallIds.push(rc.id);
      unmatched.set(key, u);
    }
  }
  // `reason` は付けない。県ごとに書くと足し忘れが黙って落ちるので、9 県すべてが通る
  // `buildLocalAssembly` の 1 か所で付ける（#680）。ここは候補だけ写す
  const unmatchedList = [...unmatched.values()].map((u) => {
    const match = matchOf.get(nameGroupKey(u));
    return { ...u, ...(match && match.candidates.length > 0 ? { candidates: match.candidates } : {}) };
  });
  return { rollCalls, unmatched: unmatchedList, skippedRows };
}
