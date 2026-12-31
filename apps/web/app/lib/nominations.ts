import type { Nomination } from "@seiji-kiroku/shared";
import type { WithDistricts } from "./data-files";

export type NominationSummary = Pick<Nomination, "id" | "house" | "session" | "date" | "title">;

/** 議員 1 人の、1 回の投票。 */
export type MemberNomination = NominationSummary & Pick<Nomination, "sourceUrl"> & { ballot: string };

export type NominationWithDistricts = WithDistricts<Nomination>;

/** 候補者の氏名ではない `ballot`。 */
export const NOT_A_NOMINEE: ReadonlySet<string> = new Set(["無効", "白票"]);

export const nominationSummary = ({ id, house, session, date, title }: NominationSummary): NominationSummary => ({ id, house, session, date, title });

export function nominationsOf(nominations: readonly Nomination[], memberId: string): MemberNomination[] {
  return nominations.flatMap((n) => n.votes.filter((v) => v.memberId === memberId).map(({ ballot }) => ({ ...nominationSummary(n), sourceUrl: n.sourceUrl, ballot })));
}

export const nominationPath = ({ id }: Pick<Nomination, "id">): string => `/nominations/${id}`;

/** 「高市早苗 に投票」。無効と白票は、一次資料の言葉のまま。 */
export const ballotText = (ballot: string): string => (NOT_A_NOMINEE.has(ballot) ? ballot : `${ballot} に投票`);

export const nominationSourceName = ({ house }: Pick<Nomination, "house">): string => (house === "shugiin" ? "会議録" : "参院投票結果（PDF）");
