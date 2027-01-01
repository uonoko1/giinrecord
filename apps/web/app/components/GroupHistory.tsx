import { Fragment } from "react";
import type { GroupStep } from "../lib/group-history";
import type { MemberDetail } from "../lib/data-contract";

export const GROUP_HISTORY_ID = "group-history";

const NOTE: Record<MemberDetail["house"], string> = {
  shugiin: "日付は、その会派だったと議員一覧か会議録で確かめられた日です。変わった日そのものは公表されていません。",
  sangiin: "国会ごとの議員名簿に書かれた会派です。変わった日は書かれていません。会派の名前だけが変わった場合もあります。",
};

/** いつどの会派だったか。理由は一次資料に無いので書かない。 */
export function GroupHistory({ house, steps }: { house: MemberDetail["house"]; steps: readonly GroupStep[] }) {
  if (steps.length === 0) return null;
  return (
    <section id={GROUP_HISTORY_ID} className="member-groups" aria-labelledby="group-history-heading">
      <h2 id="group-history-heading" className="member-date">
        会派の移り変わり
      </h2>
      <dl>
        {steps.map(({ group, when }) => (
          <Fragment key={when}>
            <dt className="num">{when}</dt>
            <dd>{group}</dd>
          </Fragment>
        ))}
      </dl>
      <p className="member-note">{NOTE[house]}</p>
    </section>
  );
}
