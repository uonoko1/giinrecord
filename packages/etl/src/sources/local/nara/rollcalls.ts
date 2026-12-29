import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { NARA_ASSEMBLY } from "./site.ts";
import { legendMeaning, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
// 氏名の突き合わせは 7 県で共通（#636）。部分列一致にした理由は name-match.ts に書いてある。
// 部分列一致が要るのは、文字層で字が欠ける列があるため（「芦髙清友」の外字「芦」は 6月定例会分、「西川均」の「均」は両方）。
import { localNameKey as nameKey, matchBySubsequence as matchName, type NameMatch } from "../name-match.ts";

export type { NameMatch };
export { nameKey, matchName };

/**
 * 奈良県議会の表決 PDF の行 → LocalRollCall（Issue #202）。
 * 表決方法・人数の欄は PDF に無いので method / counts は書かない（推定しない）。
 */

/**
 * 凡例の意味の原文 → 国会の値。完全一致のときだけ mapped を付ける（docs/DATA_CONTRACT.md）。
 * 「票を投じていない」と凡例が言う意味は 投票なし。「退」（表決を棄権）は対応づけない。
 */
const MAPPED: Record<string, VoteValue> = {
  "賛成": "賛成",
  "反対（起立採決において、起立しなかった議員）": "反対",
  "議長": "投票なし",
  "副議長が議長職務を代行した場合": "投票なし",
  "除斥": "投票なし",
  "欠席": "投票なし",
  "不在（除斥、欠席及び表決を棄権した場合を除く）": "投票なし",
};

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = raw === UNKNOWN_CELL ? undefined : MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

/** 字形の揺れは凡例を引くときだけ寄せ、raw は原文のまま（#674）。寄せても凡例に無いセルは例外（丸めない・推定しない。#569）。 */
export function legendOf(raw: string, votes: Record<string, string>, label: string): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  const meaning = legendMeaning(raw, votes);
  if (!meaning) throw new Error(`${label}: cell "${raw}" is not in the legend (${Object.keys(votes).join("")})`);
  return meaning;
}

export interface SessionInfo {
  sessionId: string;
  /** 会期 index のリンク文言（「令和8年6月定例会」）。PDF の見出しと一致しなければ例外 */
  sessionLabel: string;
}

export interface PdfSource {
  pdf: VotePdf;
  pdfUrl: string;
}

const nameGroupKey = (nameText: string, group: string): string => `${nameText}\t${group}`;

/** 種別の 2 列の縦書きを読み違えたまま公開した id。採決のページの URL なので、種別を正した後も変えない（#1273） */
const PUBLISHED_IDS: Readonly<Record<string, string>> = {
  "pref-29-2026-09-20261023-議員提出議案-議第87号": "pref-29-2026-09-20261023-議議案員提出-議第87号",
};

export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionInfo): { rollCalls: LocalRollCall[]; unmatched: LocalUnmatchedName[] } {
  const rollCalls: LocalRollCall[] = [];
  const baseIds = new Map<string, number>();
  const candidatesByName = new Map<string, NameMatch["candidates"]>();
  for (const { pdf, pdfUrl } of sources) {
    if (pdf.sessionLabel !== session.sessionLabel) throw new Error(`${pdfUrl}: PDF says ${pdf.sessionLabel}, session index says ${session.sessionLabel}`);
    const resolved = pdf.members.map((m) => matchName(m.nameText, roster));
    resolved.forEach((match, i) => {
      if (match.memberId === "" && match.candidates.length > 0) candidatesByName.set(nameGroupKey(pdf.members[i].nameText, pdf.members[i].group), match.candidates);
    });
    const ymd = pdf.date.replace(/-/g, "");
    const unnumbered = new Map<string, number>();
    for (const row of pdf.rows) {
      if (/[\s/\\]/.test(row.kind + row.number)) throw new Error(`${pdfUrl}: kind/number "${row.kind} ${row.number}" cannot be used in an id`);
      let numberForId = row.number;
      if (!/\d/.test(row.number)) {
        const n = (unnumbered.get(row.kind) ?? 0) + 1;
        unnumbered.set(row.kind, n);
        numberForId = `無番号${n}`;
      }
      const id = `${NARA_ASSEMBLY.id}-${session.sessionId}-${ymd}-${row.kind}-${numberForId}`;
      const base = PUBLISHED_IDS[id] ?? id;
      baseIds.set(base, (baseIds.get(base) ?? 0) + 1);
      const votes: LocalRollCall["votes"] = row.cells.map((raw, i) => {
        const value = mapLegend(raw, legendOf(raw, pdf.legend.votes, base));
        const member = pdf.members[i];
        return { memberId: resolved[i].memberId, nameText: member.nameText, group: member.group, value };
      });
      rollCalls.push({
        id: base,
        assemblyId: NARA_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date: pdf.date,
        kind: row.kind,
        number: row.number,
        title: row.title,
        result: row.result,
        votes,
        page: row.page,
        sourceUrl: pdfUrl,
      });
    }
  }
  // 同じ id の行が複数なら、出た順に全部へ -1, -2 … を足す（徳島と同じ規則）。unmatched の rollCallIds はこの後の id で集める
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
  const unmatchedList = [...unmatched.values()].map((u) => {
    const candidates = candidatesByName.get(nameGroupKey(u.nameText, u.group));
    return candidates ? { ...u, candidates } : u;
  });
  return { rollCalls, unmatched: unmatchedList };
}
