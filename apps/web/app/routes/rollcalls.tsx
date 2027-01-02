import { useEffect } from "react";
import { type LoaderFunctionArgs, Link, type MetaArgs, useLoaderData, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import type { LawAbbreviations } from "@seiji-kiroku/shared";
import type { DatasetMeta, RollCallSummary } from "../lib/data-contract";
import { defaultDataDir, readLawAbbreviations, readMeta, readNominations, readRollCallIndex, readSessionYears } from "../lib/data-files";
import { fetchedAtText } from "../lib/fetched-at";
import { formatDate } from "../lib/format";
import { handedWords, useKeptState } from "../lib/kept";
import { type WithLaws, withLaws } from "../lib/law-names";
import { type NominationSummary, nominationSummary } from "../lib/nominations";
import { HOUSE_NAME, houseOf, sessionsDesc, sortByDateDesc } from "../lib/rollcall";
import { seoMeta } from "../lib/seo";
import "./rollcall.css";
import { SiteFooter } from "../components/SiteFooter";
import { NominationLinks } from "../components/NominationLinks";
import { MoreButton } from "../components/MoreButton";
import { LawNameSource, MatchedLawNames } from "../components/MatchedLawNames";
import { TitleSearch } from "../components/TitleSearch";
import { LocalRollCallHits, useLocalHits } from "../components/LocalRollCallHits";
import { QuestionHitList, QuestionJump, useQuestionHits } from "../components/QuestionHits";
import { SpeechGuide } from "../components/SpeechGuide";
import { UnrecordedBills, useUnrecordedHits } from "../components/UnrecordedBills";
import { searchTitles } from "../lib/title-search";

// `/rollcalls` と `/rollcalls/:session` はどちらも prerender する（app/lib/prerender.ts）。
// ssr:false で loader を持てるのはそのため。

type SearchedRollCall = RollCallSummary & WithLaws;

export type RollCallsLoaderData = {
  rollcalls: SearchedRollCall[];
  meta: DatasetMeta | null;
  sessionYears?: Record<number, string>;
  /** 内閣総理大臣の指名の投票。採決の一覧と件数には入れない */
  nominations?: NominationSummary[];
  /** 法律の略称の出典。略称の一覧が無ければ省く */
  abbreviations?: LawAbbreviations["source"];
};

export async function loader({ params }: LoaderFunctionArgs): Promise<RollCallsLoaderData> {
  const dir = defaultDataDir();
  const [rollcalls, meta, laws, nominations] = await Promise.all([readRollCallIndex(dir), readMeta(dir), readLawAbbreviations(dir), readNominations(dir)]);
  const session = sessionOf(params);
  if (session !== undefined && !rollcalls.some((r) => r.session === session)) {
    throw new Response("Not Found", { status: 404 });
  }
  return { rollcalls: withLaws(rollcalls, laws), meta, sessionYears: await readSessionYears(dir, meta?.sessions), nominations: nominations.map(nominationSummary), abbreviations: laws?.source };
}

/** どの回次のページにも全回次の採決が入っている。回次を替えるたびに読み直すと、届くまで前の回次のまま待たせる。 */
export const shouldRevalidate = () => false;

const sessionOf = (params: { session?: string }) => (params.session === undefined ? undefined : Number(params.session));

function pageTitle(session: number | undefined): string {
  return session === undefined ? "本会議採決" : `第${session}回国会の採決`;
}

/** 見出しと説明に出す院。衆議院の記名投票が無い回次は、参議院だけ。 */
function plenaryName(rollcalls: readonly Pick<RollCallSummary, "house" | "session">[], session: number | undefined): string {
  const houses = new Set(rollcalls.filter((r) => session === undefined || r.session === session).map(houseOf));
  return houses.size === 2 ? "衆参の本会議" : `${HOUSE_NAME[houses.has("shugiin") ? "shugiin" : "sangiin"]}本会議`;
}

export function meta({ data, location, params }: MetaArgs<typeof loader>) {
  if (!data) return [{ title: "議員レコード" }];
  const session = sessionOf(params);
  const plenary = plenaryName(data.rollcalls, session);
  const sessionLabel = session === undefined ? "" : `第${session}回国会 `;
  return seoMeta({
    title: `${sessionLabel}${plenary}の採決と議員ごとの賛否`,
    description: `${sessionLabel}${plenary}の記名投票を日付順に並べます。各採決で議員ごとの賛否を見られます。`,
    pathname: location.pathname,
  });
}

export default function RollCallsRoute() {
  const { rollcalls, meta, sessionYears, nominations, abbreviations } = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  return (
    <RollCallsPage
      rollcalls={rollcalls}
      session={sessionOf(useParams())}
      meta={meta}
      sessionYears={sessionYears}
      nominations={nominations}
      abbreviations={abbreviations}
      onSessionChange={(s) => navigate(s === undefined ? "/rollcalls" : `/rollcalls/${s}`, { preventScrollReset: true })}
    />
  );
}

const titleOf = (r: SearchedRollCall) => r.title;
const lawsOf = (r: SearchedRollCall) => r.laws;

/**
 * 他の一覧（発言・議員一覧・議員ページ）と同じ件数。回次「すべて」は 380 件で、本番のスマホ幅で DOM 1,600・43 画面になる。
 * 回次で絞っている間は折りたたまない。最大の回次（第221回）でも 120 件で、絞った上にボタンを押させない（議員一覧と同じ）。
 */
export const ROLLCALLS_FOLD = 200;

/** 選んだ院はクエリ（?house=）に持ち、議会のページから院を選んだ状態で開ける。プリレンダーの DOM と食い違わないよう、マウント後に読む。 */
function useHouse(): ["" | "sangiin" | "shugiin", (house: string) => void] {
  const [params, setParams] = useSearchParams();
  const [house, setHouse] = useKeptState<"" | "sangiin" | "shugiin">("house", "");
  const queried = params.get("house");
  useEffect(() => setHouse(queried === "sangiin" || queried === "shugiin" ? queried : ""), [queried]);
  return [house, (next) => setParams(next ? { house: next } : {}, { replace: true, preventScrollReset: true })];
}

export function RollCallsPage({
  rollcalls,
  session,
  onSessionChange,
  meta,
  sessionYears = {},
  nominations = [],
  abbreviations,
}: RollCallsLoaderData & { session: number | undefined; onSessionChange: (session: number | undefined) => void }) {
  const sessions = sessionsDesc(rollcalls);
  const yearOf = (s: number) => sessionYears[s] && `（${sessionYears[s]}年）`;
  const inSession = session === undefined ? rollcalls : rollcalls.filter((r) => r.session === session);
  const [house, setHouse] = useHouse();
  const all = sortByDateDesc(house === "" ? inSession : inSession.filter((r) => houseOf(r) === house));
  const plenary = house === "" ? plenaryName(rollcalls, session) : `${HOUSE_NAME[house]}本会議`;
  const [expanded, setExpanded] = useKeptState("expanded", false);
  const [query, setQuery] = useKeptState("query", "");
  // 議員ページの検索から来たときの言葉
  const handed = handedWords(useLocation().state);
  const [received, setReceived] = useKeptState("received", false);
  // 開いたときだけ使う。戻ったときに、打ち直した言葉を上書きしない
  useEffect(() => {
    if (received || handed === undefined) return;
    setQuery(handed);
    setReceived(true);
  }, []);
  const { hits, split } = searchTitles(all, query, titleOf, lawsOf);
  const unrecorded = useUnrecordedHits(query);
  const questions = useQuestionHits(query);
  const local = useLocalHits(query);
  const elsewhere = session === undefined || query.trim() === "" ? 0 : searchTitles(rollcalls, query, titleOf, lawsOf).hits.length - hits.length;
  const folded = session === undefined && house === "" && query.trim() === "" && !expanded && all.length > ROLLCALLS_FOLD;
  const rows = folded ? hits.slice(0, ROLLCALLS_FOLD) : hits;
  const shownNominations = nominations.filter((n) => (session === undefined || n.session === session) && (house === "" || n.house === house));

  return (
    <>
      <main className="rollcall rollcalls">
        <header className="rollcall-cover">
          <div className="rollcall-cover-top">
            <Link to="/">← 議員レコード</Link>
          </div>
          <p className="rollcall-date">
            <span>{plenaryName(rollcalls, session)} ・ 記名投票</span>
          </p>
          <h1 className="rollcall-title">{pageTitle(session)}</h1>
          {/* 文の途中に別の要素を挟むと、書体が替わって折り返しが変わったときに、その要素が横へ動く */}
          <p className="rollcall-note">{`本会議の採決のうち、議員ごとの票があるものを載せています。起立採決には議員ごとの票がありません。衆議院はほとんどが起立採決で、記名投票のうち、そのときの議員名簿があり本人と確かめられる回次のものだけを載せます（いま ${rollcalls.filter((r) => houseOf(r) === "shugiin").length} 件）。衆議院の会議録は、採決の数日から数週間あとに公開されます。`}</p>
        </header>

        <div className="rollcalls-filter">
          <label>
            回次
            <select
              aria-label="回次"
              value={session === undefined ? "" : String(session)}
              onChange={(e) => onSessionChange(e.target.value === "" ? undefined : Number(e.target.value))}
            >
              <option value="">すべて</option>
              {sessions.map((s) => (
                <option key={s} value={String(s)}>
                  第{s}回{yearOf(s)}
                </option>
              ))}
            </select>
          </label>
          {rollcalls.some((r) => houseOf(r) === "shugiin") && (
            <label>
              院
              <select value={house} onChange={(e) => setHouse(e.target.value)}>
                <option value="">すべて</option>
                <option value="shugiin">衆議院</option>
                <option value="sangiin">参議院</option>
              </select>
            </label>
          )}
          <span className="rollcalls-count num">{all.length}件</span>
        </div>

        {all.length > 0 && (
          <TitleSearch
            label="案件名"
            placeholder="例：予算"
            scope={session === undefined ? `${plenary}の記名投票` : house === "" ? `第${session}回国会の採決` : `第${session}回国会の${plenary}の採決`}
            query={query}
            onQuery={setQuery}
            shown={hits.length}
            split={split}
            total={all.length}
            below={[
              { what: "議員ごとの票が無い議案", count: unrecorded === "failed" ? 0 : unrecorded.length },
              { what: "質問主意書", count: typeof questions === "string" ? 0 : questions.hits.length },
              { what: "地方議会の表決", count: typeof local === "string" ? 0 : local.hits.length },
            ]}
          >
            <QuestionJump found={questions} />
            <SpeechGuide query={query} />
          </TitleSearch>
        )}
        {elsewhere > 0 && (
          <p className="rollcalls-more">
            <button type="button" className="rollcalls-more-button" onClick={() => onSessionChange(undefined)}>
              ほかの回次にも {elsewhere} 件（すべての回次でさがす）
            </button>
          </p>
        )}

        {/* 回次と院で件数が変わるので、選ぶ欄より上に置くと、選んだとたんに欄が動く */}
        {query.trim() === "" && shownNominations.length > 0 && (
          <>
            <NominationSection nominations={shownNominations} />
            <h2 className="rollcalls-heading rollcalls-heading--list">採決の一覧</h2>
          </>
        )}
        {all.length === 0 ? (
          <p className="rollcall-empty">採決はありません。</p>
        ) : (
          <ul className="rollcalls-list">
            {rows.map((r) => (
              <li key={r.id} className="rollcalls-item">
                <Link to={`/rollcalls/${r.session}/${r.id}`}>{r.title}</Link>
                <p className="rollcalls-meta num">
                  <time dateTime={r.date}>{formatDate(r.date)}</time>
                  {" ・ "}第{r.session}回 {HOUSE_NAME[houseOf(r)]}{" ・ "}
                  {r.result}
                </p>
                <MatchedLawNames title={r.title} laws={r.laws} query={query} />
              </li>
            ))}
          </ul>
        )}
        <MoreButton
          opened={expanded}
          hidden={folded ? all.length - ROLLCALLS_FOLD : 0}
          unit="件"
          className="rollcalls"
          onExpand={() => setExpanded(true)}
        />
        {query.trim() !== "" && shownNominations.length > 0 && <NominationSection nominations={shownNominations} />}
        <UnrecordedBills query={query} hits={unrecorded} />
        <QuestionHitList found={questions} />
        <LocalRollCallHits found={local} />

        <nav className="rollcalls-sessions" aria-label="回次ごとの採決">
          {sessions.map((s) => (
            <Link key={s} to={`/rollcalls/${s}`}>
              第{s}回{yearOf(s)}
            </Link>
          ))}
        </nav>

        <footer className="rollcall-source">
          <p className="num">{fetchedAtText(meta)}</p>
          {abbreviations && <LawNameSource source={abbreviations} />}
          <p>評価・採点はしません。記録をそのまま並べています。</p>
        </footer>
      </main>
      <SiteFooter />
    </>
  );
}

function NominationSection({ nominations }: { nominations: NominationSummary[] }) {
  return (
    <section className="rollcall-bill" aria-labelledby="nominations">
      <h2 id="nominations" className="rollcalls-heading">
        内閣総理大臣の指名
      </h2>
      <p className="rollcall-bill-bundle">どの議員がだれに投票したかの記録です。賛成か反対かの採決ではないので、採決の一覧と件数には入れていません。そのときの議員名簿があり、本人と確かめられる回次のものだけを載せます。</p>
      <NominationLinks nominations={nominations} />
    </section>
  );
}
