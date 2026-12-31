import { formatDate } from "../lib/format";
import { ballotText, type MemberNomination, nominationPath, nominationSourceName } from "../lib/nominations";

/** 内閣総理大臣の指名での、本人の投票先。賛否ではないので、採決の件数にも表にも入れない。 */
export function MemberNominations({ nominations }: { nominations: MemberNomination[] }) {
  if (nominations.length === 0) return null;
  return (
    <section className="member-day" aria-labelledby="nominations">
      <h2 id="nominations" className="member-date">
        内閣総理大臣の指名
      </h2>
      <ul className="member-rows">
        {nominations.map((n) => (
          <li key={n.id} className="member-row">
            <div className="member-row-body">
              <p className="member-row-title">
                <a className="member-rollcall" href={nominationPath(n)}>
                  {ballotText(n.ballot)}
                </a>
              </p>
              <p className="member-row-meta">
                <time dateTime={n.date}>{formatDate(n.date)}</time> ・ {n.title} ・{" "}
                <a href={n.sourceUrl} target="_blank" rel="noopener noreferrer">
                  {nominationSourceName(n)}
                </a>
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
