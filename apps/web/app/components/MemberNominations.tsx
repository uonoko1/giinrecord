import { formatDate, formatYearMonth } from "../lib/format";
import { ballotText, type MemberNomination, nominationPath, nominationSourceName } from "../lib/nominations";
import { KeptDetails } from "./KeptDetails";

const TITLE = "内閣総理大臣の指名";

/**
 * 内閣総理大臣の指名での、本人の投票先。賛否ではないので、採決の件数にも表にも入れない。
 * 何回分も開いたまま置くと、その下の最新の採決が最初の画面から押し出され、指名が最新と読まれる（2027-01 の初見テスト）。
 * 1 回だけなら、畳んでも最初の画面に入るものは変わらなかったので、そのまま出す。
 */
export function MemberNominations({ nominations, open }: { nominations: MemberNomination[]; open: boolean }) {
  if (nominations.length === 0) return null;
  if (nominations.length === 1) {
    return (
      <section className="member-day" aria-labelledby="nominations">
        <h2 id="nominations" className="member-date">
          {TITLE}
        </h2>
        <Ballots nominations={nominations} />
      </section>
    );
  }
  const [newest, oldest] = [nominations[0]!, nominations.at(-1)!].map((n) => formatYearMonth(n.date));
  return (
    <KeptDetails key={String(open)} name={`nominations ${open}`} className="member-session" open={open}>
      <summary className="member-session-head">
        <h2 id="nominations" className="member-session-name">
          {TITLE}
        </h2>
        <span className="member-session-year num">{oldest === newest ? newest : `${oldest}〜${newest}`}</span>
        <span className="member-session-count num">{nominations.length}回</span>
      </summary>
      <section className="member-day" aria-labelledby="nominations">
        <Ballots nominations={nominations} />
      </section>
    </KeptDetails>
  );
}

function Ballots({ nominations }: { nominations: MemberNomination[] }) {
  return (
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
            {n.invalidNote && <p className="member-row-meta">{n.invalidNote}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}
