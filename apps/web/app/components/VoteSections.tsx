import { Fragment, type ReactNode, useEffect, useId, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { type Breakdown, inGroup, listOrder, type Side } from "../lib/vote-breakdown";

/** 1 回の投票での、議員 1 人の票。採決と、内閣総理大臣の指名で使う。 */
interface CastVote { memberId: string; nameText: string; group?: string; district?: string }

interface VoteView<V> {
  votes: V[];
  mark?: (vote: V) => ReactNode;
  note: (vote: V) => string | undefined;
}

/** 選んだ選挙区はクエリ（?district=）に持つ。議員ページから戻っても、共有しても、同じ選挙区が開く。 */
export function DistrictSection<V extends CastVote>({ votes, districts, house, what, mark, note }: VoteView<V> & { districts: string[]; house: string; what: "採決" | "投票" }) {
  const selectId = useId();
  const [params, setParams] = useSearchParams();
  // hydration はプリレンダーの DOM の selected を直さないので、描画には state を使い、マウント後に URL から同期する（/members と同じ）
  const [district, setDistrict] = useState("");
  const queried = params.get("district") ?? "";
  useEffect(() => setDistrict(districts.includes(queried) ? queried : ""), [queried, districts]);
  const found = district ? votes.filter((v) => v.district === district) : [];
  const unplaced = votes.filter((v) => !v.district).length;
  return (
    <section className="rollcall-district" aria-labelledby="district">
      <h2 id="district" className="rollcall-group-name">
        選挙区でさがす
      </h2>
      {districts.length === 0 ? (
        <p className="rollcall-district-note">この{what}には、名簿と照合できた票が無いため、選挙区を載せていません。</p>
      ) : (
        <>
          <p className="rollcall-district-note">氏名の横は、{what}の日の選挙区です（{house}の議員名簿による）。{unplaced > 0 && `${unplaced}名は、名簿と照合できず、選挙区を載せていません。`}</p>
          <label className="rollcall-district-field" htmlFor={selectId}>
            選挙区
            <select id={selectId} value={district} onChange={(e) => setParams(e.target.value ? { district: e.target.value } : {}, { replace: true, preventScrollReset: true })}>
              <option value="">選んでください</option>
              {districts.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
          <div role="status">{district && `${district}の議員 ${found.length}名`}</div>
          <VoteList votes={found} mark={mark} note={note} />
        </>
      )}
    </section>
  );
}

function VoteList<V extends CastVote>({ votes, mark, note }: VoteView<V>) {
  if (votes.length === 0) return null;
  return (
    <ul className="rollcall-votes">
      {votes.map((v, i) => (
        <li key={`${v.memberId || v.nameText}-${i}`} className="rollcall-vote">
          {mark?.(v)}
          {v.memberId ? <Link to={`/members/${v.memberId}`}>{v.nameText}</Link> : <span>{v.nameText}</span>}
          {note(v) && <span className="rollcall-vote-note">{note(v)}</span>}
        </li>
      ))}
    </ul>
  );
}

export function VoteSection<V extends CastVote>({ id, name, votes, mark, note, children }: VoteView<V> & { id: string; name: string; children: ReactNode }) {
  return (
    <section className="rollcall-group" aria-labelledby={id}>
      <h2 id={id} className="rollcall-group-name">
        {name}
      </h2>
      <p className="rollcall-group-tally num">{children}</p>
      <VoteList votes={votes} mark={mark} note={note} />
    </section>
  );
}

/** 会派ごとの人数の表と、下の一覧への目次。人を隠さないので、印刷・ページ内検索・JavaScript なしでも全員が残る。 */
export function VoteSummary<V extends CastVote>({ breakdown, target, children }: { breakdown: Breakdown<V>; target?: string | null; children?: ReactNode }) {
  const { total, sides, lists, groups } = breakdown;
  const order = listOrder(breakdown);
  return (
    <section className="rollcall-summary" aria-labelledby="summary">
      <h2 id="summary" className="rollcall-group-name">
        {groups.length > 1 ? "会派ごとの人数" : "賛否ごとの一覧"}
      </h2>
      {target && <p className="rollcall-target">{target}</p>}
      {groups.length > 1 && <GroupTable sides={sides} groups={groups} />}
      {children}
      <p className="rollcall-summary-note">{`${total}名の一覧へ${order && `（${order}）`}`}</p>
      <ul className="rollcall-summary-sides">
        {lists.map((s) => (
          <li key={s.id}>
            <a href={`#${s.id}`}>{s.name}</a> <span className="num">{`${s.votes.length}名`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 長い凡例は列の幅に入らない。表のすぐ下の目次には全部出る */
const SHORT = 4;

function GroupTable<V extends CastVote>({ sides, groups }: Pick<Breakdown<V>, "sides" | "groups">) {
  return (
    <table className="rollcall-groups num">
      <thead>
        <tr>
          <th scope="col">会派</th>
          <th scope="col">人数</th>
          {sides.map((s) => (
            <th key={s.id} scope="col" aria-label={s.name}>
              {s.mark}
              {s.meaning && s.meaning !== s.mark && s.meaning.length <= SHORT && <small>{s.meaning}</small>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {groups.map(({ name, size }, gi) => (
          <tr key={name}>
            <th scope="row">{name || NO_GROUP}</th>
            <td>{size}</td>
            {sides.map((s) => {
              const n = inGroup(s.votes, name).length;
              return (
                <td key={s.id}>
                  {n === 0 ? (
                    0
                  ) : (
                    <a href={`#${s.id}-${gi}`} aria-label={`${s.mark} ${n}名`}>
                      {n}
                    </a>
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const NO_GROUP = "会派の記載がありません";

/** 賛否ごとの一覧。`target` は何への賛否か。表や目次から飛んで来た人に、上の注記は見えない。会派の順は表と同じで、会派の中は公表された順のまま。 */
export function VoteLists<V extends CastVote>({ breakdown: { total, lists, groups }, target, describe, mark, note }: Omit<VoteView<V>, "votes"> & { breakdown: Breakdown<V>; target?: (side: Side<V>) => string | null; describe?: (side: Side<V>) => string }) {
  return lists.map((s) => (
    <section key={s.id} className="rollcall-group" aria-labelledby={s.id}>
      <h2 id={s.id} className="rollcall-group-name rollcall-side-name">
        {s.name}
      </h2>
      {target?.(s) && <p className="rollcall-target">{target(s)}</p>}
      <p className="rollcall-group-tally num">
        {`${total}名のうち${s.votes.length}名${describe ? ` ・ ${describe(s)}` : ""}`}
      </p>
      {groups.length < 2 && <VoteList votes={s.votes} mark={mark} note={note} />}
      {groups.length > 1 &&
        groups.map(({ name, size }, gi) => {
          const votes = inGroup(s.votes, name);
          if (votes.length === 0) return null;
          return (
            <Fragment key={name}>
              <h3 id={`${s.id}-${gi}`} className="rollcall-side-group">
                {name || NO_GROUP}
                <span className="num">{`${size}名のうち${votes.length}名`}</span>
              </h3>
              <VoteList votes={votes} mark={mark} note={note} />
            </Fragment>
          );
        })}
    </section>
  ));
}
