import type { ResultRow, VotePdf, VoteRow } from "./votes-pdf.ts";

/**
 * 採決の議決日。議員別採決結果一覧 PDF に日付は無いので、県の別の資料から読む。
 * どの資料でも確かめられない採決に、会期の最終議決日などを代わりに付けない。
 */
export interface DecisionDates {
  /** 「議決結果一覧」PDF（議案・承認・認定・議員提出） */
  results: ReadonlyMap<string, ResultRow>;
  /** 「請願の議決結果」PDF */
  petitions: ReadonlyMap<string, ResultRow>;
}

interface ConfirmedDate { sessionId: string; rows: RegExp; date: string; source: string }

const RESIGNATION = /^(正副議長辞職にかかる表決|その他表決) 副?議長辞職の(件\(日程追加\)|許可)$/;

/**
 * 県の一覧に日付の無い採決の日。`rows` は NFKC 後の「種別 件名」に当てる（2026-06 の PDF は「議⾧」を康熙部首で書く）。県の資料で確かめた日だけを、資料の名前と一緒に足す。
 * 歴代議長・副議長の就任日だけを根拠にしない。
 */
export const CONFIRMED_DATES: readonly ConfirmedDate[] = [
  { sessionId: "2023-11", rows: /^委員長報告 /, date: "2023-11-27", source: "防災地域建設委員長報告 r0511_houkoku_bousai2.pdf「令和５年１１月定例会（１１月２７日）」" },
  {
    sessionId: "2024-06", rows: RESIGNATION, date: "2024-06-10",
    source: "会議日程 r0606_nittei0610.pdf の会期の初日が 6月10日。後任の議長・副議長も 6月10日に就いている（歴代議長・副議長一覧）ので、この会期の辞職の許可はこの日のほかに無い",
  },
  { sessionId: "2025-02", rows: /^委員長報告 /, date: "2025-03-13", source: "会議日程 r0702_nittei0305.pdf（委員長報告と表決のある本会議は 3月13日だけ）" },
  { sessionId: "2025-05-rinji", rows: /^議案 (常任委員|議会運営委員)の選任について$/, date: "2025-05-20", source: "会議日程 r0705_nittei0520.pdf（会期は 5月20日の 1 日だけ）" },
  { sessionId: "2025-06", rows: RESIGNATION, date: "2025-06-09", source: "会議日程 r0706_nittei0620.pdf と、県議会の中継の 6月9日の議事「議長辞職の件」「副議長辞職の件」" },
  { sessionId: "2025-06", rows: /^その他表決 (特別委員会の設置|特別委員の選任)$/, date: "2025-06-24", source: "会議日程 r0706_nittei0620.pdf と、県議会の中継の 6月24日の議事「特別委員会の設置及び委員の選任」" },
  { sessionId: "2026-06", rows: RESIGNATION, date: "2026-06-09", source: "県議会の中継の 6月9日の議事「議長辞職の件」「副議長辞職の件」" },
];

/** 片方の PDF だけが中黒なしで書くことがある（第501回 第121号「原案可決認定」と「原案可決・認定」）。突き合わせにだけ使う。 */
const withoutSeparator = (result: string): string => result.replaceAll("・", "");

/** 「議決結果一覧」の年は議案の提出年。前の年に出された継続議案が 2月定例会で議決されたら、会期の年にする。 */
function inSession(date: string, sessionId: string, at: string): string {
  const month = sessionId.slice(0, 7);
  if (date >= month) return date;
  const corrected = month.slice(0, 4) + date.slice(4);
  if (corrected < month) throw new Error(`${at}: 議決日 ${date} が会期 ${sessionId} より前`);
  return corrected;
}

/** 採決 1 件の議決日と、県の一覧に書かれた議決結果。日付を確かめられなければ例外。 */
export function decisionOf(row: VoteRow, sessionId: string, dates: DecisionDates): { date: string; result?: string } {
  const at = `page ${row.page} ${row.kind} ${row.number} ${row.title}`;
  const number = row.number.normalize("NFKC");
  const listed = (row.kind === "請願" ? dates.petitions : dates.results).get(number);
  if (listed) {
    if (withoutSeparator(listed.result) !== withoutSeparator(row.result)) {
      throw new Error(`${at}: 議決結果 differs: 議員別採決結果一覧 "${row.result}" vs 県の一覧 "${listed.result}"`);
    }
    if (row.kind === "請願" && ![...dates.results.values()].some((r) => r.date === listed.date)) {
      throw new Error(`${at}: 請願の議決日 ${listed.date} はこの会期の議決日ではない`);
    }
    return { ...listed, date: inSession(listed.date, sessionId, at) };
  }
  const confirmed = CONFIRMED_DATES.find((c) => c.sessionId === sessionId && c.rows.test(`${row.kind} ${row.title}`.normalize("NFKC")));
  if (!confirmed) throw new Error(`${at}: 議決日が分からない（県の資料で確かめて CONFIRMED_DATES に足す）`);
  return { date: confirmed.date };
}

/** 議決日を確かめられない採決が 1 件でもある会期は、誤った日付で出さずに読めない会期として残す。 */
export function checkDecisionDates(pdf: VotePdf, sessionId: string, dates: DecisionDates): void {
  for (const row of pdf.rows) decisionOf(row, sessionId, dates);
}
