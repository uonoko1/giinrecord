import { VOTE_DISCLOSURE } from "./assemblies";
import type { MemberSummary } from "./data-contract";

const collator = new Intl.Collator("ja", { numeric: true });

/** 都道府県の並び（団体コード順）は、調査表の行の順から取る。 */
const PREFECTURES = VOTE_DISCLOSURE.rows.filter((r) => r.kind === "prefectural").map((r) => r.label);

/** 「東京」「東京4」「鳥取・島根」の都道府県の順番。比例と、県議会の選挙区は末尾の同じ順位。 */
function prefectureRank(district: string): number {
  const name = district.replace(/(\d+|・.*)$/, "");
  return PREFECTURES.includes(name) ? PREFECTURES.indexOf(name) : PREFECTURES.length;
}

export interface DistrictMembers {
  district: string;
  members: MemberSummary[];
}

/** 国会の選挙区は北海道から順（「東京2」は「東京10」より前）。選挙区の中はかな順。 */
export function groupByDistrict(members: readonly MemberSummary[]): DistrictMembers[] {
  const byDistrict = new Map<string, MemberSummary[]>();
  for (const m of members) byDistrict.set(m.district, [...(byDistrict.get(m.district) ?? []), m]);
  return [...byDistrict]
    .map(([district, list]) => ({ district, members: list.sort((a, b) => collator.compare(a.kana, b.kana)) }))
    .sort((a, b) => prefectureRank(a.district) - prefectureRank(b.district) || collator.compare(a.district, b.district));
}
