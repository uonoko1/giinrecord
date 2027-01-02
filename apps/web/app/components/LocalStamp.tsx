import { localVoteTone } from "../lib/assemblies";
import type { LocalVote } from "../lib/data-contract";
import { legendText } from "../lib/vote-subject";
import "./stamp.css";

/** 文字は表決結果の原文、aria-label は「原文（凡例）」。色は凡例が国会の値に対応づくときだけ。 */
export function LocalStamp({ vote }: { vote: LocalVote }) {
  return (
    <span className="member-stamp" data-tone={localVoteTone(vote)} role="img" aria-label={`${vote.raw}（${legendText(vote)}）`}>
      {vote.raw}
    </span>
  );
}
