import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { type LoaderFunctionArgs, type MetaArgs, useLoaderData } from "react-router";
import { CompareAdd } from "../components/CompareAdd";
import { KeptDetails } from "../components/KeptDetails";
import { GROUP_HISTORY_ID, GroupHistory } from "../components/GroupHistory";
import { LocalStamp } from "../components/LocalStamp";
import { MemberNominations } from "../components/MemberNominations";
import { SiteFooter } from "../components/SiteFooter";
import { MoreButton } from "../components/MoreButton";
import { FoundByLawName, FoundLawNameSource, RecordSearch, SearchedProvider, useSearchedRecords } from "../components/RecordSearch";
import type { Assembly } from "@seiji-kiroku/shared";
import { assemblyPath, findAssembly, isLocalMember, joinVoteSubjects } from "../lib/assemblies";
import { isOnReport, legendText, voteMeaning } from "../lib/vote-subject";
import type { BillEntry, BillRole, CabinetRoleEntry, CommitteeRoleEntry, DatasetMeta, LocalVoteEntry, MemberDetail, MemberSpeeches, QuestionEntry, SpeechEntry, StanceEntry, TimelineEntry, VoteEntry } from "../lib/data-contract";
import { defaultDataDir, readAssemblies, readLocalAssemblyMeta, readLocalRollCallIndex, readMemberDetail, readMemberSpeechCount, readMeta, readNominations, readSessionYears, readUnstatedResults } from "../lib/data-files";
import { joinBillFacts } from "../lib/bill-number";
import { type LossyNameMatch, lossyNameMatchFor } from "../lib/lossy-name";
import { fetchedAtText } from "../lib/fetched-at";
import { groupHistory } from "../lib/group-history";
import { formatDate, formatDateTime, formatYearMonth } from "../lib/format";
import { useKeptState } from "../lib/kept";
import { memberAssemblyId, membersQueryString } from "../lib/member-search";
import { voteSourceName } from "../lib/rollcall";
import { type MemberNomination, nominationsOf } from "../lib/nominations";
import { seoMeta } from "../lib/seo";
import "../components/stamp.css";
import "./member.css";
import { memberSources, type PlainSource } from "../lib/member-sources";
import { voteFilters } from "../lib/vote-filter";
import { hasTitle, SEARCH_FROM, searchableTab } from "../lib/record-search";
import { matchesTitle } from "../lib/title-search";
import { type BillReferralView, billReferralView, type ReferralLine, referralMatches } from "../lib/bill-referral";

/* The loader runs only at build time (ssr:false + prerender). routes.ts registers this route only when
 * data/ exists, so the generated `./+types/member` cannot be relied on; argument types are written by hand. */

/**
 * assembly・localSources・lossyNameMatch は地方議員のときだけ埋まる（国会議員は null）。
 * 発言は件数（speechCount）だけを載せる。本文まで載せるとプリレンダーが HTML に全件焼き込むので、
 * 本文は発言タブを開いたときに取りに行く。
 */
export type MemberLoaderData = { detail: MemberDetail; meta: DatasetMeta | null; assembly: Assembly | null; speechCount: number; localSources: PlainSource[] | null; lossyNameMatch: LossyNameMatch | null; nominations?: MemberNomination[]; sessionYears?: Record<number, string> };

export async function loader({ params }: LoaderFunctionArgs): Promise<MemberLoaderData> {
  const dir = defaultDataDir();
  const id = params.id ?? "";
  const [detail, meta, speechCount] = await Promise.all([readMemberDetail(dir, id), readMeta(dir), readMemberSpeechCount(dir, id)]);
  if (!detail) throw new Response("Not Found", { status: 404 });
  if (!isLocalMember(detail)) {
    const timeline = joinBillFacts(detail.timeline, await readUnstatedResults(dir, detail.timeline));
    return { detail: { ...detail, timeline }, meta, assembly: null, speechCount, localSources: null, lossyNameMatch: null, nominations: nominationsOf(await readNominations(dir), id), sessionYears: await readSessionYears(dir, meta?.sessions) };
  }
  // 採決行の注記（賛否の対象）は rollcalls/index.json にあるので timeline に結合する。出典はその議会自身の meta.json から取る
  const [assemblies, rollCallIndex, localMeta] = await Promise.all([
    readAssemblies(dir),
    readLocalRollCallIndex(dir, detail.assemblyId ?? ""),
    readLocalAssemblyMeta(dir, detail.assemblyId ?? ""),
  ]);
  const assembly = findAssembly(assemblies ?? [], detail.assemblyId ?? "") ?? null;
  const localSources = localMeta?.sources ?? null;
  return { detail: { ...detail, timeline: joinVoteSubjects(detail.timeline, rollCallIndex) }, meta, assembly, speechCount, localSources, lossyNameMatch: lossyNameMatchFor(localMeta, id) };
}

export function speechesDataUrl(id: string): string {
  return `/data/members/${encodeURIComponent(id)}/speeches.json`;
}

/** 404 は「発言 0 件でファイルが無い」という契約どおりの状態なので、空として扱う。 */
async function fetchSpeeches(id: string): Promise<SpeechEntry[]> {
  const res = await fetch(speechesDataUrl(id));
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`${speechesDataUrl(id)}: HTTP ${res.status}`);
  return ((await res.json()) as MemberSpeeches).speeches ?? [];
}

/**
 * 「{氏名}（{院}・{選挙区}）の投票記録」: 検索語（氏名・院・選挙区）を含め、評価語は入れない。
 * 衆院は本人の投票が残る採決が少ないので「投票記録」と言わず「記録」。
 */
export function pageTitle(detail: MemberDetail, assembly: Assembly | null = null): string {
  const term = currentTerm(detail);
  // 議会の公表は「表決」なので、地方議員には「投票」と言わない
  if (isLocalMember(detail)) return `${detail.name}（${[assemblyLabel(detail, assembly), term?.district].filter(Boolean).join("・")}）の賛否（表決記録）`;
  const where = [HOUSE_LABEL[detail.house], term?.district].filter(Boolean).join("・");
  return `${detail.name}（${where}）の${detail.house === "shugiin" ? "記録" : "賛否（投票記録）"}`;
}

export function meta({ data, location }: MetaArgs<typeof loader>) {
  if (!data) return [{ title: "議員レコード" }];
  const { detail, assembly = null } = data;
  return seoMeta({
    title: pageTitle(detail, assembly),
    description: isLocalMember(detail)
      ? `${detail.name}（${affiliation(detail, assembly)}）の本会議の議案ごとの賛否（表決）を、議会の公表（凡例付きの原文）から出典付きで並べます。`
      : detail.house === "shugiin"
        ? `${detail.name}（${affiliation(detail)}）の${detail.timeline.some((e) => e.kind === "vote") ? "本会議の記名投票の賛否・" : ""}提出法案・賛同法案・質問主意書・本会議と委員会の発言と、所属会派の態度（推定）を公式記録から出典付きで並べます。`
        : `${detail.name}（${affiliation(detail)}）の本会議の採決ごとの賛否・提出法案・質問主意書・本会議と委員会の発言を公式記録から出典付きで並べます。`,
    pathname: location.pathname,
    type: "article",
    breadcrumb: { parent: { name: whereLabel(detail, assembly), pathname: assemblyPath(memberAssemblyId(detail)) }, name: detail.name },
  });
}

export default function MemberRoute() {
  const loaderData = useLoaderData<typeof loader>();
  return <MemberPage detail={loaderData.detail} meta={loaderData.meta} assembly={loaderData.assembly ?? null} speechCount={loaderData.speechCount ?? 0} localSources={loaderData.localSources ?? null} lossyNameMatch={loaderData.lossyNameMatch ?? null} nominations={loaderData.nominations} sessionYears={loaderData.sessionYears} loadSpeeches={fetchSpeeches} />;
}

type Tab = "all" | TimelineEntry["kind"];

