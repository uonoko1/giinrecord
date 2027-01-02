import { useDeferredValue, useMemo } from "react";
import { Link } from "react-router";
import { formatDate } from "../lib/format";
import { useKeptState } from "../lib/kept";
import { LOCAL_TITLES_PATH, type LocalTitle, type LocalTitlesFile, localTitles } from "../lib/local-titles";
import { searchTitles, type TitleHits } from "../lib/title-search";
import { useSearchedList } from "../lib/use-searched-list";
import { MoreButton } from "./MoreButton";

const FOLD = 10;

type Found = TitleHits<LocalTitle> & { query: string; total: number; assemblies: number };
export type LocalHits = Found | "idle" | "loading" | "failed";

/** 地方議会の表決のうち、件名が検索に一致するもの。1 万件を見るので、入力の表示を先にする。 */
export function useLocalHits(typed: string): LocalHits {
  const query = useDeferredValue(typed);
  const file = useSearchedList<LocalTitlesFile>(LOCAL_TITLES_PATH, query);
  const titles = useMemo(() => (typeof file === "string" ? file : localTitles(file)), [file]);
  return useMemo(() => {
    if (query.trim() === "") return "idle";
    if (typeof titles === "string") return titles;
    return { ...searchTitles(titles, query, (r) => r.title), query, total: titles.length, assemblies: countByAssembly(titles).size };
  }, [titles, query]);
}

function countByAssembly(titles: readonly LocalTitle[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { assembly } of titles) counts.set(assembly, (counts.get(assembly) ?? 0) + 1);
  return counts;
}

const num = (n: number) => n.toLocaleString("ja-JP");

/** 採決一覧の検索の続き。国会の一覧には混ぜず、どの議会の表決かを行ごとに書く。 */
export function LocalRollCallHits({ found }: { found: LocalHits }) {
  const [chosen, setChosen] = useKeptState("local assembly", "");
  const [expandedFor, setExpandedFor] = useKeptState<string | undefined>("local expanded", undefined);
  if (found === "idle") return null;
  if (found === "loading") return <p className="rollcalls-unrecorded">地方議会の表決をさがしています。</p>;
  if (found === "failed") return <p className="rollcalls-unrecorded">地方議会の表決の一覧は、取得に失敗しました。</p>;
  const { hits, split, query, total } = found;
  if (hits.length === 0) return null;
  const counts = countByAssembly([...hits].sort((a, b) => a.assemblyId.localeCompare(b.assemblyId)));
  const assembly = counts.has(chosen) ? chosen : "";
  const all = assembly === "" ? hits : hits.filter((r) => r.assembly === assembly);
  const view = `${assembly} ${query}`;
  const rows = expandedFor === view ? all : all.slice(0, FOLD);
  return (
    <section className="rollcalls-unrecorded" aria-labelledby="local-hits">
      <h2 id="local-hits" className="rollcall-group-name">
        地方議会の表決
      </h2>
      <p>
        収録している {found.assemblies} 議会の表決 {num(total)} 件のうち、件名が{split ? `「${query}」を語に区切ると` : `「${query}」に`}一致した {num(hits.length)} 件を、新しい順に並べます。地方議会の議員の賛否で、国会議員の賛否ではありません。
      </p>
      <label className="rollcalls-local-assembly">
        議会
        <select value={assembly} onChange={(e) => setChosen(e.target.value)}>
          <option value="">すべて（{num(hits.length)}件）</option>
          {[...counts].map(([name, n]) => (
            <option key={name} value={name}>
              {name}（{num(n)}件）
            </option>
          ))}
        </select>
      </label>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <Link className="rollcalls-local-title" to={`/assemblies/${r.assemblyId}/rollcalls/${r.id}`}>
              {r.title}
            </Link>
            <span className="num">{[r.assembly, formatDate(r.date), r.kind, r.result, r.note].filter(Boolean).join(" ・ ")}</span>
          </li>
        ))}
      </ul>
      <MoreButton key={view} opened={expandedFor === view} hidden={all.length - rows.length} unit="件" className="rollcalls" onExpand={() => setExpandedFor(view)} />
    </section>
  );
}
