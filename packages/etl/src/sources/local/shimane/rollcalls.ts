import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { decisionOf, type DecisionDates } from "./decision-dates.ts";
import { isoDate, SHIMANE_ASSEMBLY, warekiYear } from "./site.ts";
import { CHAIR_REPORT_KIND, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
// 7 県共通の突き合わせ（#636）のうち完全一致だけを使う。島根の PDF はフルネームで、文字層の欠落も無い。
import { localNameKey as nameKey, matchByExact as matchName, type NameMatch } from "../name-match.ts";
// 字形の揺れ（〇 U+3007・✕ U+2715）は凡例を引くときだけ寄せる。raw は原文のまま（#674）。
import { legendKey } from "../glyph-variants.ts";

export type { NameMatch };
export { nameKey, matchName };

/**
 * 島根県議会の表決 PDF の行 → LocalRollCall（Issue #221）。
 * - 名寄せはフルネームの完全一致なので、同姓が複数いても取り違えない。決まらなければ memberId "" のまま候補を列挙する（選ばない）。
 * - 議決日は議員別採決結果一覧 PDF に書かれていないので、県の別の資料から読む（decision-dates.ts）。
 * - 付託委員会は原文のまま全部 referredCommittees に入れる（予算案は 4 常任委員会すべてに付託される）。
 * - counts は PDF の賛成者数・反対者数の公表値で、votes から数え直さない。表決者数・出席者数は公表されていないので付けない。
 * - 請願の賛否は PDF の※注記のとおり付託先委員会の報告に対するもの。○ を請願そのものへの賛成と読ませないために
 *   voteSubject / committeeReport に残す（鳥取 #184 と同じ扱い）。
 * - 表決方法（起立・簡易）の欄は PDF に無いので method は付けない（推定しない）。
 */

/** 凡例の意味の原文 → 国会の値。「票を投じていない」と凡例が言う意味は 投票なし。 */
const MAPPED: Record<string, VoteValue> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長": "投票なし",
  "欠席": "投票なし",
  "欠席等による不在": "投票なし",
  "議案と一定の利害関係を有する議員": "投票なし",
};

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = raw === UNKNOWN_CELL ? undefined : MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

/** 寄せても凡例に無いセルは例外（丸めない・推定しない。#569）。 */
export function legendOf(raw: string, legend: ReadonlyMap<string, string>, label: string): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  const meaning = legend.get(legendKey(raw));
  if (!meaning) throw new Error(`${label}: cell "${raw}" is not in the legend (${[...legend.keys()].join("")})`);
  return meaning;
}

export interface SessionInfo {
  sessionId: string;
  /** 会期 index のリンク文言（「令和8年6月定例会（第499回）」） */
  sessionLabel: string;
}

/** 「第４９９回島根県議会（令和８年６月定例会）採決結果」（NFKC 後） */
const PDF_TITLE = /^第(\d+)回島根県議会[（(](.+?)[）)]採決結果$/;
/** 「令和8年6月定例会（第499回）」／回次の無い「令和8年2月定例会」（NFKC 後） */
const SESSION_LABEL = /^(.+?(?:定例会|臨時会))(?:[（(]第(\d+)回[）)])?$/;

/** 数字の全角・半角が PDF（「第４９９回」）とリンク（「第499回」）で揺れるので、NFKC で寄せて空白を落とす。 */
const squash = (text: string): string => text.normalize("NFKC").replace(/\s/g, "");

/**
 * PDF の表題の「第N回」と「（令和N年M月定例会）」を、会期 index のリンク文言の同じ 2 つと突き合わせる（#695）。
 * 照合しないと、別の会期の PDF が会期ページに置かれていても素通りする。会期名は合っているので利用者からは検出できない（#569）。
 * URL（r0806_giinbetu_kekka.pdf）は県が付けたファイル名で、中身が何であるかの証拠にならないので、中身の表題で照合する。
 * 過去の定例会の概要のリンク文言には回次が無い（sessions.ts の LINK_TEXT）。そのときは回次を照合しない。年月の会期名は必ず照合する。
 */
export function checkPdfSession(pdfTitle: string, sessionLabel: string, pdfUrl: string): void {
  const t = squash(pdfTitle).match(PDF_TITLE);
  if (!t) throw new Error(`${pdfUrl}: PDF title "${pdfTitle}" is not 第N回島根県議会（…）採決結果`);
  const l = squash(sessionLabel).match(SESSION_LABEL);
  if (!l) throw new Error(`${pdfUrl}: session label "${sessionLabel}" is not 令和N年M月定例会（第N回）`);
  if (t[2] !== l[1]) throw new Error(`${pdfUrl}: PDF says ${t[2]}, session index says ${l[1]}`);
  if (l[2] !== undefined && t[1] !== l[2]) throw new Error(`${pdfUrl}: PDF says 第${t[1]}回, session index says 第${l[2]}回`);
}