/**
 * タブは「誰の行為か」で分ける。本人の記録（事実）か、所属会派の記録から推定したものか。
 * 行為の種類（意思表示・提案・発言）で分けると、推定である会派の態度が本人の採決と同じ列に並んでしまう。
 */
type TabCategory = "all" | "self" | "group";

/** 推定であることはタブのラベルからは読み取れないので、見出し自体に書く */
const CATEGORY_LABEL: Record<TabCategory, string> = {
  all: "",
  self: "本人の記録",
  group: "所属会派の記録（推定）",
};

/** 見出しだけでは分からない「何が推定か」を 1 文で添える */
const CATEGORY_NOTE: Record<TabCategory, string | null> = {
  all: null,
  self: null,
  group: "本人の投票ではありません",
};

export interface TabDef {
  id: Tab;
  label: string;
  category: TabCategory;
  /** timeline のどの kind を数えるか。"all" は全件 */
  kind: TimelineEntry["kind"] | null;
  /** 件数を分けて出すとき。表紙が分けて出す数と、そのまま突き合わせられるようにする */
  parts?: { label: string; count: keyof Counts }[];
}

/** 衆院で本人の賛否が残るのは記名投票だけなので、ほかの採決は「会派の態度」（推定）を別の区分に置く。 */
export const TABS: Record<MemberDetail["house"], TabDef[]> = {
  sangiin: [
    { id: "all", label: "すべて", category: "all", kind: null },
    { id: "vote", label: "採決", category: "self", kind: "vote" },
    { id: "bill", label: "提出法案", category: "self", kind: "bill" },
    { id: "question", label: "質問主意書", category: "self", kind: "question" },
    { id: "speech", label: "発言", category: "self", kind: "speech" },
    { id: "committeeRole", label: "委員会の役職", category: "self", kind: "committeeRole" },
    { id: "cabinetRole", label: "役職", category: "self", kind: "cabinetRole" },
  ],
  shugiin: [
    { id: "all", label: "すべて", category: "all", kind: null },
    { id: "vote", label: "採決", category: "self", kind: "vote" },
    { id: "bill", label: "提出・賛同法案", category: "self", kind: "bill", parts: [{ label: "提出", count: "submitted" }, { label: "賛同", count: "supported" }] },
    { id: "question", label: "質問主意書", category: "self", kind: "question" },
    { id: "speech", label: "発言", category: "self", kind: "speech" },
    { id: "committeeRole", label: "委員会の役職", category: "self", kind: "committeeRole" },
    { id: "cabinetRole", label: "役職", category: "self", kind: "cabinetRole" },
    { id: "stance", label: "会派の態度", category: "group", kind: "stance" },
  ],
};

/** 地方議会が公表しているのは表決だけ */
const LOCAL_TABS: TabDef[] = [
  { id: "all", label: "すべて", category: "all", kind: null },
  { id: "localVote", label: "表決", category: "self", kind: "localVote" },
];

export interface TabGroup {
  category: TabCategory;
  /** カテゴリが 1 つしか無いページ（参院・地方）では見出しを出さない */
  labelled: boolean;
  tabs: TabDef[];
}

/**
 * タブをカテゴリごとにまとめる（並びは TabDef のまま）。見出しを付けるのは名前のあるカテゴリが 2 つ以上ある
 * ページ（衆院）だけ。「すべて」は両方のカテゴリを含むので、どちらの見出しにも入れない。
 */
export function groupTabs(tabs: TabDef[]): TabGroup[] {
  const named = new Set(tabs.map((t) => t.category).filter((c) => c !== "all"));
  const labelled = named.size > 1;
  const groups: TabGroup[] = [];
  for (const t of tabs) {
    // 見出しを出さないページではタブ列を 1 本にまとめる（矢印キーも全タブを回る）
    const key = labelled ? t.category : "all";
    const last = groups[groups.length - 1];
    if (last && last.category === key) last.tabs.push(t);
    else groups.push({ category: key, labelled: labelled && key !== "all", tabs: [t] });
  }
  return groups;
}

const HOUSE_LABEL = { sangiin: "参議院", shugiin: "衆議院" } as const;

/** assemblies/index.json に議会が無ければ assemblyId をそのまま出す（推定しない） */
function assemblyLabel(detail: MemberDetail, assembly: Assembly | null): string {
  return assembly?.name ?? detail.assemblyId ?? "";
}

/**
 * 一度に作る DOM を頭打ちにするための折りたたみ件数（先頭 N 件＋「さらに表示」）。
 * 会派の態度だけ 20 件と控えめなのは、推定であって本人の記録ではないから。事実のタブは 200 件でそろえる。
 * 発言は回次ごとの details にも入るので、20 件で切ると最新の回次の頭だけを見せることになる。
 */
export const STANCE_FOLD = 20;
export const SPEECH_FOLD = 200;
export const LOCAL_VOTE_FOLD = 200;
export const ALL_FOLD = 200;

/** 直近この数の回次だけ展開し、それ以前は見出し（第N回国会・件数）だけにする。 */
export const EXPANDED_SESSIONS = 2;

export interface SessionGroup {
  /** 回次を持たない古い行は undefined（「回次不明」として最後にまとめる。推定しない） */
  session: number | undefined;
  entries: TimelineEntry[];
  expanded: boolean;
}

/** timeline（日付降順）を回次の降順にまとめる。回次内の並びはそのまま、回次の無い行は最後。 */
export function groupBySession(entries: TimelineEntry[]): SessionGroup[] {
  const map = new Map<number | undefined, TimelineEntry[]>();
  for (const e of entries) {
    const key = "session" in e && typeof e.session === "number" ? e.session : undefined;
    const list = map.get(key);
    if (list) list.push(e);
    else map.set(key, [e]);
  }
  const keys = [...map.keys()].sort((a, b) => (a === undefined ? 1 : b === undefined ? -1 : b - a));
  return keys.map((session, i) => ({ session, entries: map.get(session)!, expanded: i < EXPANDED_SESSIONS }));
}

/** 「さらに表示」の手前で切れた回次は、見えている行の数と記録の数が違うので両方書く。 */
function sessionCountText(total: number, shown: number): string {
  const all = `${total.toLocaleString("ja-JP")}件`;
  return shown < total ? `${all}（うち${shown.toLocaleString("ja-JP")}件を表示）` : all;
}

/** 発言はタブを開くまで取りに行かない（"idle"）。 */
type SpeechState = { status: "idle" | "loading" } | { status: "ready"; speeches: SpeechEntry[] } | { status: "error"; message: string };

/**
 * 発言だけは `detail.timeline` に無く、発言タブを開いたときに `loadSpeeches` で取りに行く（プリレンダーから外すため）。
 * 件数は `speechCount` で先に分かっている。`loadSpeeches` を引数にしているのはテストが fetch を差し替えるため。
 */
