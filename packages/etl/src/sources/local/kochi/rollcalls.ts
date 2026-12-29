import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { isoDate, KOCHI_ASSEMBLY } from "./site.ts";
import { UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
// 氏名の突き合わせは 7 県で共通（#636）。規則と、なぜ部分列一致なのかは name-match.ts に書いてある。
import { localNameKey as nameKey, matchBySubsequence as matchName, type NameMatch } from "../name-match.ts";
// 字形の揺れ（〇 U+3007・✕ U+2715）は凡例を引くときだけ寄せる。raw は原文のまま（#674）。
import { legendKey } from "../glyph-variants.ts";

export type { NameMatch };
export { nameKey, matchName };

/**
 * 高知県議会の表決 PDF の行 → LocalRollCall（Issue #220）。
 * - 議決年月日・議決結果の「〃」は「上の行と同じ」なので上の行から継ぐ。議決結果は原文の「〃」を resultRaw に残す（#1609）。
 * - counts は賛成者数・反対者数の公表値で、votes から数え直さない。表決方法・表決者数・出席者数の欄は PDF に無いので付けない。
 * - mapped は凡例の文言が MAPPED と完全一致するときだけ（docs/DATA_CONTRACT.md）。
 */

/** 凡例の意味の原文 → 国会の値。「票を投じていない」と凡例が言う意味は 投票なし。 */
const MAPPED: Record<string, VoteValue> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長": "投票なし",
  "副議長が議長の職務を代理": "投票なし",
  "欠席": "投票なし",
  "除斥": "投票なし",
  "議場に不在であった議員": "投票なし",
};

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = raw === UNKNOWN_CELL ? undefined : MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

/** 凡例に無いセルは字形を寄せても無ければ例外（丸めない・推定しない。#569）。 */
export function legendOf(raw: string, votes: Record<string, string>, label: string): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  const meaning = votes[legendKey(raw)];
  if (!meaning) throw new Error(`${label}: cell "${raw}" is not in the legend (${Object.keys(votes).join("")})`);
  return meaning;
}

export interface SessionInfo {
  sessionId: string;
  /** 会期 index のリンク文言（「令和８年６月定例会」）。PDF の表題と一致しなければ例外 */
  sessionLabel: string;
}

export interface PdfSource {
  pdf: VotePdf;
  pdfUrl: string;
}

/** 議決年月日の原文（「R8.7.10」。R は令和） */
const DATE = /^R([0-9]+)\.([0-9]+)\.([0-9]+)$/;
/** 「上の行と同じ」の記号 */
export const DITTO = /^[〃″”]$/;

/**
 * 件名の「同意議案」と、議決結果の「同意」は必ず対になる（16 会期 756 行のうち、原文に結果が書かれた 121 行すべて）。
 * 対にならない「〃」は県の PDF の書き落としなので継がない。令和6年12月の第41号・第42号がそれで、
 * PDF は「原案可決」の続きに「〃」と書き、県の HTML は「同意」と書いている。どちらにも寄せない（#1609）。
 */
const fitsTitle = (result: string, title: string): boolean => (result === "同意") === title.includes("同意議案");

export function parseDateText(text: string): string | undefined {
  const m = text.normalize("NFKC").replace(/[\s　]/g, "").match(DATE);
  if (!m) return undefined;
  return isoDate(2018 + Number(m[1]), Number(m[2]), Number(m[3]));
}

const nameGroupKey = (nameText: string, group: string) => `${nameText}\t${group}`;

export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionInfo): { rollCalls: LocalRollCall[]; unmatched: LocalUnmatchedName[] } {
  const rollCalls: LocalRollCall[] = [];
  const candidates = new Map<string, NameMatch["candidates"]>();
  for (const { pdf, pdfUrl } of sources) {
    if (pdf.sessionLabel !== session.sessionLabel) throw new Error(`${pdfUrl}: PDF says ${pdf.sessionLabel}, session index says ${session.sessionLabel}`);
    const resolved = pdf.members.map((m) => matchName(m.nameText, roster));
    pdf.members.forEach((m, i) => {
      if (resolved[i].memberId === "" && resolved[i].candidates.length > 0) candidates.set(nameGroupKey(m.nameText, m.group), resolved[i].candidates);
    });
    let date: string | undefined;
    let above: string | undefined;
    for (const row of pdf.rows) {
      if (DITTO.test(row.dateText)) {
        if (!date) throw new Error(`${pdfUrl}: ${row.number}: 議決年月日が「${row.dateText}」だが上の行が無い`);
      } else {
        const parsed = parseDateText(row.dateText);
        if (!parsed) throw new Error(`${pdfUrl}: ${row.number}: 議決年月日 "${row.dateText}" が読めない`);
        date = parsed;
      }
      const ditto = DITTO.test(row.result);
      if (!ditto) above = row.result;
      if (above === undefined) throw new Error(`${pdfUrl}: ${row.number}: 議決結果が「${row.result}」だが上の行が無い`);
      if (/[\s/\\]/.test(row.kind + row.number)) throw new Error(`${pdfUrl}: kind/number "${row.kind} ${row.number}" cannot be used in an id`);
      const id = `${KOCHI_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${row.kind}-${row.number}`;
      const votes: LocalRollCall["votes"] = row.cells.map((raw, i) => {
        const value = mapLegend(raw, legendOf(raw, pdf.legend.votes, id));
        const member = pdf.members[i];
        return { memberId: resolved[i].memberId, nameText: member.nameText, group: member.group, value };
      });
      rollCalls.push({
        id,
        assemblyId: KOCHI_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date,
        kind: row.kind,
        number: row.number,
        title: row.title,
        result: fitsTitle(above, row.title) ? above : row.result,
        ...(ditto ? { resultRaw: row.result } : {}),
        ...(row.counts ? { counts: row.counts } : {}),
        votes,
        page: row.page,
        sourceUrl: pdfUrl,
      });
    }
  }
  numberDuplicateIds(rollCalls);
  const unmatched = unmatchedNames(rollCalls).map((u) => {
    const c = candidates.get(nameGroupKey(u.nameText, u.group));
    return c ? { ...u, candidates: c } : u;
  });
  return { rollCalls, unmatched };
}

/** 同じ議決日・種別・番号の行が複数なら、出た順に全部へ -1, -2 … を足す（徳島・奈良と同じ規則） */
function numberDuplicateIds(rollCalls: LocalRollCall[]): void {
  const total = new Map<string, number>();
  for (const rc of rollCalls) total.set(rc.id, (total.get(rc.id) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const rc of rollCalls) {
    if ((total.get(rc.id) ?? 0) <= 1) continue;
    const n = (seen.get(rc.id) ?? 0) + 1;
    seen.set(rc.id, n);
    rc.id = `${rc.id}-${n}`;
  }
}

/** memberId の空の票を、氏名と会派ごとに 1 行へまとめる */
function unmatchedNames(rollCalls: readonly LocalRollCall[]): LocalUnmatchedName[] {
  const byName = new Map<string, LocalUnmatchedName>();
  for (const rc of rollCalls) {
    for (const v of rc.votes) {
      if (v.memberId !== "") continue;
      const key = nameGroupKey(v.nameText, v.group);
      const u = byName.get(key) ?? { nameText: v.nameText, group: v.group, rollCallIds: [] };
      if (!u.rollCallIds.includes(rc.id)) u.rollCallIds.push(rc.id);
      byName.set(key, u);
    }
  }
  return [...byName.values()];
}
