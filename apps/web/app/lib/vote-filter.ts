import type { LocalVote, MemberDetail, TimelineEntry, VoteEntry } from "./data-contract";
import { isOnReport, legendText } from "./vote-subject";

/** 採決・表決のタブの絞り込み。1 つのチップが、どの行を残すかと、読み違えを防ぐ注記。 */
export interface VoteFilter {
  label: string;
  matches(entry: TimelineEntry): boolean;
  note?: string;
}

const vote = (label: string, matches: (v: VoteEntry) => boolean, note?: string): VoteFilter => ({ label, matches: (e) => e.kind === "vote" && matches(e), note });

const SANGIIN_FILTERS: readonly VoteFilter[] = [
  vote("賛成", (v) => v.value === "賛成"),
  vote("反対", (v) => v.value === "反対"),
  vote("投票なし", (v) => v.value === "投票なし", "欠席と棄権は区別できません（公式記録に理由は載りません）。"),
  vote(
    "会派と賛否が違う",
    (v) => v.value !== "投票なし" && v.groupValue !== undefined && v.groupValue !== v.value,
    "会派の賛否は、その採決で会派の多数が投じた側です。会派で同数だった採決と、本人の「投票なし」は入れていません。",
  ),
];

/** 同じ記号が PDF ごとに別の文字で入っている。見分けのつかないチップを 2 つ並べると、片方の件数を全部だと読まれる。 */
const SAME_MARK: Record<string, string> = { "〇": "○", "✕": "×", "－": "－", "―": "－", "−": "－", "-": "－" };

export const markOf = ({ raw }: Pick<LocalVote, "raw">) => SAME_MARK[raw] ?? raw.normalize("NFKC");

export const legendOf = (vote: Pick<LocalVote, "raw" | "legend">) => `${markOf(vote)}＝${legendText(vote)}`;

/** 地方議会は、凡例の原文のまま。この議員の表決に出てくる順で、件数順にはしない。 */
function localFilters(timeline: readonly TimelineEntry[]): VoteFilter[] {
  const legends = new Set(timeline.flatMap((e) => (e.kind === "localVote" ? [legendOf(e.vote)] : [])));
  return [...legends].map((label) => {
    const matches = (e: TimelineEntry) => e.kind === "localVote" && legendOf(e.vote) === label;
    const onReport = timeline.filter((e) => e.kind === "localVote" && matches(e) && isOnReport(e.vote, e)).length;
    return { label, matches, note: onReport > 0 ? `このうち${onReport.toLocaleString("ja-JP")}件は、委員会の報告（「採択」「不採択」など）に対する賛否で、件名の請願などそのものへの賛否ではありません。` : undefined };
  });
}

/** 衆議院は記名投票が数件しか無く、会議録に会派も「投票なし」も無いので、絞り込みを出さない。 */
export function voteFilters(tab: string, { house, timeline }: Pick<MemberDetail, "house" | "timeline">): readonly VoteFilter[] {
  if (tab === "localVote") return localFilters(timeline);
  return tab === "vote" && house === "sangiin" ? SANGIIN_FILTERS : [];
}