export function MemberPage({ detail, meta, assembly = null, speechCount = 0, localSources = null, lossyNameMatch = null, nominations = [], sessionYears = {}, loadSpeeches }: { detail: MemberDetail; meta: DatasetMeta | null; assembly?: Assembly | null; speechCount?: number; localSources?: PlainSource[] | null; lossyNameMatch?: LossyNameMatch | null; nominations?: MemberNomination[]; sessionYears?: Record<number, string>; loadSpeeches?: (id: string) => Promise<SpeechEntry[]> }) {
  const local = isLocalMember(detail);
  const tabs = local ? LOCAL_TABS : TABS[detail.house];
  const [tab, setTabState] = useKeptState<Tab>("tab", "all");
  const [foldExpanded, setFoldExpanded] = useKeptState("expanded", false);
  // 提出法案・採決・表決のタブで選んでいるチップ。null は絞り込みなし
  const [chip, setChip] = useKeptState<string | null>("chip", null);
  const billView = useMemo(() => billReferralView(detail.timeline.filter((e): e is BillEntry => e.kind === "bill")), [detail.timeline]);
  const [speechState, setSpeechState] = useState<SpeechState>({ status: "idle" });
  const setTab = (t: Tab) => {
    setTabState(t);
    setFoldExpanded(false);
    setChip(null);
  };
  // 発言タブを最初に開いたときだけ取りに行く。「取りに行ったか」を state に持つと、idle → loading の遷移で
  // effect が再実行され、自分の cleanup で結果が捨てられて loading のまま止まる。だから ref で持つ。
  const requested = useRef(false);
  useEffect(() => {
    if (tab !== "speech" || requested.current || !loadSpeeches || speechCount === 0) return;
    requested.current = true;
    let cancelled = false;
    setSpeechState({ status: "loading" });
    loadSpeeches(detail.id).then(
      (loaded) => { if (!cancelled) setSpeechState({ status: "ready", speeches: loaded }); },
      (err: unknown) => { if (!cancelled) setSpeechState({ status: "error", message: err instanceof Error ? err.message : String(err) }); },
    );
    return () => { cancelled = true; };
  }, [tab, loadSpeeches, speechCount, detail.id]);
  const speeches = speechState.status === "ready" ? speechState.speeches : [];
  const filters = useMemo(() => voteFilters(tab, detail), [tab, detail]);
  const voteFilter = filters.find((f) => f.label === chip);
  const searched = useSearchedRecords(detail.timeline, local);
  const found = searchableTab(tab) ? searched.found : null;
  const inTab =
    tab === "speech" ? speeches
    : tab === "all" ? detail.timeline
    : tab === "bill" && chip !== null ? detail.timeline.filter((e) => e.kind === "bill" && referralMatches(billView, e, chip))
    : voteFilter ? detail.timeline.filter(voteFilter.matches)
    : detail.timeline.filter((e) => e.kind === tab);
  const all = found ? inTab.filter((e) => found.hits.has(e)) : inTab;
  const shownNominations = tab === "all" || (tab === "vote" && !voteFilter) ? nominations.filter((n) => !found || matchesTitle(n.title, searched.query)) : [];
  const view = `${tab} ${chip} ${found ? searched.query : ""}`;
  const foldAt =
    tab === "stance" ? STANCE_FOLD
    : tab === "speech" ? SPEECH_FOLD
    : tab === "localVote" ? LOCAL_VOTE_FOLD
    : tab === "all" ? ALL_FOLD
    : null;
  const folded = foldAt !== null && !foldExpanded && all.length > foldAt;
  const entries = folded ? all.slice(0, foldAt) : all;
  const sessionTotals = new Map(groupBySession(all).map((g) => [g.session, g.entries.length]));
  const counts = { ...countKinds(detail.timeline), speech: speechCount };

  return (
    <>
      <main className="member">
        <Cover detail={detail} counts={counts} assembly={assembly} sessionYears={sessionYears} />
        {detail.house === "shugiin" && detail.current === false && <FormerShugiinNotice detail={detail} />}
        {local && detail.current === false && <FormerLocalNotice detail={detail} assembly={assembly} />}
        {local ? <LocalNotice detail={detail} assembly={assembly} /> : detail.house === "shugiin" && <ShugiinNotice />}
        {lossyNameMatch && <LossyNameNotice match={lossyNameMatch} total={counts.localVote} sources={localSources} />}
        <TabBar tabs={tabs} current={tab} counts={counts} onSelect={setTab} />
        <section id="member-records" role="tabpanel" aria-labelledby={`tab-${tab}`}>
          {searched.titled.length > SEARCH_FROM && searchableTab(tab) && (
            <RecordSearch
              searched={{ ...searched, setQuery: (q) => { searched.setQuery(q); setFoldExpanded(false); } }}
              scope={searchScope(tab, chip, tabs)}
              total={inTab.filter(hasTitle).length}
              shown={all.length}
              nominations={shownNominations.length}
              hasSpeeches={speechCount > 0}
              onSearchAll={() => setTab("all")}
            />
          )}
          <FilterChips
            label={tab === "bill" ? "付託委員会" : "賛否"}
            chips={tab === "bill" ? billView.chips : filters.map((f) => f.label)}
            selected={chip}
            onSelect={(c) => {
              setChip(c);
              setFoldExpanded(false);
            }}
          />
          {voteFilter && (
            <p className="member-tab-note" role="status">
              <span className="num">{counts[tab].toLocaleString("ja-JP")}</span>件のうち<span className="num">{inTab.length.toLocaleString("ja-JP")}</span>件が「{voteFilter.label}」です。{voteFilter.note}
            </p>
          )}
          {tab === "all" && !found && detail.house === "shugiin" && <LatestVotes timeline={detail.timeline} nominatedOn={nominations[0]?.date} billView={billView} />}
          <MemberNominations nominations={shownNominations} open={found !== null} />
          {tab === "vote" && detail.house === "shugiin" && (
            <p className="member-tab-note">
              会議録に「可とする議員」「否とする議員」として氏名が載った記名投票です。氏名が載っていない採決は、理由（議長・欠席・棄権など）が書かれていないので、出していません。
            </p>
          )}
          {tab === "bill" && counts.supported > 0 && <p className="member-tab-note">「賛同」は、衆議院の議案情報に「議案提出の賛成者」として名前が載った法案です。本会議での賛否ではありません。</p>}
          {tab === "stance" && <p className="member-tab-note">所属会派が議案情報の賛成会派・反対会派に載っていた記録です。会派の態度であり、本人の投票ではありません。</p>}
          {tab === "speech" && speechCount > 0 && <p className="member-tab-note">本会議と委員会の発言です。会議名は会議録の原文をそのまま出します。</p>}
          {tab === "cabinetRole" && (
            <>
              {all.some((e) => e.kind === "cabinetRole" && !e.past) && (
                <p className="member-tab-note">
                  「就任」は、首相官邸の閣僚等名簿に載っている現在の役職です。日付は内閣の発足日です。
                </p>
              )}
              <p className="member-tab-note">
                「在任」は、首相官邸の名簿に載っている過去の役職です。名簿に載った日の記録で、就任日・退任日は名簿に書かれている人だけ出します。
                国会の公式プロフィールで本人と確かめられた役職だけなので、ここに無い役職もあります。副大臣と大臣政務官は、第96代（平成24年12月発足）より前の名簿に載っていません。
              </p>
            </>
          )}
          {tab === "committeeRole" && (
            <p className="member-tab-note">
              会議録の出席委員欄に載った役職です。在任期間ではありません（会議録に就任日・退任日は書かれておらず、欠席した日は載りません）。
            </p>
          )}
          {/* 発言は timeline に無いので「すべて」には出ない。それを 1 文書く（0 件の議員には出さない） */}
          {tab === "all" && speechCount > 0 && (
            <p className="member-tab-note">
              発言は「発言」タブにあります（<span className="num">{speechCount.toLocaleString("ja-JP")}</span> 件）。
            </p>
          )}
          <SearchedProvider value={searched}>
            {tab === "speech" && speechState.status === "loading" ? (
              <p className="member-empty">発言を読み込んでいます…</p>
            ) : tab === "speech" && speechState.status === "error" ? (
              <p className="member-empty">発言を読み込めませんでした。時間をおいて開き直してください。</p>
            ) : entries.length === 0 ? (
              !found && <p className="member-empty">記録はありません。</p>
            ) : tab === "localVote" ? (
              <LocalVoteTable votes={entries.filter((e): e is LocalVoteEntry => e.kind === "localVote")} />
            ) : local ? (
              <Timeline entries={entries} billView={billView} />
            ) : (
              groupBySession(entries).map((g) => (
                <KeptDetails key={`${view} ${g.session}`} name={`${view} ${g.session}`} className="member-session" open={g.expanded || found !== null}>
                  <summary className="member-session-head">
                    <span className="member-session-name">{g.session === undefined ? "回次不明" : `第${g.session}回国会`}</span>
                    {g.session !== undefined && sessionYears[g.session] && <span className="member-session-year num">{sessionYears[g.session]}年召集</span>}
                    <span className="member-session-count num">{sessionCountText(sessionTotals.get(g.session) ?? 0, g.entries.length)}</span>
                  </summary>
                  {tab === "vote" ? (
                    <VoteTable votes={g.entries.filter((e): e is VoteEntry => e.kind === "vote")} />
                  ) : tab === "bill" ? (
                    <BillTable bills={g.entries.filter((e): e is BillEntry => e.kind === "bill")} view={billView} />
                  ) : tab === "question" ? (
                    <QuestionTable questions={g.entries.filter((e): e is QuestionEntry => e.kind === "question")} />
                  ) : (
                    <Timeline entries={g.entries} billView={billView} />
                  )}
                </KeptDetails>
              ))
            )}
          </SearchedProvider>
          <MoreButton
            key={view}
            opened={foldExpanded}
            hidden={folded ? all.length - (foldAt ?? 0) : 0}
            unit="件"
            className="member"
            onExpand={() => setFoldExpanded(true)}
          />
        </section>
        {!local && <GroupHistory house={detail.house} steps={groupHistory(detail)} />}
        <SourceLine meta={meta} detail={detail} speechCount={speechCount} nominations={nominations} localSources={localSources}>
          <FoundLawNameSource searched={searched} />
        </SourceLine>
      </main>
      <SiteFooter />
    </>
  );
}