/** 「議決結果一覧」の年は議案の提出年。前の年に出された継続議案を 2月定例会で議決したら、会期の年にする。 */
function dateInSession(date: string, sessionLabel: string): string {
  const m = squash(sessionLabel).match(/^(令和|平成)(\d+|元)年(\d+)月/);
  if (!m) throw new Error(`session label "${sessionLabel}" has no 年月`);
  const year = warekiYear(m[1], m[2]);
  const start = isoDate(year, Number(m[3]), 1);
  const inSession = date < start && date.startsWith(`${year - 1}-`) ? `${year}${date.slice(4)}` : date;
  if (inSession < start) throw new Error(`議決日 ${date} が ${sessionLabel} より前`);
  return inSession;
}

export interface PdfSource {
  pdf: VotePdf;
  pdfUrl: string;
}

type Candidates = NonNullable<LocalUnmatchedName["candidates"]>;

/** PDF の※注記が言っていることを、そのまま短く書いたもの。 */
const PETITION_SUBJECT = "付託先委員会の報告に対する賛否";
const CHAIR_REPORT_SUBJECT = "委員長報告に対する賛否";

export function toLocalRollCalls(
  sources: readonly PdfSource[],
  roster: readonly LocalMember[],
  session: SessionInfo,
  dates: DecisionDates,
): { rollCalls: LocalRollCall[]; unmatched: LocalUnmatchedName[] } {
  const rollCalls: LocalRollCall[] = [];
  const candidatesByName = new Map<string, Candidates>();
  for (const { pdf, pdfUrl } of sources) {
    checkPdfSession(pdf.title, session.sessionLabel, pdfUrl);
    const columns = pdf.members.map((nameText) => {
      const { memberId, candidates } = matchName(nameText, roster);
      if (memberId === "" && candidates.length > 0) candidatesByName.set(nameText, candidates);
      return { memberId, nameText, group: roster.find((m) => m.id === memberId)?.group ?? "" };
    });
    let unnumbered = 0;
    for (const row of pdf.rows) {
      const { date: listed, result } = decisionOf(row, session.sessionId, dates);
      const date = dateInSession(listed, session.sessionLabel);
      if (/[\s/\\]/.test(row.kind + row.number)) throw new Error(`${pdfUrl}: kind/number "${row.kind} ${row.number}" cannot be used in an id`);
      const id = `${SHIMANE_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${row.kind}-${row.number || `無番号${++unnumbered}`}`;
      const votes = row.cells.map((raw, i) => {
        const value = mapLegend(raw, legendOf(raw, pdf.legend, id));
        const column = columns[i];
        return { memberId: column.memberId, nameText: column.nameText, group: column.group, value };
      });
      rollCalls.push({
        id,
        assemblyId: SHIMANE_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date,
        kind: row.kind,
        number: row.number,
        title: row.title,
        ...(row.referredCommittees.length > 0 ? { referredCommittees: row.referredCommittees } : {}),
        result: result ?? row.result,
        counts: { yes: row.counts.yes, no: row.counts.no },
        // 委員長報告の内容は採決結果の原文と同じ
        ...(row.kind === "請願" ? { voteSubject: PETITION_SUBJECT, committeeReport: row.result } : {}),
        ...(row.kind === CHAIR_REPORT_KIND ? { voteSubject: CHAIR_REPORT_SUBJECT } : {}),
        votes,
        page: row.page,
        sourceUrl: pdfUrl,
      });
    }
  }
  suffixDuplicateIds(rollCalls);
  return { rollCalls, unmatched: unmatchedOf(rollCalls, candidatesByName) };
}

/** 同じ議決日・種別で同じ番号の行が複数なら、出た順に全部へ -1, -2 … を足す（徳島・奈良と同じ規則）。 */
function suffixDuplicateIds(rollCalls: LocalRollCall[]): void {
  const total = new Map<string, number>();
  for (const { id } of rollCalls) total.set(id, (total.get(id) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const rc of rollCalls) {
    if ((total.get(rc.id) ?? 0) <= 1) continue;
    const n = (seen.get(rc.id) ?? 0) + 1;
    seen.set(rc.id, n);
    rc.id = `${rc.id}-${n}`;
  }
}

/** memberId 空の票を氏名 × 会派でまとめ、名簿に候補があれば添える。 */
function unmatchedOf(rollCalls: readonly LocalRollCall[], candidatesByName: ReadonlyMap<string, Candidates>): LocalUnmatchedName[] {
  const byKey = new Map<string, LocalUnmatchedName>();
  for (const rc of rollCalls) {
    for (const v of rc.votes) {
      if (v.memberId !== "") continue;
      const key = `${v.nameText}\t${v.group}`;
      const u = byKey.get(key) ?? { nameText: v.nameText, group: v.group, rollCallIds: [] };
      if (!u.rollCallIds.includes(rc.id)) u.rollCallIds.push(rc.id);
      byKey.set(key, u);
    }
  }
  return [...byKey.values()].map((u) => {
    const candidates = candidatesByName.get(u.nameText);
    return candidates ? { ...u, candidates } : u;
  });
}
