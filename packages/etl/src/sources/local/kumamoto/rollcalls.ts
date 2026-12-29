import type { LocalMember, LocalRollCall, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { matchByExact } from "../name-match.ts";
import { numberRepeatedIds } from "../okinawa/rollcalls.ts";
import { resolveDate } from "../saga/rollcalls.ts";
import { KUMAMOTO_ASSEMBLY } from "./site.ts";
import type { SessionLink } from "./sessions.ts";
import { legendOf, type VotePdf, type VotePdfRow, type VotePdfTable } from "./votes-pdf.ts";

/**
 * 熊本県議会の採決結果表の行 → LocalRollCall（#781）。
 *
 * - 氏名は PDF も名簿もフルネームで、完全一致だけで引く。一致しなければ「未照合」に残す。
 * - `●`（継続審査）は賛成でも反対でもなく、`△`（棄権）は欠席と区別されている。どちらも凡例の原文だけを出す。
 * - `議` は行ごとに読む。議長が除斥された行では、別の議員の列に立つ（令和8年2月26日の第23号）。
 * - 請願は、凡例が `○` を「採択」、`×` を「不採択」と書くので、委員会の報告ではなく請願への賛否。
 */
const MAPPED: Readonly<Record<string, VoteValue>> = {
  "賛成・認定・採択": "賛成",
  "反対・不採択": "反対",
  "議長": "投票なし",
  "除斥": "投票なし",
  "欠席": "投票なし",
};

export function toLocalVote(raw: string, pdfLegend: VotePdf["legend"]): LocalVote {
  const legend = legendOf(raw, pdfLegend);
  const mapped = MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

export const PETITION_SUBJECT = "請願への賛否（凡例は ○ を「採択」、× を「不採択」と書く）";

/**
 * 人数の欄どうしが、原本で両立しない PDF。令和6年6月定例会の知事提出議案第２〜18号は、議決者数 47 に対して賛成が 48
 * （○ は 47 個。2026-12-29 に画像で確認）。数字として出さず、欄の原文を出す。
 * ほかの PDF で両立しなければ、読み違いの疑いとして `validateLocalAssemblies` が止める。
 */
const CONTRADICTORY_COUNTS: ReadonlySet<string> = new Set(["https://www.pref.kumamoto.jp/uploaded/attachment/253016.pdf"]);

export function countsOf(texts: VotePdfRow["counts"], pdfUrl: string): Pick<LocalRollCall, "counts" | "countsRaw"> {
  const [present, voting, yes, no, continued] = [texts.present, texts.voting, texts.yes, texts.no, texts.continued].map((text) => {
    if (!/^\d+$/.test(text)) throw new Error(`人数の欄が数字でない（${Object.values(texts).join("｜")}）`);
    return Number(text);
  });
  if (yes + no + continued > voting && CONTRADICTORY_COUNTS.has(pdfUrl)) {
    return { countsRaw: `出席者数「${present}」、議決者数「${voting}」、賛成「${yes}」、反対「${no}」、継続審査「${continued}」` };
  }
  return { counts: { present, voting, yes, no, ...(continued > 0 ? { continued } : {}) } };
}

export interface PdfSource {
  url: string;
  pdf: VotePdf;
}

function dateOf(text: string, session: SessionLink): string {
  const [, month, day] = /^(\d+)月(\d+)日$/.exec(text.normalize("NFKC")) ?? [];
  return resolveDate(session, Number(month), Number(day));
}

/** 番号は提出者ごとに 1 から付くので、id には提出者も入れる（請願の番号は `請第36号` で重ならない） */
const billKey = (kind: string, number: string): string => (number.startsWith("第") ? `${kind.replace(/（.+$/, "")}${number}` : number);

function toRollCall({ url, pdf }: PdfSource, table: VotePdfTable, row: VotePdfRow, session: SessionLink, roster: readonly LocalMember[]): LocalRollCall {
  const date = dateOf(row.dateText, session);
  return {
    id: `${KUMAMOTO_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${billKey(table.kind, row.number)}`,
    assemblyId: KUMAMOTO_ASSEMBLY.id,
    sessionId: session.sessionId,
    sessionLabel: session.sessionLabel,
    date,
    kind: table.kind,
    number: row.number,
    title: row.title,
    result: row.result,
    ...(table.kind === "請願" ? { voteSubject: PETITION_SUBJECT } : {}),
    ...countsOf(row.counts, url),
    votes: row.cells.map((raw, i) => {
      const { nameText, group } = table.members[i];
      return { memberId: matchByExact(nameText, roster).memberId, nameText, group, value: toLocalVote(raw, pdf.legend) };
    }),
    page: table.page,
    sourceUrl: url,
  };
}

export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionLink): LocalRollCall[] {
  return numberRepeatedIds(sources.flatMap((source) =>
    source.pdf.tables.flatMap((table) => table.rows.map((row) => toRollCall(source, table, row, session, roster)))));
}
