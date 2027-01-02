import { createContext, useContext, useMemo } from "react";
import { Link } from "react-router";
import type { TimelineEntry } from "../lib/data-contract";
import { formatYearMonth } from "../lib/format";
import { useHandOver, useKeptState } from "../lib/kept";
import { LAW_TITLES_PATH, type LawTitlesFile } from "../lib/law-titles";
import { type FoundRecords, hasTitle, isOnlyNumbered, recordedMonths, searchRecords, type TitledEntry } from "../lib/record-search";
import { matchedLawNames } from "../lib/title-search";
import { useSearchedList } from "../lib/use-searched-list";
import { LawNameSource, MatchedLawNames } from "./MatchedLawNames";
import { TitleSearch } from "./TitleSearch";

export type SearchedRecords = {
  titled: readonly TitledEntry[];
  query: string;
  setQuery: (query: string) => void;
  /** 打っていなければ null */
  found: FoundRecords | null;
  laws: LawTitlesFile | "loading" | "failed";
};

const NO_LAWS: LawTitlesFile = { titles: {} };

/** 地方の表決の検索は、ほかのページでも法律の略称を見ない。 */
export function useSearchedRecords(timeline: readonly TimelineEntry[], local: boolean): SearchedRecords {
  const [query, setQuery] = useKeptState("query", "");
  const titled = useMemo(() => timeline.filter(hasTitle), [timeline]);
  const fetched = useSearchedList<LawTitlesFile>(LAW_TITLES_PATH, local ? "" : query);
  const laws = local ? NO_LAWS : fetched;
  const found = useMemo(() => searchRecords(titled, query, typeof laws === "string" ? undefined : laws.titles), [titled, query, laws]);
  return { titled, query, setQuery, found, laws };
}

const Searched = createContext<SearchedRecords | null>(null);
export const SearchedProvider = Searched.Provider;

/** 件名に無い略称や旧名称で見つかった行に、その名称を出す。 */
export function FoundByLawName({ title }: { title: string }) {
  const searched = useContext(Searched);
  if (!searched?.found || typeof searched.laws === "string") return null;
  return <MatchedLawNames title={title} laws={searched.laws.titles[title]} query={searched.query} />;
}

/** 検索欄と、いまのタブ・賛否で何件中何件か。`shown` は画面に残る件数、`nominations` は件数に入れない指名の投票。 */
export function RecordSearch({ searched, scope, total, shown, nominations, hasSpeeches, onSearchAll }: { searched: SearchedRecords; scope: string; total: number; shown: number; nominations: number; hasSpeeches: boolean; onSearchAll: () => void }) {
  const { titled, query, setQuery, found, laws } = searched;
  const handOver = useHandOver(query);
  const elsewhere = found ? found.hits.size - shown : 0;
  const nothing = found?.hits.size === 0;
  const numbered = nothing ? titled.filter((e) => isOnlyNumbered(e.title)) : [];
  const pending = laws === "loading";
  const [from, to] = recordedMonths(titled).map(formatYearMonth);
  return (
    <div className="member-search">
      <TitleSearch
        label="件名"
        placeholder="件名でさがす（例：予算）"
        scope={scope}
        query={query}
        onQuery={setQuery}
        shown={shown}
        split={found?.split ?? false}
        total={total}
        below={[{ what: "内閣総理大臣の指名の投票", count: nominations }]}
        pending={pending}
      />
      {found && shown > 0 && <p className="note">言い方の違う件名（「原発」と「原子力」など）は入っていません。</p>}
      {elsewhere > 0 && (
        <button type="button" className="member-more-button" onClick={onSearchAll}>
          この議員のほかの記録に {elsewhere.toLocaleString("ja-JP")} 件あります
        </button>
      )}
      {nothing && nominations === 0 && !pending && (
        <p className="note">
          載せているのは {from} から {to} までの記録です。{hasSpeeches && "発言の中身はさがしていません。"}ここに載っていない採決や法案もあるので、賛否を示していないとは限りません。
          {numbered.length > 0 && `このうち ${numbered.length.toLocaleString("ja-JP")} 件は、件名が「${numbered[0]!.title}」のように番号だけで、何についてのものかは件名から分かりません。`}
          <br />
          <Link to="/rollcalls#title-search" state={handOver.state} onClick={handOver.onClick}>
            採決の一覧で「{query}」をさがす
          </Link>
        </p>
      )}
      {found && laws === "failed" && <p className="note">法律の略称の一覧は、取得に失敗しました。略称では見つからないことがあります。</p>}
    </div>
  );
}

/** 略称か別の名称で見つかった行があるときだけ、その出典を出す。 */
export function FoundLawNameSource({ searched: { found, laws, query } }: { searched: SearchedRecords }) {
  if (!found || typeof laws === "string" || !laws.source) return null;
  return [...found.hits].some((e) => hasTitle(e) && matchedLawNames(e.title, laws.titles[e.title], query).length > 0) ? <LawNameSource source={laws.source} /> : null;
}
