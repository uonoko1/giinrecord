/**
 * 佐賀県議会「議案採決結果一覧表」PDF の行 → LocalRollCall（#768）。
 *
 * - 氏名: PDF はフルネームの縦書き。名寄せは 11 県共通の規則（#636）。
 * - id: `{assemblyId}-{sessionId}-{議決日 yyyymmdd}-{議案番号}`。番号が空の行が 11 行ある
 *   （意見書案で番号と件名が 1 アイテムに入る）ので、番号が空なら件名で作る（秋田 #759 と同じ）。
 * - 議決日: 表の見出しの `M月D日採決` に、PDF の表題の和暦の年を足す。1 本の PDF に議決日が 2 つある本が
 *   ある（令和5年11月定: 12月20日・12月21日）。11月定例会の議決は 12 月にも及ぶ。
 *
 * 一次資料どうしが 2 人の氏名で食い違う（#670 / #765 が数え、#768 が読める 16 本で確かめた）:
 *   - `猪村利恵子`（利 U+5229）10 会期 / `猪村理恵子`（理 U+7406）3 会期（どちらも無い本が 3）
 *   - `桃崎祐介`（祐 U+7950）14 会期 / `桃崎裕介`（裕 U+88D5）2 会期
 * 議員一覧ページはどちらも多数側。日付では切れない（`裕` の 2 本・令和7年4月臨と令和8年4月臨は `利` と書く本で、
 * 前後の定例会が `理` を使う）。「事務局が直近で改めた」という #670 の仮説は否定された。
 * 別の漢字なので `localNameKey` は畳まず、長さが同じなので部分列一致にもならない。`memberId` は空のまま
 * unmatched に落ち、`buildLocalAssembly` が `reason: "sourceConflict"` を付ける（#711）。
 * どちらにも寄せない。1 文字違いは同一人物の根拠にならない（本番の地方名簿に現職どうしの 1 文字違いが 3 組ある）。
 * どちらが正しいかは議会に確かめる。
 */
import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { isoDate, SAGA_ASSEMBLY } from "./site.ts";
import { legendOf, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf, type VotePdfMember } from "./votes-pdf.ts";
import { localNameKey as nameKey, matchBySubsequence as matchName } from "../name-match.ts";

export { nameKey, matchName };

/**
 * 凡例の意味の原文 → 国会の値。キーは #768 が 16 本で数えた、佐賀の凡例に出る語のすべて。
 *
 * `除席` と `除斥` は別の字で、どちらも原文。令和5年5月臨（前半）は `除：地方自治法第117条による除斥`、
 * 令和6・7・8年の各4月臨は `除：除席`（#689 / #765 も同じ）。`除斥` は地方自治法第117条の用語
 * （利害関係があって議事に加われない）で、`除席` は条文に無い。どちらも `投票なし` に落ちるが、
 * `legend` に原文が残るので後から区別できる。
 *
 * `退席` は議場から出たのであって反対ではない。
 *
 * `議長` は `投票なし`（10 県と同じ）。ただし議長が採決に加わらないとは決め打ちしていない。
 * 令和5年11月定の再議の 1 行は `議` が無く、37 人全員が `○`/`×` を出している（議決者数 37・賛成18・反対19）。
 * 記号をそのまま読むので、その行は 37 人ぶんの票になる。
 */
const MAPPED: Record<string, VoteValue> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長": "投票なし",
  "欠席": "投票なし",
  "退席": "投票なし",
  "除席": "投票なし",
  "地方自治法第117条による除斥": "投票なし",
};

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = raw === UNKNOWN_CELL || legend === UNKNOWN_LEGEND ? undefined : MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

export interface SessionInfo {
  sessionId: string;
  /** 会期の名前の原文（`令和8年6月定例会`） */
  sessionLabel: string;
  /** 会期の年と月。年またぎの判定に使う */
  year: number;
  month: number;
}

export interface PdfSource {
  pdf: VotePdf;
  pdfUrl: string;
}

/** 会期の月より 6 か月以上前の月は翌年（11月定例会の 1月議決。docs/DATA_CONTRACT.md。宮城・滋賀・青森・秋田と同じ） */
export function resolveDate(session: { year: number; month: number }, month: number, day: number): string {
  const year = session.month - month >= 6 ? session.year + 1 : session.year;
  return isoDate(year, month, day);
}

/** id に使えない文字（区切りと空白）を落とす。原文は `number` / `title` に残る。 */
const idPart = (s: string): string => s.replace(/[\s　/\\]/g, "");

export interface Converted {
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
}