/** 検索の件数の母数が何か。「すべて」のタブの件数には、件名の無い役職なども入っている。 */
function searchScope(tab: Tab, chip: string | null, tabs: TabDef[]): string {
  const narrowed = chip === null ? "" : `（${chip}）`;
  if (tab === "all") return tabs === LOCAL_TABS ? "この議員の表決" : "この議員の、件名のある記録";
  if (tab === "stance") return "この議員の所属会派の態度（推定）";
  const label = tabs.find((t) => t.id === tab)?.label ?? "";
  return `この議員の${label}${narrowed}`;
}

/* ---------- タブ ---------- */

/**
 * 件数 0 のタブも隠さず、disabled にもしない。「無い」ことも公表された事実なので、淡色にするだけで選べる。
 * キーボードは WAI-ARIA の tablist どおり（左右矢印・Home/End、tabindex は選択中のタブだけ 0）。
 */
function TabBar({ tabs, current, counts, onSelect }: { tabs: TabDef[]; current: Tab; counts: Counts; onSelect: (t: Tab) => void }) {
  const groups = groupTabs(tabs);
  return (
    <div className="member-tabbar">
      {groups.map((g) => (
        <TabGroupBar key={g.category} group={g} current={current} counts={counts} onSelect={onSelect} />
      ))}
    </div>
  );
}

const countText = (n: number) => `${n.toLocaleString("ja-JP")}件`;

