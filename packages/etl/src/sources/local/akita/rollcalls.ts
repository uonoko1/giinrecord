import type { LocalMember, LocalRollCall, LocalUnmatchedName, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { AKITA_ASSEMBLY, isoDate } from "./site.ts";
import { legendOf, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "./votes-pdf.ts";
// 氏名の突き合わせは 10 県で共通（#636）。秋田の PDF はフルネーム（縦書き）。
import { localNameKey as nameKey, matchBySubsequence as matchName } from "../name-match.ts";

export { nameKey, matchName };

/**
 * 秋田県議会「各議員の表決状況」PDF の行 → LocalRollCall（#759）。
 *
 * 名寄せ: 秋田には字形違いの `高橋` が 3 人いる（`高橋 健` U+9AD8、`髙橋 豪`・`髙橋武浩` U+9AD9。#615 が実測）。
 * `localNameKey` は 髙/高 を寄せるので 3 人は名で分かれる。名まで同じ 2 人が出たら 1 人に決まらず
 * unmatched に落ちる（別人に寄せない。#569）。
 *
 * 議決日: 154 / 154 本の本文に `M月D日` が、見出しに和暦の年がある（#753）。
 * 見出しの `（１２月２２日）` は無い本があるので使わない（`sessionOf`）。
 *
 * `mapped` は凡例の文言が `MAPPED` と完全一致するときだけ付ける（docs/DATA_CONTRACT.md）。
 */

/**
 * 凡例の意味の原文 → 国会の値。
 *
 * 秋田の凡例は 4 通り（A 130 / B 10 / C 9 / D 5 本。#753 が数え、154 本で確かめた）。
 * A / B / C に出る意味はこの 7 つだけ（実測 2026-09-13）。
 *
 * 凡例 D（`H231004giketu.pdf` `h2306giketu.pdf` `h231101giketu.pdf` `h231129giketu.pdf` `h231202giketu.pdf`）は
 * `「－」：棄権又は議場に不在` と 1 記号に 2 つの意味を書く。棄権（議場に居て賛否を示さない）と
 * 議場に不在は別の事実なので、どちらかに決めるのは推定になる（#569）。表に入れず、`raw` と `legend` の原文だけを残す。
 * 滋賀（#741）のように `抽出不能` にもしない。凡例が在り原文がそう書いている事実が消えるから。
 * 2026-09-13 時点で `－` が本文セルに出る 4 本（7 セル）はすべて凡例 A で、D の 5 本では 1 セルも動かない。
 * 将来 D の形に `－` が出たとき黙って `棄権` にも `抽出不能` にもならないための判断である。
 *
 * `副` `退` `白` は入れない。秋田の凡例 4 通りにも本文セルにも 1 つも出ない（#753 と 154 本で確かめた）。
 */
const MAPPED: Record<string, VoteValue> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長": "投票なし",
  "欠席": "投票なし",
  "棄権": "投票なし",
  "除斥": "投票なし",
  "議場に不在": "投票なし",
};

export function mapLegend(raw: string, legend: string): LocalVote {
  const mapped = raw === UNKNOWN_CELL || legend === UNKNOWN_LEGEND ? undefined : MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

export interface SessionInfo {
  sessionId: string;
  /** 会期の見出しの原文（「平成２９年第２回定例会（１２月２２日）」） */
  sessionLabel: string;
  year: number;
  month: number;
}

export interface PdfSource {
  pdf: VotePdf;
  pdfUrl: string;
}

/** 会期の月より 6 か月以上前の月は翌年（11月・12月定例会の 1月議決。docs/DATA_CONTRACT.md）。 */
export function resolveDate(session: { year: number; month: number }, month: number, day: number): string {
  const year = session.month - month >= 6 ? session.year + 1 : session.year;
  return isoDate(year, month, day);
}

/** 議決月日の欄（「12月22日」。全角もある）→ 月・日。読めなければ undefined（推定しない）。 */
export function parseDateText(text: string): { month: number; day: number } | undefined {
  const m = text.normalize("NFKC").replace(/[\s　]/g, "").match(/^(\d{1,2})月(\d{1,2})日$/);
  if (!m) return undefined;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  return { month, day };
}

/**
 * この PDF の会期の年と月（`sessionId` と年またぎの判定に使う）。
 *
 * 年は見出しの和暦から取り、無ければ例外にする（日付の無い記録を出さない）。
 * 見出しの `（１２月２２日）` は無い本がある（`平成２３年６月定例会` / `平成２４年第２回定例会（９月議会）`）ので月には使わず、
 * 議決月日の最大の月を採る。秋田の PDF は 1 本会議日ぶんで、154 本中 152 本は月が 1 つ、
 * 2 本は 11月と12月が混ざる（年またぎではない）。年またぎの判定は「議決が会期の後半か」を知れば足りるので大きいほうを採る。
 */
export function sessionOf(pdf: VotePdf, pdfUrl: string): { year: number; month: number } {
  if (pdf.year === undefined) throw new Error(`${pdfUrl}: 見出しから和暦の年が読めない（${JSON.stringify(pdf.headingText)}）`);
  const months = pdf.rows.map((r) => parseDateText(r.dateText)?.month).filter((m): m is number => m !== undefined);
  if (months.length === 0) throw new Error(`${pdfUrl}: 議決月日が 1 行も読めない`);
  return { year: pdf.year, month: Math.max(...months) };
}

/** id に使えない文字（区切りと空白）を落とす。原文は `number` / `title` に残る。 */
const idPart = (s: string): string => s.replace(/[\s　/\\]/g, "");

export interface Converted {
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  /** 議決日が読めず採決にしなかった行の数。154 本 3,985 行で 0（2026-09-13）。欄の形が変わった会期に気づくためにある。 */
  skippedRows: number;
}

export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionInfo): Converted {
  const rollCalls: LocalRollCall[] = [];
  const baseIds = new Map<string, number>();
  const matchOf = new Map<string, ReturnType<typeof matchName>>();
  let skippedRows = 0;
  for (const { pdf, pdfUrl } of sources) {
    const resolved = pdf.members.map((m) => {
      const hit = matchName(m.nameText, roster);
      matchOf.set(`${m.nameText}\t${m.group}`, hit);
      return hit;
    });
    for (const row of pdf.rows) {
      const md = parseDateText(row.dateText);
      if (!md) { skippedRows++; continue; }
      const date = resolveDate(session, md.month, md.day);
      // 番号が空の行がある。件名で代え、どちらも空なら名の無い採決になるので例外
      const key = row.number !== "" ? row.number : row.title;
      if (key === "") throw new Error(`${pdfUrl}: page ${row.page}: 議案等番号も件名も空の行がある`);
      const base = `${AKITA_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${idPart(key)}`;
      baseIds.set(base, (baseIds.get(base) ?? 0) + 1);
      const votes: LocalRollCall["votes"] = row.cells.map((raw, i) => {
        const legend = legendOf(raw, pdf.legend.votes);
        const member = pdf.members[i];
        return { memberId: resolved[i].memberId, nameText: member.nameText, group: member.group, value: mapLegend(raw, legend) };
      });
      rollCalls.push({
        id: base,
        assemblyId: AKITA_ASSEMBLY.id,
        sessionId: session.sessionId,
        sessionLabel: session.sessionLabel,
        date,
        // 種別の欄が無く、番号に `議案第184号` `認定第1号` と混ざる。起こすのは推定なので列見出し `議案等番号` の単位を書く
        kind: "議案等",
        number: row.number,
        title: row.title,
        result: row.result,
        // 簡易表決でも全員ぶんの記号が入る（#615 が令和8年7月3日版の 13 行で実測）。凡例に無い方法は原文のまま
        ...(row.method !== "" ? { method: { raw: row.method, legend: pdf.legend.methods[row.method] ?? row.method } } : {}),
        ...(row.counts ? { counts: { yes: row.counts.yes, no: row.counts.no, voting: row.counts.voting } } : {}),
        votes,
        page: row.page,
        sourceUrl: pdfUrl,
      });
    }
  }
  // 同じ議決日で同じ id の行が複数なら、出た順に全部へ -1, -2 … を足す（9 県と同じ規則）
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
      const key = `${v.nameText}\t${v.group}`;
      const u = unmatched.get(key) ?? { nameText: v.nameText, group: v.group, rollCallIds: [] };
      if (!u.rollCallIds.includes(rc.id)) u.rollCallIds.push(rc.id);
      unmatched.set(key, u);
    }
  }
  // `reason` は buildLocalAssembly が全県を通る 1 か所で付ける（県ごとだと足し忘れが黙って落ちる。#680）
  const unmatchedList = [...unmatched.values()].map((u) => {
    const match = matchOf.get(`${u.nameText}\t${u.group}`);
    return { ...u, ...(match && match.candidates.length > 0 ? { candidates: match.candidates } : {}) };
  });
  return { rollCalls, unmatched: unmatchedList, skippedRows };
}