export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionInfo): Converted {
  const rollCalls: LocalRollCall[] = [];
  const baseIds = new Map<string, number>();
  const matchOf = new Map<string, ReturnType<typeof matchName>>();
  const resolve = (m: VotePdfMember) => {
    const key = `${m.nameText}\t${m.group}`;
    const hit = matchOf.get(key) ?? matchName(m.nameText, roster);
    matchOf.set(key, hit);
    return hit;
  };
  for (const { pdf, pdfUrl } of sources) {
    for (const [i, row] of pdf.rows.entries()) {
      const date = resolveDate(session, row.month, row.day);
      // 番号も件名も空なら、名の無い採決になるので出さない
      const key = row.number !== "" ? row.number : row.title;
      if (key === "") throw new Error(`${pdfUrl}: page ${row.page}: 議案番号も件名も空の行がある`);
      const base = `${SAGA_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${idPart(key)}`;
      baseIds.set(base, (baseIds.get(base) ?? 0) + 1);
      // 議員の並びは表ごとに違うので `pdf.members` ではなく行の表の並びを使う
      const members = pdf.rowMembers[i];
      const votes: LocalRollCall["votes"] = row.cells.map((raw, k) => {
        const legend = legendOf(raw, pdf.legend.votes);
        const member = members[k];
        return { memberId: resolve(member).memberId, nameText: member.nameText, group: member.group, value: mapLegend(raw, legend) };
      });
      rollCalls.push({
        id: base,
        assemblyId: SAGA_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date,
        // 種別の欄は無い。番号の欄に `甲第36号議案` `乙第46号議案` `議第３号議案` `意第５号意見書案`
        // `請第１号請願` と混ざるが、そこから種別を起こすのは推定なので、列見出しの `議案番号` の単位で書く
        kind: "議案",
        number: row.number,
        title: row.title,
        result: row.result,
        // 表決方法の欄は無い（宮城・秋田にはある）ので `method` は書かない。
        // 集計欄が読めない行は `counts` を書かない（#569）。実測 2026-09-13 では 505 行すべてで 4 欄が読めた
        ...(countsOf(row.counts) ?? {}),
        votes,
        page: row.page,
        sourceUrl: pdfUrl,
      });
    }
  }
  // 同じ id の行が複数なら、出た順に全部へ -1, -2 … を足す（10 県と同じ規則）
  const seenId = new Map<string, number>();
  for (const rc of rollCalls) {
    if ((baseIds.get(rc.id) ?? 0) <= 1) continue;
    const n = (seenId.get(rc.id) ?? 0) + 1;
    seenId.set(rc.id, n);
    rc.id = `${rc.id}-${n}`;
  }
  const unmatched = new Map<string, LocalUnmatchedName>();
  for (const rc of rollCalls) {
    for (const v of rc.votes) {
      if (v.memberId !== "") continue;
      const key = `${v.nameText}\t${v.group}`;
      const u = unmatched.get(key) ?? { nameText: v.nameText, group: v.group, rollCallIds: [] };
      if (!u.rollCallIds.includes(rc.id)) u.rollCallIds.push(rc.id);
      unmatched.set(key, u);
    }
  }
  // `reason` は付けない。11 県すべてが通る `buildLocalAssembly` の 1 か所で付ける（県ごとだと足し忘れが黙って落ちる。#680）
  const unmatchedList = [...unmatched.values()].map((u) => {
    const match = matchOf.get(`${u.nameText}\t${u.group}`);
    return { ...u, ...(match && match.candidates.length > 0 ? { candidates: match.candidates } : {}) };
  });
  return { rollCalls, unmatched: unmatchedList };
}

/** 集計欄の原文（全角もありうる）→ 数。読めなければ undefined */
export function numberOf(text: string): number | undefined {
  if (text.replace(/[\s　]/g, "") === "") return undefined;
  const n = Number(text.normalize("NFKC").replace(/[\s　]/g, ""));
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

/** 賛成と反対の両方が読めたときだけ返す（`counts` は `yes` / `no` が必須）。`present` / `voting` は読めたぶんだけ */
export function countsOf(c: { present: string; voting: string; yes: string; no: string }): { counts: NonNullable<LocalRollCall["counts"]> } | undefined {
  const yes = numberOf(c.yes);
  const no = numberOf(c.no);
  if (yes === undefined || no === undefined) return undefined;
  const present = numberOf(c.present);
  const voting = numberOf(c.voting);
  return { counts: { yes, no, ...(present !== undefined ? { present } : {}), ...(voting !== undefined ? { voting } : {}) } };
}
