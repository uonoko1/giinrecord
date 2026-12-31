import { useState } from "react";
import { type LoaderFunctionArgs, Link, type MetaArgs, useLoaderData, useNavigate } from "react-router";
import type { LawAbbreviations } from "@seiji-kiroku/shared";
import type { DatasetMeta, RollCallSummary } from "../lib/data-contract";
import { defaultDataDir, readLawAbbreviations, readMeta, readRollCallIndex } from "../lib/data-files";
import { formatDate, formatDateTime } from "../lib/format";
import { type WithLaws, withLaws } from "../lib/law-names";
import { sessionsDesc, sortByDateDesc } from "../lib/rollcall";
import { seoMeta } from "../lib/seo";
import "./rollcall.css";
import { SiteFooter } from "../components/SiteFooter";
import { MoreButton } from "../components/MoreButton";
import { LawNameSource, MatchedLawNames } from "../components/MatchedLawNames";
import { TitleSearch } from "../components/TitleSearch";
import { UnrecordedBills, useUnrecordedHits } from "../components/UnrecordedBills";
import { searchTitles } from "../lib/title-search";

// `/rollcalls` と `/rollcalls/:session` はどちらも prerender する（app/lib/prerender.ts）。
// ssr:false で loader を持てるのはそのため。

type SearchedRollCall = RollCallSummary & WithLaws;

export type RollCallsLoaderData = {
  rollcalls: SearchedRollCall[];
  session: number | undefined;
  meta: DatasetMeta | null;
  /** 法律の略称の出典。略称の一覧が無ければ省く */
  abbreviations?: LawAbbreviations["source"];
};

export async function loader({ params }: LoaderFunctionArgs): Promise<RollCallsLoaderData> {
  const dir = defaultDataDir();
  const [rollcalls, meta, laws] = await Promise.all([readRollCallIndex(dir), readMeta(dir), readLawAbbreviations(dir)]);
  const session = params.session === undefined ? undefined : Number(params.session);
  if (session !== undefined && !rollcalls.some((r) => r.session === session)) {
    throw new Response("Not Found", { status: 404 });
  }
  return { rollcalls: withLaws(rollcalls, laws), session, meta, abbreviations: laws?.source };
}

function pageTitle(session: number | undefined): string {
  return session === undefined ? "本会議採決" : `第${session}回国会の採決`;
}

export function meta({ data, location }: MetaArgs<typeof loader>) {
  if (!data) return [{ title: "議員レコード" }];
  const sessionLabel = data.session === undefined ? "" : `第${data.session}回国会 `;
  return seoMeta({
    title: `${sessionLabel}参議院本会議の採決と議員ごとの賛否`,
    description: `${sessionLabel}参議院本会議の記名投票を日付順に並べます。各採決で全議員の賛否を会派ごとに見られます。`,
    pathname: location.pathname,
  });
}

export default function RollCallsRoute() {
  const { rollcalls, session, meta, abbreviations } = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  return (
    <RollCallsPage
      rollcalls={rollcalls}
      session={session}
      meta={meta}
      abbreviations={abbreviations}
      onSessionChange={(s) => navigate(s === undefined ? "/rollcalls" : `/rollcalls/${s}`)}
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

export function RollCallsPage({
  rollcalls,
  session,
  onSessionChange,
  meta,
  abbreviations,
}: RollCallsLoaderData & { onSessionChange: (session: number | undefined) => void }) {
  const sessions = sessionsDesc(rollcalls);
  const all = sortByDateDesc(session === undefined ? rollcalls : rollcalls.filter((r) => r.session === session));
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const { hits, split } = searchTitles(all, query, titleOf, lawsOf);
  const unrecorded = useUnrecordedHits(query);
  const elsewhere = session === undefined || query.trim() === "" ? 0 : searchTitles(rollcalls, query, titleOf, lawsOf).hits.length - hits.length;
  const folded = session === undefined && query.trim() === "" && !expanded && all.length > ROLLCALLS_FOLD;
  const rows = folded ? hits.slice(0, ROLLCALLS_FOLD) : hits;

  return (
    <>
      <main className="rollcall">
        <header className="rollcall-cover">
          <div className="rollcall-cover-top">
            <Link to="/">← 議員レコード</Link>
          </div>
          <p className="rollcall-date">
            <span>参議院本会議 ・ 記名投票</span>
          </p>
          <h1 className="rollcall-title">{pageTitle(session)}</h1>
          <p className="rollcall-note">参議院本会議の採決のうち、議員ごとの票があるものを載せています。起立採決には議員ごとの票がありません。衆議院の記名投票は、会議録に議員の名前が載りますが、まだ載せていません。</p>
          <p className="rollcall-note">
            内閣総理大臣の指名は、賛成か反対かの採決ではないので載せていません。どの議員がだれを指名したかは、
            <a href="https://www.sangiin.go.jp/jpn/gikai/touhyou_index.html" target="_blank" rel="noopener noreferrer">参議院の本会議投票結果</a>
            の PDF にあります。
          </p>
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
                  第{s}回
                </option>
              ))}
            </select>
          </label>
          <span className="rollcalls-count num">{all.length}件</span>
        </div>

        {all.length > 0 && (
          <TitleSearch
            label="案件名"
            placeholder="例：予算"
            scope={session === undefined ? "参議院本会議の記名投票" : `第${session}回国会の採決`}
            query={query}
            onQuery={setQuery}
            shown={hits.length}
            split={split}
            total={all.length}
            withoutVotes={unrecorded === "failed" ? 0 : unrecorded.length}
          />
        )}
        {elsewhere > 0 && (
          <p className="rollcalls-more">
            <button type="button" className="rollcalls-more-button" onClick={() => onSessionChange(undefined)}>
              ほかの回次にも {elsewhere} 件（すべての回次でさがす）
            </button>
          </p>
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
                  {" ・ "}第{r.session}回国会{" ・ "}
                  {r.result}
                </p>
                <MatchedLawNames title={r.title} laws={r.laws} query={query} />
              </li>
            ))}
          </ul>
        )}
        <MoreButton
          hidden={folded ? all.length - ROLLCALLS_FOLD : 0}
          unit="件"
          className="rollcalls"
          onExpand={() => setExpanded(true)}
        />
        <UnrecordedBills query={query} hits={unrecorded} />

        <nav className="rollcalls-sessions" aria-label="回次ごとの採決">
          {sessions.map((s) => (
            <Link key={s} to={`/rollcalls/${s}`}>
              第{s}回
            </Link>
          ))}
        </nav>

        <footer className="rollcall-source">
          <p className="num">{meta ? `取得 ${formatDateTime(meta.fetchedAt)}` : "データ未取得"}</p>
          {abbreviations && <LawNameSource source={abbreviations} />}
          <p>評価・採点はしません。記録をそのまま並べています。</p>
        </footer>
      </main>
      <SiteFooter />
    </>
  );
}