function TabGroupBar({ group, current, counts, onSelect }: { group: TabGroup; current: Tab; counts: Counts; onSelect: (t: Tab) => void }) {
  const headingId = `tabcat-${group.category}`;
  const note = CATEGORY_NOTE[group.category];

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = group.tabs.length - 1;
    const next = e.key === "ArrowRight" ? index + 1 : e.key === "ArrowLeft" ? index - 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (next === null) return;
    e.preventDefault();
    const target = group.tabs[next < 0 ? last : next > last ? 0 : next]!;
    onSelect(target.id);
    (e.currentTarget.parentElement?.querySelector(`#tab-${target.id}`) as HTMLElement | null)?.focus();
  }

  return (
    <div className="member-tabgroup" data-category={group.category}>
      {group.labelled && (
        <p className="member-tabcat" id={headingId}>
          {CATEGORY_LABEL[group.category]}
          {note && <span className="member-tabcat-note">{note}</span>}
        </p>
      )}
      <div className="member-tabs" role="tablist" {...(group.labelled ? { "aria-labelledby": headingId } : { "aria-label": group.category === "all" ? "記録の絞り込み" : "記録の種類" })}>
        {group.tabs.map((t, i) => {
          // 表紙の件数帯と同じ countKinds の結果を使うので、数がずれない
          const n = t.kind === null ? counts.all : counts[t.kind];
          const selected = current === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={selected}
              aria-controls="member-records"
              tabIndex={selected ? 0 : -1}
              className="member-tab"
              data-empty={n === 0 ? "true" : undefined}
              onClick={() => onSelect(t.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              <span className="member-tab-label">{t.label}</span>
              <span className="member-tab-count num">{t.parts ? t.parts.map((p) => `${p.label}${countText(counts[p.count])}`).join("・") : countText(n)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- cover ---------- */

/** `terms` は新しい順（docs/DATA_CONTRACT.md）。参院の `to` は任期満了の予定日で、在職中でも入っている。 */
function currentTerm(detail: MemberDetail) {
  return detail.terms[0];
}

function whereLabel(detail: MemberDetail, assembly: Assembly | null): string {
  return isLocalMember(detail) ? assemblyLabel(detail, assembly) : HOUSE_LABEL[detail.house];
}

/** その議会で、会派か選挙区の欄が同じ議員の一覧（「無所属」など会派でない欄もある）。元職の欄の値は現職だけの一覧に無いことがあるので、元職も含める。 */
function filterPath(detail: MemberDetail, field: { group?: string; district?: string }): string {
  return `/members?${membersQueryString({ assemblyId: memberAssemblyId(detail), group: "", district: "", ...field, includeFormer: detail.current === false })}`;
}

function affiliation(detail: MemberDetail, assembly: Assembly | null = null): string {
  const term = currentTerm(detail);
  return [whereLabel(detail, assembly), term?.district, term?.group, detail.current === false && "元職"].filter(Boolean).join(" ・ ");
}

/** 地方議員: どの議会の記録で、表決が何の原文かを冒頭で 1 文だけ示す（評価はしない）。 */
function LocalNotice({ detail, assembly }: { detail: MemberDetail; assembly: Assembly | null }) {
  const name = assemblyLabel(detail, assembly);
  return (
    <p className="member-notice">
      {name}の記録です。表決だけを、議会の原文と凡例（○＝賛成 など）のまま載せています。議案の提出や発言は載せていません。
      {assembly && (
        <>
          {" "}
          <ExternalLink href={assembly.sourceUrl}>{name}（公式）</ExternalLink>
        </>
      )}
      {detail.assemblyId && (
        <>
          {" ・ "}
          <a href={assemblyPath(detail.assemblyId)}>議会ページ</a>
        </>
      )}
    </p>
  );
}

/**
 * この議員の票が「字が落ちたままの氏名」で名簿に突き合わされたという事実。寄せ方が正しいかは
 * 誰にも確かめられないので、見えるようにだけする。正誤の推測は書かず、両方の氏名の原文・件数と母数・
 * 一次資料へのリンクだけを出す。票は動かさない。
 */
function LossyNameNotice({ match, total, sources }: { match: LossyNameMatch; total: number; sources: PlainSource[] | null }) {
  return (
    <p className="member-notice" data-testid="member-lossy-name">
      表決結果に印字されていた氏名は「{match.nameText}」で、議員名簿の「{match.rosterName}」より字が少ない状態でした。
      この氏名のまま名簿と突き合わせた表決が <span className="num">{match.rollCalls.toLocaleString("ja-JP")}</span> 件あります（このページの表決{" "}
      <span className="num">{total.toLocaleString("ja-JP")}</span> 件のうち）。
      {(sources ?? []).length > 0 && (
        <>
          {" "}
          原文は
          {(sources ?? []).map((s, i) => (
            <span key={s.url}>
              {i > 0 && " ・ "}
              <ExternalLink href={s.url}>{s.name}</ExternalLink>
            </span>
          ))}
          で確かめられます。
        </>
      )}
    </p>
  );
}

/**
 * 衆院の名簿から外れた人（#1045）。名簿に外れた理由と日は書かれていないので、書くのは最後に載っていた名簿の日付までにする。
 * 理由と日を出すのは、別の一次資料で確かめられた人だけ。
 */
function FormerShugiinNotice({ detail }: { detail: MemberDetail }) {
  const { lastListedAsOf, departure } = detail;
  return (
    <p className="member-notice" data-testid="member-former">
      いまの衆議院の議員一覧には載っていません。
      {lastListedAsOf && (
        <>
          このサイトが確かめたなかで最後に載っていたのは、<span className="num">{formatDate(lastListedAsOf)}</span> 現在の一覧です。
        </>
      )}
      {departure ? (
        <>
          <span className="num">{formatDate(departure.date)}</span> {departure.reasonText}（
          <ExternalLink href={departure.sourceUrl}>{departure.sourceName}</ExternalLink>）。
        </>
      ) : (
        "一覧から外れた理由と日は、一覧に書かれていないので出していません。"
      )}
      議員だった間の記録を、そのまま残しています。
    </p>
  );
}

/** 地方議会の名簿から外れた人。辞職・死去・落選のどれかは確かめていないので、書くのは名簿を取得した日と、載っていたかだけにする。 */
function FormerLocalNotice({ detail, assembly }: { detail: MemberDetail; assembly: Assembly | null }) {
  return (
    <p className="member-notice" data-testid="member-former">
      いまの{assemblyLabel(detail, assembly)}の議員名簿には載っていません。
      {detail.lastListedOn && detail.unlistedOn && (
        <>
          このサイトが取得した名簿には、<span className="num">{formatDate(detail.lastListedOn)}</span> までは載っていて、
          <span className="num">{formatDate(detail.unlistedOn)}</span> には載っていませんでした。
        </>
      )}
      名簿から外れた理由と日は確かめていないので、出していません。会派と選挙区は、最後に載っていた名簿のものです。議員だった間の記録を、そのまま残しています。
      {detail.assemblyId && <a href={assemblyPath(detail.assemblyId)}>いまの議員は議会ページで見られます</a>}
    </p>
  );
}

/** 衆院で議員ごとの賛否が残るのは記名投票だけであることを、冒頭で示す（評価はしない）。 */
function ShugiinNotice() {
  return (
    <p className="member-notice">
      衆議院で議員ごとの賛否が残るのは記名投票だけです。
      <a href="/about#facts-heading">記録の範囲について</a>
    </p>
  );
}

/** 表紙の件数帯とタブの件数はこれ 1 つから作る（数がずれない）。all は timeline の全件、submitted/supported は bill の内訳で、〜Resolutions はそのうちの決議案 */
type Counts = Record<TimelineEntry["kind"], number> & { all: number; submitted: number; supported: number; submittedResolutions: number; supportedResolutions: number };

/**
 * 表紙の件数がいつからのものか（「役職」のタブには、これより前の記録もある）。書かないと「提出法案 2」が、議員になってからの合計に読まれる（2027-01 の初見テスト）。
 * 本人と結び付くのは、手元の名簿に本人が載っている回次の記録だけなので、名簿のいちばん古い回次を書く。
 */
function SinceNote({ terms, sessionYears }: { terms: MemberDetail["terms"]; sessionYears: Record<number, string> }) {
  const since = Math.min(...terms.map((t) => t.sessionFrom));
  if (!Number.isFinite(since)) return null;
  const year = sessionYears[since];
  return <p className="member-since num">{`上の件数は、第${since}回国会${year ? `（${year}年召集）` : ""}以降の分だけです`}</p>;
}

function Cover({ detail, counts, assembly, sessionYears }: { detail: MemberDetail; counts: Counts; assembly: Assembly | null; sessionYears: Record<number, string> }) {
  const term = currentTerm(detail);
  const where = whereLabel(detail, assembly);
  return (
    <header className="member-cover">
      <div className="member-cover-top">
        <a href="/">← 議員レコード</a>
        <a href={assemblyPath(memberAssemblyId(detail))}>{where}</a>
      </div>
      <p className="member-kana">{detail.kana}</p>
      <h1 className="member-name">{detail.name}</h1>
      <p className="member-affil">
        {where}
        {term?.district && (
          <>
            {" ・ "}
            <a href={filterPath(detail, { district: term.district })}>{term.district}</a>
          </>
        )}
        {term?.group && (
          <>
            {" ・ "}
            <a href={filterPath(detail, { group: term.group })}>{term.group}</a>
          </>
        )}
        {detail.current === false && " ・ 元職"}
      </p>
      {term?.to && <p className="member-term num">任期満了 {formatYearMonth(term.to)}</p>}
      {isLocalMember(detail) ? (
        <dl className="member-counts">
          <Count n={counts.localVote} label="表決" />
        </dl>
      ) : detail.house === "shugiin" ? (
        /* 提出者と賛成者を分けて数える（どちらも事実） */
        <dl className="member-counts">
          {counts.vote > 0 && <Count n={counts.vote} label="記名採決" />}
          <Count n={counts.submitted} label="提出法案" resolutions={counts.submittedResolutions} />
          <Count n={counts.supported} label="賛同法案" resolutions={counts.supportedResolutions} />
          <Count n={counts.question} label="質問主意書" />
          <Count n={counts.speech} label="発言" />
        </dl>
      ) : (
        <dl className="member-counts">
          <Count n={counts.vote} label="記名採決" />
          <Count n={counts.bill} label="提出法案" />
          <Count n={counts.question} label="質問主意書" />
          <Count n={counts.speech} label="発言" />
        </dl>
      )}
      {!isLocalMember(detail) && <SinceNote terms={detail.terms} sessionYears={sessionYears} />}
      {/* 衆院と地方議会の元職の sourceUrl は、もう本人が載っていない「いま」の一覧を指す（#1045） */}
      {!((detail.house === "shugiin" || isLocalMember(detail)) && detail.current === false) && (
        <p className="member-profile">
          <OfficialLink detail={detail} />
          {!isLocalMember(detail) && groupHistory(detail).length > 0 && (
            <>
              {" ・ "}
              <a href={`#${GROUP_HISTORY_ID}`}>前の会派</a>
            </>
          )}
        </p>
      )}
      {!isLocalMember(detail) && <CompareAdd memberId={detail.id} />}
    </header>
  );
}

/** 衆院と参院の元職、個人のページの無い議会（高知・佐賀）は、本人の載っている一覧へ。一覧を「プロフィール」とは呼ばない。 */
function OfficialLink({ detail }: { detail: MemberDetail }) {
  const { profileUrl, sourceUrl, current } = detail;
  if (profileUrl && profileUrl !== sourceUrl && current !== false) return <ExternalLink href={profileUrl}>議員プロフィール（公式）</ExternalLink>;
  return <ExternalLink href={sourceUrl}>議員一覧（公式）</ExternalLink>;
}

/** 議案情報は、解任決議案なども法律案と同じ一覧に載せる。数から除かずに内訳を書く。書かないと、決議案だけの議員も法律案を出したと読まれる（2027-01 の初見テスト）。 */
function Count({ n, label, resolutions = 0 }: { n: number; label: string; resolutions?: number }) {
  return (
    <div className="member-count">
      <dt>{label}</dt>
      <dd className="num">{n.toLocaleString("ja-JP")}</dd>
      {resolutions > 0 && <dd className="member-count-part num">うち決議案 {resolutions.toLocaleString("ja-JP")}</dd>}
    </div>
  );
}

function countKinds(timeline: TimelineEntry[]): Counts {
  // speech は timeline に無い（MemberPage が speechCount で上書きする）。all は発言を含まない
  const c: Counts = { vote: 0, bill: 0, stance: 0, question: 0, attendance: 0, committeeRole: 0, cabinetRole: 0, speech: 0, localVote: 0, all: timeline.length, submitted: 0, supported: 0, submittedResolutions: 0, supportedResolutions: 0 };
  for (const e of timeline) {
    c[e.kind] += 1;
    if (e.kind !== "bill") continue;
    const role = e.role === "提出者" ? "submitted" : "supported";
    c[role] += 1;
    // billId の 2 つ目の語は、議案情報の種別の原文（docs/DATA_CONTRACT.md）
    if (e.billId.split("-")[1] === "決議") c[`${role}Resolutions`] += 1;
  }
  return c;
}

/* ---------- timeline ---------- */

function Timeline({ entries, billView }: { entries: TimelineEntry[]; billView: BillReferralView }) {
  const groups = groupByDate(entries);
  return (
    <div className="member-timeline">
      {groups.map(([date, rows]) => (
        <section key={date} className="member-day">
          <DateHeading date={date} />
          <ul className="member-rows">
            {rows.map((e) => (
              <Row key={entryKey(e)} entry={e} billView={billView} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/**
 * 衆議院の本人の採決は数が少なく、「すべて」では会派の態度（推定）の 100 行ほど下にある。
 * 見えないままだと、先頭の首相指名が最後の投票と読まれるので、指名より新しいときは、その日の採決を指名の上にも出す。
 */
function LatestVotes({ timeline, nominatedOn = "", billView }: { timeline: TimelineEntry[]; nominatedOn?: string; billView: BillReferralView }) {
  const date = timeline.find((e) => e.kind === "vote")?.date;
  if (!date || date <= nominatedOn) return null;
  const votes = timeline.filter((e) => e.kind === "vote" && e.date === date);
  return (
    <section className="member-day" aria-labelledby="latest-votes">
      <h2 id="latest-votes" className="member-date">
        本人の最新の採決
        <time className="num" dateTime={date}>
          {formatDate(date)}
        </time>
        <span className="member-session-count num">{votes.length}件</span>
      </h2>
      <ul className="member-rows">
        {votes.map((v) => (
          <Row key={entryKey(v)} entry={v} billView={billView} />
        ))}
      </ul>
    </section>
  );
}

function groupByDate(entries: TimelineEntry[]): [string, TimelineEntry[]][] {
  const map = new Map<string, TimelineEntry[]>();
  for (const e of entries) {
    const list = map.get(e.date);
    if (list) list.push(e);
    else map.set(e.date, [e]);
  }
  return [...map.entries()];
}

function entryKey(e: TimelineEntry): string {
  switch (e.kind) {
    case "vote":
      return `vote:${e.rollCallId}`;
    case "bill":
      return `bill:${e.billId}:${e.role}`;
    case "stance":
      return `stance:${e.billId}`;
    case "question":
      return `question:${e.questionId}`;
    case "attendance":
      return `attendance:${e.meetingId}`;
    case "committeeRole":
      // 同じ会議録（同じ日の同じ会議）で委員会・役職が違う行が並びうるので、両方を鍵に入れる
      return `committeeRole:${e.meetingId}:${e.committee}:${e.role}`;
    case "cabinetRole":
      // 1 人が同じ内閣で複数の役職を持つ（兼務）。**役職名まで鍵に入れる**（#1152）
      return `cabinetRole:${e.cabinet}:${e.past?.cabinetName ?? ""}:${e.section}:${e.role}:${e.date}`;
    case "speech":
      return `speech:${e.speechId}`;
    case "localVote":
      return `localVote:${e.rollCallId}`;
  }
}

function DateHeading({ date }: { date: string }) {
  return (
    <h2 className="member-date">
      <time className="num" dateTime={date}>
        {formatDate(date)}
      </time>
    </h2>
  );
}

/** 案件名。その採決の全議員の票のページへ送る。地方の id は議会の id（`pref-31` など 2 語）で始まる（docs/DATA_CONTRACT.md）。 */
function RollCallLink({ entry }: { entry: VoteEntry | LocalVoteEntry }) {
  const list = entry.kind === "vote" ? `/rollcalls/${entry.session}` : `${assemblyPath(entry.rollCallId.split("-", 2).join("-"))}/rollcalls`;
  return (
    <a className="member-rollcall" href={`${list}/${entry.rollCallId}`}>
      {entry.title}
    </a>
  );
}

/** 判・件名・事実の列・出典リンクの 1 行。kind ごとの違いは中身だけ。 */
function RecordRow({ stamp, lead, title, lawsOf, parts, estimated, position, children }: { stamp: React.ReactNode; /** 件名より先に読ませる、判の意味 */ lead?: string; title: React.ReactNode; /** 法律名を探す件名 */ lawsOf?: string; parts: (string | null | undefined)[]; estimated?: boolean; position?: string; children: React.ReactNode }) {
  return (
    <li className="member-row" data-estimated={estimated ? "true" : undefined} data-position={position || undefined}>
      {stamp}
      <div className="member-row-body">
        {lead && <p className="member-row-lead">{lead}</p>}
        <p className="member-row-title">{title}</p>
        {lawsOf && <FoundByLawName title={lawsOf} />}
        <p className="member-row-meta">
          <MetaLine parts={parts} />
          {children}
        </p>
      </div>
    </li>
  );
}

function Row({ entry, billView }: { entry: TimelineEntry; billView: BillReferralView }) {
  switch (entry.kind) {
    case "vote":
      return (
        <RecordRow
          stamp={<Stamp value={entry.value} />}
          title={<RollCallLink entry={entry} />}
          lawsOf={entry.title}
          parts={[
            entry.result,
            entry.value === "投票なし" ? "投票なし（理由は記録されない）" : null,
            entry.groupValue && entry.groupValue !== entry.value ? `会派は${entry.groupValue}` : null,
          ]}
        >
          <ExternalLink href={entry.sourceUrl}>{voteSourceName(entry.sourceUrl)}</ExternalLink>
        </RecordRow>
      );
    case "bill":
      // submitterText は議案ページの原文（「○○君 外N名」。外N名の氏名は公表されていない）
      return (
        <RecordRow stamp={<Stamp value={BILL_STAMP[entry.role]} />} title={entry.title} lawsOf={entry.title} parts={[entry.numberText, ...billParties(entry), statusText(entry), referralText(billView.linesOf(entry))]}>
          <ExternalLink href={entry.sourceUrl}>議案情報</ExternalLink>
        </RecordRow>
      );
    case "stance":
      // 推定。本人の賛否とは言わず、ラベル「会派の態度（推定）」を常に添える
      return (
        <RecordRow
          estimated
          stamp={<EstStamp stance={entry.stance} />}
          title={
            <>
              <span className="member-est-label">会派の態度（推定）</span>
              {entry.title}
            </>
          }
          lawsOf={entry.title}
          parts={[entry.numberText, `${entry.group}が${entry.stance}会派`, `会派態度 ${entry.stanceText}`, statusText(entry)]}
        >
          <ExternalLink href={entry.sourceUrl}>議案情報</ExternalLink>
        </RecordRow>
      );
    case "localVote": {
      // 凡例は必ず添え、「投票なし」には丸めない。○ が委員会の報告への賛成のときは、件名より先に書く。
      // 島根の請願は件名が 672 字に及び、件名の下に書くと、スマホでは ○ と件名だけが見えて「請願に賛成」と読まれる（2027-01 の初見テスト）
      const meaning = voteMeaning(entry.vote, entry, `凡例 ${entry.vote.raw}＝${legendText(entry.vote)}`);
      const onReport = isOnReport(entry.vote, entry);
      return (
        <RecordRow stamp={<LocalStamp vote={entry.vote} />} lead={onReport ? meaning.join(" ・ ") : undefined} title={<RollCallLink entry={entry} />} parts={[...(onReport ? [] : meaning), entry.sessionLabel, entry.method, entry.result]}>
          <ExternalLink href={entry.sourceUrl}>表決結果</ExternalLink>
        </RecordRow>
      );
    }
    case "question":
      return (
        <RecordRow stamp={<Stamp value="質問" />} title={entry.title} parts={[entry.submitterText, entry.status, answerLabel(entry)]}>
          <QuestionLinks question={entry} />
        </RecordRow>
      );
    case "attendance":
      // 出席した発議者は発議者全員ではないので、提出の判ではなく「出席」で出す。
      // その日の案件の参法のどれの発議者かは会議録から分からないので全部並べる
      return (
        <RecordRow stamp={<Stamp value="出席" />} title={`委員会に${entry.role}として出席（${entry.meeting}）`} parts={entry.bills.map((b) => `案件 ${b.title}`)}>
          <ExternalLink href={entry.sourceUrl}>会議録</ExternalLink>
        </RecordRow>
      );
    case "committeeRole":
      // 在任期間ではなく出席の事実なので、範囲（「〜」「期間」）の表記は使わない
      return (
        <RecordRow stamp={<Stamp value="出席" />} title={`${entry.committee} ${entry.role}として出席`} parts={committeeRoleParts(entry)}>
          <ExternalLink href={entry.sourceUrl}>会議録</ExternalLink>
        </RecordRow>
      );
    case "cabinetRole":
      // 役職名は名簿の原文のまま。名簿に「いつまで」は書かれていないので、終了日・期間・退任は出さない。
      // 終わった内閣の行（past）は、就任の日ではなく「名簿から在任と言える日」に置いているので判を分ける。
      // 名簿の区分（閣僚等／副大臣／大臣政務官）はリンクのラベルだけに持たせる（meta と 2 回並べない）
      return (
        <RecordRow stamp={<Stamp value={entry.past ? "在任" : "就任"} />} title={entry.role} parts={cabinetRoleParts(entry)}>
          <ExternalLink href={entry.sourceUrl}>{`${entry.sourceUrl.includes("/rekidainaikaku/") ? "歴代内閣 " : ""}${entry.section}名簿`}</ExternalLink>
        </RecordRow>
      );
    case "speech":
      // position は会議録の speakerPosition 原文（議長・国土交通大臣など）。役職として行った発言である事実をそのまま見せる
      return (
        <RecordRow
          position={entry.position}
          stamp={<Stamp value="発言" />}
          title={
            <>
              {entry.position && <span className="member-position">{entry.position}</span>}
              {entry.excerpt}
            </>
          }
          parts={[entry.meeting, `${entry.chars.toLocaleString("ja-JP")}字`]}
        >
          <ExternalLink href={entry.sourceUrl}>会議録</ExternalLink>
        </RecordRow>
      );
  }
}

/** 閣僚等の役職の行の meta。どの日付も名簿の原文で、書かれていない終わりの日は補わない（#1141）。 */
export function cabinetRoleParts({ cabinet, effectiveDateText, past }: CabinetRoleEntry): (string | undefined)[] {
  if (!past) return [effectiveDateText];
  return [`第${cabinet}代 ${past.cabinetName}（${effectiveDateText}）`, past.periodText ?? past.asOfText];
}

/** 委員会の役職の行の meta。どの日付にも「出席」の語を付け、在任期間（範囲）に読めないようにする。 */
export function committeeRoleParts(entry: CommitteeRoleEntry): string[] {
  const times = `出席 ${entry.meetings.toLocaleString("ja-JP")} 回`;
  return entry.firstDate === entry.lastDate
    ? [times, `出席 ${formatDate(entry.firstDate)}`]
    : [times, `最初の出席 ${formatDate(entry.firstDate)}`, `最新の出席 ${formatDate(entry.lastDate)}`];
}

/** "A ・ B ・ " — separator-joined facts; the caller appends the source link. */
function MetaLine({ parts }: { parts: (string | null | undefined)[] }) {
  return <>{parts.filter(Boolean).map((p) => `${p} ・ `)}</>;
}

/* ---------- 採決 table ---------- */

export function VoteTable({ votes }: { votes: VoteEntry[] }) {
  // 会議録には会派が無いので、衆議院の表には会派の列を作らない
  const withGroup = votes.some((v) => voteSourceName(v.sourceUrl) !== "会議録");
  return (
    <div className="member-table-wrap">
      <table className="member-table" data-sp-keep="title stance">
        <thead>
          <tr>
            <th scope="col" data-col="date">日付</th>
            <th scope="col" data-col="title">案件</th>
            <th scope="col" data-col="stance">本人</th>
            {withGroup && <th scope="col" data-col="group">会派</th>}
            <th scope="col" data-col="result">結果</th>
            <th scope="col" data-col="source">出典</th>
          </tr>
        </thead>
        <tbody>
          {votes.map((v) => (
            <tr key={v.rollCallId}>
              <td className="num" data-col="date">
                <time dateTime={v.date}>{formatDate(v.date)}</time>
              </td>
              <td data-col="title">
                <RollCallLink entry={v} />
                <FoundByLawName title={v.title} />
                <FoldLine parts={[formatDate(v.date), v.groupValue ? `会派は${v.groupValue}` : null, v.result]}>
                  <ExternalLink href={v.sourceUrl}>{voteSourceName(v.sourceUrl)}</ExternalLink>
                </FoldLine>
              </td>
              <td data-col="stance">
                <Stamp value={v.value} />
                {v.value === "投票なし" && <span className="member-note">投票なし（理由は記録されない）</span>}
              </td>
              {withGroup && <td data-col="group">{v.groupValue ?? "—"}</td>}
              <td data-col="result">{v.result}</td>
              <td data-col="source">
                <ExternalLink href={v.sourceUrl}>{voteSourceName(v.sourceUrl)}</ExternalLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** スマホ幅で隠した列の中身を件名の下に 1 行で畳んだもの。PC 幅では CSS で隠す（member.css の `data-sp-keep`）。 */
function FoldLine({ parts, children }: { parts: (string | null | undefined)[]; children: React.ReactNode }) {
  return (
    <span className="member-note member-fold">
      <MetaLine parts={parts} />
      {children}
    </span>
  );
}

/* ---------- 表決（地方議会）table ---------- */

export function LocalVoteTable({ votes }: { votes: LocalVoteEntry[] }) {
  return (
    <div className="member-table-wrap">
      <table className="member-table" data-sp-keep="title vote">
        <thead>
          <tr>
            <th scope="col" data-col="date">日付</th>
            <th scope="col" data-col="title">案件</th>
            <th scope="col" data-col="vote">表決</th>
            <th scope="col" data-col="method">方法</th>
            <th scope="col" data-col="result">結果</th>
            <th scope="col" data-col="source">出典</th>
          </tr>
        </thead>
        <tbody>
          {votes.map((v) => (
            <tr key={v.rollCallId}>
              <td className="num" data-col="date">
                <time dateTime={v.date}>{formatDate(v.date)}</time>
              </td>
              <td data-col="title">
                <RollCallLink entry={v} />
                <span className="member-note">{v.sessionLabel}</span>
                <FoldLine parts={[formatDate(v.date), v.method, v.result]}>
                  <ExternalLink href={v.sourceUrl}>表決結果</ExternalLink>
                </FoldLine>
              </td>
              <td data-col="vote">
                <LocalStamp vote={v.vote} />
                {voteMeaning(v.vote, v).map((text) => <span key={text} className="member-note">{text}</span>)}
              </td>
              <td data-col="method">{v.method ?? "—"}</td>
              <td data-col="result">{v.result ?? "—"}</td>
              <td data-col="source">
                <ExternalLink href={v.sourceUrl}>表決結果</ExternalLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- 提出法案 table ---------- */

/** 役割ごとの判の文言。色はどちらも act（行為の記録）。賛成者を提出者より軽く見せる色分けはしない。 */
const BILL_STAMP: Record<BillRole, "提出" | "賛同"> = { 提出者: "提出", 賛成者: "賛同" };

/**
 * 本人の立場と、議案ページの提出者の原文。「賛成者 ・ 西村君外三名」だと、本会議で賛成した人とも、西村君が賛成者とも読まれる。
 * 「議案提出の賛成者」「議案提出者」は、どちらも衆議院の議案情報の欄の名前。
 */
const billParties = ({ role, submitterText }: BillEntry): (string | undefined)[] => (role === "賛成者" ? ["議案提出の賛成者", submitterText && `議案提出者 ${submitterText}`] : [role, submitterText]);

/** 「本院議了」だけでは、否決されたことが分からない（2027-01 の初見テスト）。 */
const statusText = ({ status, shugiinResult }: BillEntry | StanceEntry): string | undefined => (shugiinResult ? `${status}（衆議院 ${shugiinResult}）` : status);

/** 継続審議の議案は国会ごとに付託し直され、手元にあるのは最後の付託日だけ（#1181）。初めての付託と読まれないように書く */
const latestReferral = (date: string) => `最新の付託 ${formatDate(date)}`;

/** 付託の記録が無ければ無いと書く（推定で埋めない） */
function referralText(lines: ReferralLine[]): string {
  return lines.length ? `付託委員会 ${lines.map((l) => (l.date ? `${l.label}（${latestReferral(l.date)}）` : l.label)).join("・")}` : NO_REFERRAL;
}

const NO_REFERRAL = "付託の記録なし";

/** 1 つ選んで絞り込むチップ。もう一度押すと解除。件数は出さない（件数の大小は評価に読まれる）。 */
function FilterChips({ label, chips, selected, onSelect }: { label: string; chips: string[]; selected: string | null; onSelect: (chip: string | null) => void }) {
  if (chips.length === 0) return null;
  return (
    <div className="member-chips" role="group" aria-label={`${label}で絞り込む`}>
      <span className="member-chips__label">{label}</span>
      {chips.map((chip) => (
        <button key={chip} type="button" className="member-chip" aria-pressed={chip === selected} onClick={() => onSelect(chip === selected ? null : chip)}>
          {chip}
        </button>
      ))}
    </div>
  );
}

export function BillTable({ bills, view }: { bills: BillEntry[]; view: BillReferralView }) {
  return (
    <div className="member-table-wrap">
      <table className="member-table" data-sp-keep="title referral">
        <thead>
          <tr>
            <th scope="col" data-col="date">日付</th>
            <th scope="col" data-col="title">件名</th>
            <th scope="col" data-col="referral">付託委員会</th>
            <th scope="col" data-col="role">立場</th>
            <th scope="col" data-col="status">審議状況</th>
            <th scope="col" data-col="source">出典</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((b) => (
            <tr key={`${b.billId}:${b.role}`}>
              <td className="num" data-col="date">
                <time dateTime={b.date}>{formatDate(b.date)}</time>
              </td>
              <td data-col="title">
                {b.title}
                <FoundByLawName title={b.title} />
                <FoldLine parts={[formatDate(b.date), ...billParties(b), statusText(b)]}>
                  <ExternalLink href={b.sourceUrl}>議案情報</ExternalLink>
                </FoldLine>
              </td>
              <td data-col="referral">
                <ReferralCell lines={view.linesOf(b)} />
              </td>
              <td data-col="role">
                <Stamp value={BILL_STAMP[b.role]} />
                {(b.role === "賛成者" ? billParties(b) : [b.submitterText]).map((text) => text && <span key={text} className="member-note">{text}</span>)}
              </td>
              <td data-col="status">{statusText(b) ?? "—"}</td>
              <td data-col="source">
                <ExternalLink href={b.sourceUrl}>議案情報</ExternalLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReferralCell({ lines }: { lines: ReferralLine[] }) {
  if (lines.length === 0) return <span className="member-note">{NO_REFERRAL}</span>;
  return lines.map((l) => (
    <span key={l.label} className="member-referral">
      {l.label}
      {l.date && <span className="member-note">{latestReferral(l.date)}</span>}
    </span>
  ));
}

/* ---------- 質問主意書 table ---------- */

/** 答弁書受領日の表示。無ければ何も出さない（未受領と推定しない）。 */
function answerLabel(q: QuestionEntry): string | null {
  return q.answerDate ? `答弁書受領 ${formatDate(q.answerDate)}` : null;
}

function QuestionLinks({ question }: { question: QuestionEntry }) {
  return (
    <>
      <ExternalLink href={question.sourceUrl}>質問主意書</ExternalLink>
      {question.answerUrl && (
        <>
          {" ・ "}
          <ExternalLink href={question.answerUrl}>答弁本文</ExternalLink>
        </>
      )}
    </>
  );
}

export function QuestionTable({ questions }: { questions: QuestionEntry[] }) {
  return (
    <div className="member-table-wrap">
      <table className="member-table" data-sp-keep="title">
        <thead>
          <tr>
            <th scope="col" data-col="date">日付</th>
            <th scope="col" data-col="title">件名</th>
            <th scope="col" data-col="answer">答弁書</th>
            <th scope="col" data-col="source">出典</th>
          </tr>
        </thead>
        <tbody>
          {questions.map((q) => (
            <tr key={q.questionId}>
              <td className="num" data-col="date">
                <time dateTime={q.date}>{formatDate(q.date)}</time>
              </td>
              <td data-col="title">
                {q.title}
                {q.submitterText && <span className="member-note">{q.submitterText}</span>}
                {q.status && <span className="member-note">{q.status}</span>}
                <FoldLine parts={[formatDate(q.date), answerLabel(q)]}>
                  <QuestionLinks question={q} />
                </FoldLine>
              </td>
              <td data-col="answer">
                {q.answerDate ? (
                  <>
                    <time className="num" dateTime={q.answerDate}>{formatDate(q.answerDate)}</time>
                    {q.answerUrl && (
                      <>
                        {" "}
                        <ExternalLink href={q.answerUrl}>答弁本文</ExternalLink>
                      </>
                    )}
                  </>
                ) : (
                  "—"
                )}
              </td>
              <td data-col="source">
                <ExternalLink href={q.sourceUrl}>質問主意書</ExternalLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- primitives ---------- */

type StampValue = "賛成" | "反対" | "投票なし" | "提出" | "賛同" | "質問" | "出席" | "就任" | "在任" | "発言";
const STAMP_TONE: Record<StampValue, "yes" | "no" | "none" | "act"> = {
  賛成: "yes",
  反対: "no",
  投票なし: "none",
  提出: "act",
  賛同: "act",
  質問: "act",
  出席: "act",
  就任: "act",
  在任: "act",
  発言: "act",
};

/** 判. Meaning is carried by the text/aria-label; colour only distinguishes, never judges. */
function Stamp({ value }: { value: StampValue }) {
  return (
    <span className="member-stamp" data-tone={STAMP_TONE[value]} role="img" aria-label={value}>
      {value === "投票なし" ? "－" : value}
    </span>
  );
}

/** 推定の判。aria-label にも「推定」を入れ、個人の票の判（賛成／反対）と読み上げでも区別する。 */
function EstStamp({ stance }: { stance: StanceEntry["stance"] }) {
  return (
    <span className="member-stamp" data-tone="est" data-estimated="true" role="img" aria-label={`会派の態度（推定）: ${stance}`}>
      {stance}
    </span>
  );
}

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** 出典はこのページが実際に使ったものだけを出す。引いていない資料を出典として並べない。 */
function SourceLine({ meta, detail, speechCount, nominations, localSources, children }: { meta: DatasetMeta | null; detail: MemberDetail; speechCount: number; nominations: MemberNomination[]; localSources: PlainSource[] | null; children: React.ReactNode }) {
  const sources: PlainSource[] = localSources ?? memberSources(meta?.sources ?? [], detail, speechCount, nominations);
  // `meta` は国会の取得日時。県議会は議会ごとに別の日に取得している
  const localFetchedAt = localSources?.[0]?.fetchedAt;
  return (
    <footer className="member-source">
      <p>
        出典：
        {sources.map((s, i) => (
          <span key={s.url}>
            {i > 0 && " ・ "}
            <ExternalLink href={s.url}>{s.name}</ExternalLink>
          </span>
        ))}
      </p>
      <p className="num">{localFetchedAt ? `取得 ${formatDateTime(localFetchedAt)}` : fetchedAtText(localSources ? null : meta)}</p>
      {children}
      <p>評価・採点はしません。記録をそのまま並べています。出席率は載せていません。</p>
    </footer>
  );
}
