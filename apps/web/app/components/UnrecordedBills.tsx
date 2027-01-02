import { useKeptState } from "../lib/kept";
import { searchTitles } from "../lib/title-search";
import { decidedInSangiin, UNRECORDED_BILLS_PATH, type UnrecordedBill } from "../lib/unrecorded-bills";
import { useSearchedList } from "../lib/use-searched-list";
import { MatchedLawNames } from "./MatchedLawNames";
import { MoreButton } from "./MoreButton";

const FOLD = 10;

export type UnrecordedHits = readonly UnrecordedBill[] | "failed";

/** 採決のページが無い議案のうち、検索に一致するもの。 */
export function useUnrecordedHits(query: string): UnrecordedHits {
  const bills = useSearchedList<UnrecordedBill[]>(UNRECORDED_BILLS_PATH, query);
  if (query.trim() === "" || bills === "loading") return [];
  return bills === "failed" ? bills : searchTitles(bills, query, (b) => b.title, (b) => b.laws).hits;
}

/** 採決一覧の検索の続き。採決のページが無い議案について、無い理由と公式の経過への道を出す。 */
export function UnrecordedBills({ query, hits }: { query: string; hits: UnrecordedHits }) {
  const [expandedFor, setExpandedFor] = useKeptState<string | undefined>("unrecorded expanded", undefined);
  if (hits === "failed") return <p className="rollcalls-unrecorded">議員ごとの票が無い議案の一覧は、取得に失敗しました。</p>;
  if (hits.length === 0) return null;
  const rows = expandedFor === query ? hits : hits.slice(0, FOLD);
  return (
    <section className="rollcalls-unrecorded" aria-labelledby="unrecorded">
      <h2 id="unrecorded" className="rollcall-group-name">
        議員ごとの票が無いもの
      </h2>
      <p>一致した議案のうち {hits.length.toLocaleString("ja-JP")} 件には、参議院本会議の議員ごとの票がありません。起立採決だった議案を先に、参議院本会議の採決に至っていない議案を後に、それぞれ新しい順に並べます。</p>
      <ul>
        {rows.map((b) => (
          <li key={b.sourceUrl}>
            <span className="rollcalls-unrecorded-title">{b.title}</span>
            <span className="num">{factsOf(b).join(" ・ ")}</span>
            <MatchedLawNames title={b.title} laws={b.laws} query={query} />
            <a href={b.sourceUrl} target="_blank" rel="noopener noreferrer">
              衆議院 議案情報（{b.groupStance ? "経過と、衆議院での会派ごとの賛否" : "経過"}）
            </a>
          </li>
        ))}
      </ul>
      <MoreButton key={query} opened={expandedFor === query} hidden={hits.length - rows.length} unit="件" className="rollcalls" onExpand={() => setExpandedFor(query)} />
    </section>
  );
}

function factsOf({ session, kind, number, shugiin, sangiin, status }: UnrecordedBill): string[] {
  return [
    `第${session}回国会 ${kind}${number === undefined ? "" : ` 第${number}号`}`,
    shugiin && `衆議院 ${shugiin}`,
    sangiin && `参議院 ${sangiin}${decidedInSangiin({ sangiin }) ? "（議員ごとの票の公表なし）" : ""}`,
    status && `審議状況 ${status}`,
  ].filter((s): s is string => Boolean(s));
}
