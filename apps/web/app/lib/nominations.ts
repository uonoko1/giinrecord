import type { Nomination } from "@seiji-kiroku/shared";
import type { WithDistricts } from "./data-files";

export type NominationSummary = Pick<Nomination, "id" | "house" | "session" | "date" | "title">;

/** 議員 1 人の、1 回の投票。 */
export type MemberNomination = NominationSummary & Pick<Nomination, "sourceUrl"> & { ballot: string; /** 票が「無効」のときだけ */ invalidNote?: string };

export type NominationWithDistricts = WithDistricts<Nomination>;

/** 候補者の氏名ではない `ballot`。 */
export const NOT_A_NOMINEE: ReadonlySet<string> = new Set(["無効", "白票"]);

/**
 * 参議院の決選投票の「無効」。2 人のどちらかの氏名を書く投票だったことは、議長が投票の前に述べている
 * （会議録の 2025-10-21 と 2026-02-18。2 人は得票のある 2 人）。1 票ごとの無効の理由は、投票結果にも会議録にも無い。
 */
export function invalidNote({ house, title, tallies }: Pick<Nomination, "house" | "title" | "tallies">): string | undefined {
  const names = tallies.map((t) => t.ballot).filter((b) => !NOT_A_NOMINEE.has(b));
  if (house !== "sangiin" || !title.includes("決選投票") || names.length !== 2) return undefined;
  return `決選投票は、${names.join("か")}の氏名を書く投票でした。無効の票は、どちらの得票にも入っていません。無効になった理由は、投票結果に書かれていません。`;
}

export const nominationSummary = ({ id, house, session, date, title }: NominationSummary): NominationSummary => ({ id, house, session, date, title });

export function nominationsOf(nominations: readonly Nomination[], memberId: string): MemberNomination[] {
  return nominations.flatMap((n) => n.votes.filter((v) => v.memberId === memberId).map(({ ballot }) => ({ ...nominationSummary(n), sourceUrl: n.sourceUrl, ballot, ...(ballot === "無効" && { invalidNote: invalidNote(n) }) })));
}

export const nominationPath = ({ id }: Pick<Nomination, "id">): string => `/nominations/${id}`;

/** 「高市早苗 に投票」。無効と白票は、一次資料の言葉のまま。 */
export const ballotText = (ballot: string): string => (NOT_A_NOMINEE.has(ballot) ? ballot : `${ballot} に投票`);

export const nominationSourceName = ({ house }: Pick<Nomination, "house">): string => (house === "shugiin" ? "会議録" : "参院投票結果");
