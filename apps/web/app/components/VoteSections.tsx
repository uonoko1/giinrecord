import { type ReactNode, useEffect, useId, useState } from "react";
import { Link, useSearchParams } from "react-router";

/** 1 回の投票での、議員 1 人の票。採決と、内閣総理大臣の指名で使う。 */
interface CastVote { memberId: string; nameText: string; district?: string }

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
