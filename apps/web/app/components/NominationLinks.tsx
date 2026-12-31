import { Link } from "react-router";
import { formatDate } from "../lib/format";
import { nominationPath, type NominationSummary } from "../lib/nominations";
import { HOUSE_NAME } from "../lib/rollcall";

export function NominationLinks({ nominations }: { nominations: NominationSummary[] }) {
  return (
    <ul className="rollcall-bill-links">
      {nominations.map((n) => (
        <li key={n.id}>
          <Link to={nominationPath(n)}>
            {formatDate(n.date)} {HOUSE_NAME[n.house]} {n.title}
          </Link>
        </li>
      ))}
    </ul>
  );
}
