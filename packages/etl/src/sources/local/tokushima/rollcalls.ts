import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { TOKUSHIMA_ASSEMBLY } from "./site.ts";
import { legendKey, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
// 突合規則は地方 7 県で共通（#636。規則と根拠は name-match.ts）。徳島の PDF の氏名はフルネーム。
import { localNameKey as nameKey, matchBySubsequence as matchName } from "../name-match.ts";

export { nameKey, matchName };

/**
 * 徳島の表決 PDF の行 → LocalRollCall（#183）。
 * - id: {assemblyId}-{sessionId}-{採決日 yyyymmdd}-{節見出し}-{議案番号（NFKC）}。同じ節で同じ番号の行が複数
 *   （原案と修正案、監査委員の選任 2 人）なら全部に -1, -2 … を足す。番号欄に数字が無い行（動議「-」）は 無番号{n}。
 * - 表決方法・人数の欄は PDF に無いので method / counts は付けない（推定しない）。
 */

// ○「委員会審査結果又は議長宣告に起立（賛成）した者」は議案への賛成ではなく委員会審査結果／議長宣告への起立
// （請願が委員会で不採択なら ○ は請願を退けた側）。mapped は凡例から機械的に決まるときだけ（docs/DATA_CONTRACT.md）なので ○ と ● は載せない。
const MAPPED_BY_LEGEND: Record<string, VoteValue> = {
  "議長": "投票なし",
  "退席": "投票なし",
  "欠席": "投票なし",
  "除斥": "投票なし",
};

export function mapLegend(raw: string, legend: Record<string, string>, label: string): LocalVote {
  if (raw === UNKNOWN_CELL) return { raw, legend: UNKNOWN_LEGEND };
  // 寄せるのは凡例を引く鍵だけ。raw は原文のまま（〇 U+3007 と ○ U+25CB が同じ PDF に混ざる）
  const meaning = legend[legendKey(raw)];
  // label（どの議会・会期・議案か）が無いと、ETL が落ちたとき人間がどこを見ればよいか分からない（#679）
  if (!meaning) throw new Error(`${label}: cell "${raw}" is not in the legend (${Object.keys(legend).join("")})`);
  const mapped = MAPPED_BY_LEGEND[meaning];
  return mapped ? { raw, legend: meaning, mapped } : { raw, legend: meaning };
}

export interface SessionInfo {
  sessionId: string;
  /** 会期ページの h1 の原文（「令和8年6月定例会」） */
  sessionLabel: string;
  /** 会期ページの h1 の西暦 */
  year: number;
  /** 会期ページの h1 の月 */
  month: number;
  pdfUrl: string;
}

/**
 * PDF の採決日の年として正しいもの（#695）。PDF の表題にもリンク文言にも会期名は無く、年は h1 にしか無い。
 * 年を見ないと別の年の PDF が会期名の合ったまま出て、利用者からは見分けられない。
 * 採決日は会期の月より後にずれる（6月定例会 → 7月3日採決）ので月は比べない（月日は index.ts がリンク文言と照合する）。
 * 採決日の月が会期の月より前になるのは年またぎ（11月定例会 → 翌年1月採決）だけなので、そのときだけ翌年。
 */
export function expectedDateYear(session: { year: number; month: number }, pdfMonth: number): number {
  return pdfMonth < session.month ? session.year + 1 : session.year;
}

/** 番号欄（NFKC・空白なし）。数字が無ければ ""（無番号） */
function numberKey(number: string): string {
  const nfkc = number.normalize("NFKC");
  return /\d/.test(nfkc) ? nfkc.replace(/[\s　]/g, "") : "";
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}

export function toLocalRollCalls(pdf: VotePdf, roster: readonly LocalMember[], session: SessionInfo): { rollCalls: LocalRollCall[]; unmatched: LocalUnmatchedName[] } {
  const [pdfYear, pdfMonth] = pdf.date.split("-").map(Number);
  const wantYear = expectedDateYear(session, pdfMonth);
  if (pdfYear !== wantYear) {
    throw new Error(`${session.pdfUrl}: PDF says ${pdf.title}（${pdf.date}）, session index says ${session.sessionLabel}（${wantYear}年の採決日のはず）`);
  }
  // 名寄せは氏名＋会派で引く。表ごとに列の並びが違う PDF があり、列の位置で引くと票が別人に付く（#901）
  const memberIdByKey = new Map<string, string>();
  const unmatched = new Map<string, LocalUnmatchedName>();
  const ids = new Set<string>();
  const rollCalls: LocalRollCall[] = [];
  const ymd = pdf.date.replace(/-/g, "");
  for (const section of pdf.sections) {
    const rowsPerNumber = countBy(section.rows, (row) => numberKey(row.number));
    const seq = new Map<string, number>();
    for (const row of section.rows) {
      const base = numberKey(row.number);
      const n = (seq.get(base) ?? 0) + 1;
      seq.set(base, n);
      const numberForId = base === "" ? `無番号${n}` : rowsPerNumber.get(base)! > 1 ? `${base}-${n}` : base;
      const id = `${TOKUSHIMA_ASSEMBLY.id}-${session.sessionId}-${ymd}-${section.kind}-${numberForId}`;
      if (ids.has(id)) throw new Error(`duplicate rollCall id ${id}`);
      if (row.members.length !== row.cells.length) throw new Error(`${id}: ${row.members.length} members but ${row.cells.length} cells`);
      const votes = row.cells.map((raw, i) => {
        const { nameText, group } = row.members[i]; // pdf.members ではなく、この行の表の並び（#901）
        const key = `${nameText}\t${group}`;
        let memberId = memberIdByKey.get(key);
        if (memberId === undefined) {
          memberId = matchName(nameText, roster).memberId;
          memberIdByKey.set(key, memberId);
        }
        if (memberId === "") {
          const u = unmatched.get(key) ?? { nameText, group, rollCallIds: [] };
          u.rollCallIds.push(id);
          unmatched.set(key, u);
        }
        return { memberId, nameText, group, value: mapLegend(raw, section.legend, id) };
      });
      ids.add(id);
      rollCalls.push({
        id,
        assemblyId: TOKUSHIMA_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date: pdf.date,
        kind: section.kind,
        number: row.number,
        title: row.title,
        committeeResult: row.committeeResult,
        result: row.result,
        votes,
        page: row.page,
        sourceUrl: session.pdfUrl,
      });
    }
  }
  return { rollCalls, unmatched: [...unmatched.values()] };
}
