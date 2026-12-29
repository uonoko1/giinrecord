import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { TOTTORI_ASSEMBLY } from "./site.ts";
import { UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf, type VotePdfRow } from "./votes-pdf.ts";
// 氏名の突き合わせは地方議会で共通（#636）。PDF の氏名は「○○議員」（姓だけ。同姓は「浜田一議員」のように名の 1 文字付き）なので前方一致で寄せる。
// 部分列にすると「議員」の 2 字まで突き合わせてしまい、決まっていた 35 人が決まらなくなる（実測）。
import { localNameKey as nameKey, matchBySurnamePrefix as matchName, type NameMatch } from "../name-match.ts";
import { legendKey } from "../glyph-variants.ts";

export type { NameMatch };
export { nameKey, matchName };

/** 凡例の意味の原文 → 国会の値。票を投じていないと凡例が言う意味は 投票なし。棄権など表に無い意味は mapped を付けない（docs/DATA_CONTRACT.md）。 */
const MAPPED: Record<string, VoteValue> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長": "投票なし",
  "副議長が議長の職務を代理": "投票なし",
  "除斥": "投票なし",
  "欠席": "投票なし",
  "議場に不在であり、表決しなかった議員": "投票なし",
};

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = raw === UNKNOWN_CELL ? undefined : MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

/** 字形の揺れ（〇 U+3007・✕ U+2715）は凡例を引くときだけ寄せ、raw は原文のまま残す（#674）。凡例に無ければ例外（#569）。 */
export function legendOf(raw: string, votes: Record<string, string>, label: string): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  const meaning = votes[legendKey(raw)];
  if (!meaning) throw new Error(`${label}: cell "${raw}" is not in the legend (${Object.keys(votes).join("")})`);
  return meaning;
}

export interface SessionInfo {
  sessionId: string;
  /** 会期 index のラベル（「令和8年6月定例会」）。PDF の見出しと一致しなければ例外 */
  sessionLabel: string;
}

export interface PdfSource {
  pdf: VotePdf;
  pdfUrl: string;
}

type Vote = LocalRollCall["votes"][number];

interface Seen {
  rc: LocalRollCall;
  fingerprint: string;
}

/** 件名と賛否の対象は片方の PDF にしか無いことがあるので含めない（mergeInto が別に突き合わせる）。 */
function rowFingerprint(row: VotePdfRow, votes: Vote[]): string {
  const cells = votes.map((v) => `${v.nameText}=${v.value.raw}`).sort();
  return JSON.stringify([row.kind, row.number, row.counts ?? row.countsRaw, row.methodText, row.result, row.committeeReport ?? null, cells]);
}

/** 同じ議案が別の PDF にも出たとき。食い違えば例外（どちらが正しいか推定しない）。片方にしか無い件名・賛否の対象は補う。 */
function mergeInto(seen: Seen, row: VotePdfRow, fingerprint: string, date: string, pdfUrl: string): void {
  const { rc } = seen;
  if (seen.fingerprint !== fingerprint) throw new Error(`${rc.id}: content differs between PDFs (${rc.sourceUrl} vs ${pdfUrl})`);
  if (rc.date !== date) throw new Error(`${rc.id}: date differs between PDFs`);
  if (row.title !== "" && rc.title !== "" && row.title !== rc.title) throw new Error(`${rc.id}: title differs between PDFs ("${rc.title}" vs "${row.title}")`);
  if (row.voteSubject !== undefined && rc.voteSubject !== undefined && row.voteSubject !== rc.voteSubject) throw new Error(`${rc.id}: 賛否の対象 differs between PDFs`);
  if (rc.title === "") rc.title = row.title;
  if (rc.voteSubject === undefined && row.voteSubject !== undefined) rc.voteSubject = row.voteSubject;
}

/**
 * 1 会期の表決 PDF 群 → LocalRollCall（Issue #184）。
 * 同じ会期の PDF（全体版・部分集合版・同じファイルの複製）に出た同じ議案は 1 件にし、sourceUrl は最初に出た PDF。
 * 名簿に 1 人に決まらない氏名は memberId "" で unmatched に載せ、候補を全員列挙する（選ばない）。
 * 表決方法の凡例は PDF に無いので method の legend は原文と同じ。
 */
export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionInfo): { rollCalls: LocalRollCall[]; unmatched: LocalUnmatchedName[] } {
  const byId = new Map<string, Seen>();
  const unmatched = new Map<string, LocalUnmatchedName>();
  for (const { pdf, pdfUrl } of sources) {
    if (pdf.sessionLabel !== session.sessionLabel) throw new Error(`${pdfUrl}: PDF says ${pdf.sessionLabel}, session index says ${session.sessionLabel}`);
    const resolved = pdf.members.map((m) => matchName(m.nameText, roster));
    const ymd = pdf.date.replace(/-/g, "");
    for (const row of pdf.rows) {
      if (/[\s/\\]/.test(row.kind + row.number)) throw new Error(`${pdfUrl}: kind/number "${row.kind} ${row.number}" cannot be used in an id`);
      const id = `${TOTTORI_ASSEMBLY.id}-${session.sessionId}-${ymd}-${row.kind}-${row.number}`;
      const votes: Vote[] = row.cells.map((raw, i) => {
        const member = pdf.members[i];
        return { memberId: resolved[i].memberId, nameText: member.nameText, group: member.group, value: mapLegend(raw, legendOf(raw, pdf.legend.votes, id)) };
      });
      const fingerprint = rowFingerprint(row, votes);
      const seen = byId.get(id);
      if (seen) {
        mergeInto(seen, row, fingerprint, pdf.date, pdfUrl);
        continue;
      }
      votes.forEach((v, i) => {
        if (v.memberId !== "") return;
        const key = `${v.nameText}\t${v.group}`;
        const { candidates } = resolved[i];
        const u = unmatched.get(key) ?? { nameText: v.nameText, group: v.group, rollCallIds: [], ...(candidates.length ? { candidates } : {}) };
        u.rollCallIds.push(id);
        unmatched.set(key, u);
      });
      const rc: LocalRollCall = {
        id,
        assemblyId: TOTTORI_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date: pdf.date,
        kind: row.kind,
        number: row.number,
        title: row.title,
        method: { raw: row.methodText, legend: row.methodText },
        result: row.result,
        ...(row.counts !== undefined ? { counts: { voting: row.counts.voting, yes: row.counts.yes, no: row.counts.no } } : {}),
        ...(row.countsRaw !== undefined ? { countsRaw: row.countsRaw } : {}),
        ...(row.voteSubject !== undefined ? { voteSubject: row.voteSubject } : {}),
        ...(row.committeeReport !== undefined ? { committeeReport: row.committeeReport } : {}),
        votes,
        page: row.page,
        sourceUrl: pdfUrl,
      };
      byId.set(id, { rc, fingerprint });
    }
  }
  const rollCalls = [...byId.values()].map((s) => s.rc);
  for (const rc of rollCalls) if (rc.title === "") throw new Error(`${rc.id}: title is empty in every PDF`);
  return { rollCalls, unmatched: [...unmatched.values()] };
}
