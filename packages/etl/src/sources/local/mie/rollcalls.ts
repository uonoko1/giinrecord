import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { MIE_ASSEMBLY } from "./site.ts";
import { UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
// 三重の PDF はフルネームで、異体字セレクタ付きの「辻󠄀内」が実データに出る（名簿側は付かない）。
import { localNameKey as nameKey, matchBySubsequence as matchName } from "../name-match.ts";
import { legendKey } from "../glyph-variants.ts";

export { nameKey, matchName };

/** 三重の凡例のうち「票を投じていない」意味のもの。 */
const NOT_VOTED = new Set(["議長", "除斥", "不在", "欠席"]);

/** mapped は凡例の意味から機械的に決まるときだけ付ける（docs/DATA_CONTRACT.md）。 */
function mappedOf(raw: string, legend: string): VoteValue | undefined {
  if (raw === UNKNOWN_CELL) return undefined;
  if (legend === "賛成" || legend === "反対") return legend;
  return NOT_VOTED.has(legend) ? "投票なし" : undefined;
}

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = mappedOf(raw, legend);
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

/** 字形の揺れ（〇 U+3007・✕ U+2715）は凡例を引くときだけ寄せ、raw は原文のまま残す（#674）。寄せても無ければ推定せず例外（#569）。 */
export function legendOf(raw: string, votes: Record<string, string>, label: string): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  const meaning = votes[legendKey(raw)];
  if (!meaning) throw new Error(`${label}: cell "${raw}" is not in the legend (${Object.keys(votes).join("")})`);
  return meaning;
}

export interface SessionInfo {
  sessionId: string;
  /** 会期 index の h2 の原文（「令和８年定例会」） */
  sessionLabel: string;
  pdfUrl: string;
}

/**
 * PDF の表題の会期名（年 + 定例会/臨時会）を会期 index の h2 と突き合わせる（#695）。
 *
 * 三重は通年議会で 1 年 1 会期、賛否 PDF は月ごとに 1 本で、h2 の下に月別のリンクが並ぶだけ。
 * 別の年の PDF が一覧に混ざると、令和7年の票に令和8年の会期名が付き、利用者からは検出できない（#569）。
 * 月はリンク文言にしか無いので index.ts が照合する。数字の全角・半角は PDF と h2 で揺れるので NFKC で寄せる。
 * index.ts にも同じ突合があるが、toLocalRollCalls を index.ts を通さず呼んでも抜けられないようにここにも置く。
 */
export function checkPdfSession(pdfSessionName: string, sessionLabel: string, pdfUrl: string): void {
  const key = (s: string) => s.normalize("NFKC").replace(/[\s　]/g, "");
  if (key(pdfSessionName) !== key(sessionLabel)) throw new Error(`${pdfUrl}: PDF says ${pdfSessionName}, session index says ${sessionLabel}`);
}

/** 議決月日（M/D）→ ISO 日付。月は表題の月と一致しなければ失敗する（月別 PDF なので年またぎは無い）。年は表題の和暦年。 */
function rowDate(pdf: VotePdf, row: VotePdf["rows"][number]): string {
  const dm = row.dateText.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!dm) throw new Error(`議決月日 "${row.dateText}" is not M/D`);
  const month = Number(dm[1]);
  const day = Number(dm[2]);
  if (month !== pdf.month) throw new Error(`${row.kind}${row.number}: 議決月日 "${row.dateText}" is not in month ${pdf.month} of the PDF title`);
  if (day < 1 || day > 31) throw new Error(`議決月日 "${row.dateText}" out of range`);
  return `${pdf.year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * 表決 PDF の行 → LocalRollCall（#203）。
 * 名簿に寄らない氏名は memberId "" で unmatched に載せる（辞職・失職で名簿から消えた人は PDF にだけ出る）。
 * 表決方法の欄が無いので method は書かない。
 */
export function toLocalRollCalls(pdf: VotePdf, roster: readonly LocalMember[], session: SessionInfo): { rollCalls: LocalRollCall[]; unmatched: LocalUnmatchedName[] } {
  checkPdfSession(pdf.sessionName, session.sessionLabel, session.pdfUrl);
  const resolved = pdf.members.map((m) => matchName(m.nameText, roster).memberId);
  const unmatched = new Map<string, LocalUnmatchedName>();
  const rollCalls: LocalRollCall[] = [];
  const ids = new Set<string>();
  for (const row of pdf.rows) {
    const date = rowDate(pdf, row);
    const id = `${MIE_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${row.kind}-${row.number.normalize("NFKC")}`;
    if (ids.has(id)) throw new Error(`duplicate rollCall id ${id}`);
    ids.add(id);
    const votes = row.cells.map((raw, i) => {
      const legend = legendOf(raw, pdf.legend, id);
      const { nameText, group } = pdf.members[i];
      if (resolved[i] === "") {
        const key = `${nameText}\t${group}`;
        const u = unmatched.get(key) ?? { nameText, group, rollCallIds: [] };
        u.rollCallIds.push(id);
        unmatched.set(key, u);
      }
      return { memberId: resolved[i], nameText, group, value: mapLegend(raw, legend) };
    });
    rollCalls.push({
      id,
      assemblyId: MIE_ASSEMBLY.id,
      sessionId: session.sessionId,
      sessionLabel: session.sessionLabel,
      date,
      kind: row.kind,
      number: row.number,
      title: row.title,
      result: row.result,
      counts: row.counts,
      votes,
      page: row.page,
      sourceUrl: session.pdfUrl,
    });
  }
  return { rollCalls, unmatched: [...unmatched.values()] };
}
