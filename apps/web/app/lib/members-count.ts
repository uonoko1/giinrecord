import type { MemberSummary } from "./data-contract";

/**
 * 議員を人数として数えるときの現職判定（#351、#355）。
 *
 * `current: false`（任期満了などで退任）は収録を続けるが数えない。足すと参議院が 307 名になり、定数 248 を超える（読者は「参議院議員が 307 人いる」と読む）。
 * `current` の無い古いデータは現職（`/members` の既定と同じ）。
 * 収録範囲（`/coverage`）は元職も数えるので、これを使わない（`buildCoverage` のコメント）。
 */
export const isCurrentMember = (m: Pick<MemberSummary, "current">): boolean => m.current !== false;

/**
 * 院で絞った現職判定。#441 以降、画面は使わない（院ごとの現職数は `members/by-assembly.json` の `current`）。
 * 「現職とは何か」の定義を 1 か所に置くために残している。使うなら ETL の `membersByAssembly`（`current !== false`）とずれていないか確かめる。
 */
export const isCurrentOf = (house: MemberSummary["house"]) => (m: Pick<MemberSummary, "house" | "current">): boolean =>
  m.house === house && isCurrentMember(m);
