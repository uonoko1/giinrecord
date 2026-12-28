import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote } from "@seiji-kiroku/shared";
import { MIYAGI_ASSEMBLY } from "./site.ts";
import { miyagiLegendKey, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
// 7 県共通の突き合わせ（#636）。名簿の「髙橋 伸二」は字形違いを寄せて初めて PDF の「高橋 伸二」と一致する。
import { localNameKey as nameKey, matchBySubsequence as matchName } from "../name-match.ts";

export { nameKey, matchName };

/** 凡例が「票を投じていない」と言う意味。棄権・白票は国会の値に対応づけない（凡例の区分を保つ）。 */
const NOT_VOTED = new Set(["議長", "欠席", "議場に不在", "除斥", "退席"]);

/** mapped は凡例の意味から機械的に決まるときだけ付ける（docs/DATA_CONTRACT.md）。 */
export function mapLegend(raw: string, legend: string): LocalVote {
  if (raw === UNKNOWN_CELL) return { raw, legend };
  if (legend === "賛成" || legend === "反対") return { raw, legend, mapped: legend };
  if (NOT_VOTED.has(legend)) return { raw, legend, mapped: "投票なし" };
  return { raw, legend };
}

/**
 * 字形の揺れ（〇 U+3007・✕ U+2715、宮城だけの `-` U+002D → `－` U+FF0D）は凡例を引くときだけ寄せ、raw は原文のまま残す
 * （#674 / #901。共有の表に足さない理由は `miyagiLegendKey` にある）。寄せても凡例に無ければ例外（推定しない。#569）。
 */
export function legendOf(raw: string, votes: Record<string, string>, label: string): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  const meaning = votes[miyagiLegendKey(raw)];
  if (!meaning) throw new Error(`${label}: cell "${raw}" is not in the legend (${Object.keys(votes).join("")})`);
  return meaning;
}

/** 議決月日の欄は「12/17」と月日しか無い。年は会期の年で、会期の月より 6 か月以上前の月は翌年（11月定例会の 1月）。 */
export function toIsoDate(dateText: string, sessionYear: number, sessionMonth: number): string {
  const m = dateText.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) throw new Error(`date "${dateText}" is not M/D`);
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new Error(`date "${dateText}" out of range`);
  const year = month < sessionMonth - 6 ? sessionYear + 1 : sessionYear;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * 採決 ID にそのまま使える議案等番号（#901）。13 本 649 行の実測で出た形は 4 通り:
 * 数字だけ 633（`118`）/ `Nの M` 10（請願の枝番 `391の1`）/ 空 4（決議案・発議案）/ `※` 2。
 * `※` は第393回の種別 `知事提出議案（※は議員提出）` の記しで番号ではない（修正動議・継続審査動議の 2 行）。
 * 当たらない行は `無番号N` を振る。振らないと同じ日・同じ種別の 2 行が同じ ID になって止まる。
 * `row.number` の原文は出力にそのまま残す（県の記しを捨てない。#569）。
 */
const NUMBER_FOR_ID = /^\d+(の\d+)?$/;

export interface SessionInfo {
  /** 会期 index の見出しの原文（「令和7年11月定例会（第398回）」） */
  sessionLabel: string;
  pdfUrl: string;
}

const PDF_LABEL = /^第(\d+)回宮城県議会[（(](.+?)[）)]$/;
const INDEX_LABEL = /^(.+?(?:定例会|臨時会))[（(]第(\d+)回[）)]$/;
const compact = (label: string): string => label.normalize("NFKC").replace(/[\s　]/g, "");

/**
 * PDF の見出し（「第398回宮城県議会（令和7年11月定例会）」）と会期 index の見出しを、回次と年月の両方で照合する（#695）。
 * 回次は通算なので一意だが、議決日は PDF 側の年月から作る（toIsoDate）ので、回次が合っても年月が違えば日付だけが別の会期になる。
 */
export function checkPdfSession(pdfLabel: string, sessionLabel: string, pdfUrl: string): void {
  const t = compact(pdfLabel).match(PDF_LABEL);
  if (!t) throw new Error(`${pdfUrl}: PDF says "${pdfLabel}", which is not 第N回宮城県議会（…）`);
  const l = compact(sessionLabel).match(INDEX_LABEL);
  if (!l) throw new Error(`${pdfUrl}: session index says "${sessionLabel}", which is not 令和N年M月定例会（第N回）`);
  if (t[1] !== l[2]) throw new Error(`${pdfUrl}: PDF says 第${t[1]}回, session index says 第${l[2]}回`);
  if (t[2] !== l[1]) throw new Error(`${pdfUrl}: PDF says ${t[2]}, session index says ${l[1]}`);
}

/** 名簿に寄らなかった氏名は memberId "" のまま unmatched に載せる（辞職・失職で名簿から消えた人は PDF にだけ出る）。 */
export function toLocalRollCalls(pdf: VotePdf, roster: readonly LocalMember[], session: SessionInfo): { rollCalls: LocalRollCall[]; unmatched: LocalUnmatchedName[] } {
  checkPdfSession(pdf.sessionLabel, session.sessionLabel, session.pdfUrl);
  const resolved = pdf.members.map((m) => matchName(m.nameText, roster).memberId);
  const unmatched = new Map<string, LocalUnmatchedName>();
  const rollCalls: LocalRollCall[] = [];
  const ids = new Set<string>();
  const unnumbered = new Map<string, number>();
  for (const row of pdf.rows) {
    const date = toIsoDate(row.dateText, pdf.sessionYear, pdf.sessionMonth);
    const ymd = date.replace(/-/g, "");
    let numberForId = row.number;
    if (!NUMBER_FOR_ID.test(numberForId)) {
      const key = `${ymd}\t${row.kind}`;
      const n = (unnumbered.get(key) ?? 0) + 1;
      unnumbered.set(key, n);
      numberForId = `無番号${n}`;
    }
    const id = `${MIYAGI_ASSEMBLY.id}-${pdf.sessionId}-${ymd}-${row.kind}-${numberForId}`;
    if (ids.has(id)) throw new Error(`duplicate rollCall id ${id}`);
    ids.add(id);
    const methodLegend = pdf.legend.methods[row.methodText];
    if (!methodLegend) throw new Error(`${id}: 表決方法 "${row.methodText}" is not in the legend`);
    const votes = row.cells.map((raw, i) => {
      const legend = legendOf(raw, pdf.legend.votes, id);
      const member = pdf.members[i];
      if (resolved[i] === "") {
        const key = `${member.nameText}\t${member.group}`;
        const u = unmatched.get(key) ?? { nameText: member.nameText, group: member.group, rollCallIds: [] };
        u.rollCallIds.push(id);
        unmatched.set(key, u);
      }
      return { memberId: resolved[i], nameText: member.nameText, group: member.group, value: mapLegend(raw, legend) };
    });
    rollCalls.push({
      id,
      assemblyId: MIYAGI_ASSEMBLY.id,
      sessionId: pdf.sessionId,
      sessionLabel: session.sessionLabel,
      date,
      kind: row.kind,
      number: row.number,
      title: row.title,
      method: { raw: row.methodText, legend: methodLegend },
      result: row.result,
      counts: row.counts,
      votes,
      page: row.page,
      sourceUrl: session.pdfUrl,
    });
  }
  return { rollCalls, unmatched: [...unmatched.values()] };
}
