import { useCallback, useEffect, useId, useMemo, useRef } from "react";
import { Link, type MetaArgs, NavigationType, useLocation, useNavigationType, useSearchParams } from "react-router";
import type { Assembly, AssemblyId } from "@seiji-kiroku/shared";
import { CoverBrand } from "../components/CoverBrand";
import { SiteFooter } from "../components/SiteFooter";
import { MoreButton } from "../components/MoreButton";
import { fetchPlaces, fetchReadings, PlaceMatches, type PlacesLoader, type ReadingsLoader, usePlaces } from "../components/PlaceMatches";
import { type AssemblyIndex, assemblyIndex as bundled } from "../lib/assembly-index";
import { DIET_ASSEMBLIES } from "../lib/data-contract";
import type { MemberSummary } from "../lib/dataset";
import { useKeptState } from "../lib/kept";
import { members as bundledMembers } from "../lib/members";
import { formatDateTime } from "../lib/format";
import {
  countGlyphVariants,
  type FieldMatch,
  fieldMatchLabel,
  filterByField,
  filterMembers,
  foldKanaGroups,
  MEMBERS_FOLD,
  formatTermEnd,
  groupByKanaRow,
  memberAssemblyId,
  membersDescription,
  membersHeading,
  type MembersScope,
  membersQueryString,
  membersScopeFromQuery,
  nearMembers,
  normalizeForSearch,
  otherFieldMatches,
  withoutHonorific,
} from "../lib/member-search";
import { metaIdentity, seoMeta, staleHeadTags } from "../lib/seo";
import "../styles/pages.css";
import "./members.css";

/**
 * クエリはプリレンダーされないので、ビルド時はクエリ無しの meta になり、ブラウザで絞り込むと更新される。
 * 会派・選挙区は名簿と照合してから使う（存在しない名前を <title> に出さない）。
 * canonical は pathname だけから作る（クエリ違いを別ページにしない）。
 */
export function meta({ location }: MetaArgs) {
  const scope = membersScopeFromQuery(new URLSearchParams(location.search), bundled.assemblies ?? DIET_ASSEMBLIES, bundledMembers);
  return seoMeta({ title: membersHeading(scope), description: membersDescription(scope), pathname: location.pathname });
}

const collator = new Intl.Collator("ja");

function distinctSorted(values: string[]): string[] {
  return [...new Set(values)].filter(Boolean).sort(collator.compare);
}

/**
 * クエリ付きで直接開くと、プリレンダーの HTML が持つクエリ無しの description・og:* が head に残り、
 * React が足したものと二重になる（title は二重にならない）。同じ name/property の最後の 1 つだけを残す。
 * key は meta() の出力が変わったかの目印。
 */
function useSingleHeadMeta(key: string) {
  useEffect(() => {
    for (const el of staleHeadTags([...document.head.querySelectorAll("meta")], metaIdentity)) el.remove();
  }, [key]);
}

const count = (n: number) => n.toLocaleString("ja-JP");

const PREFECTURES = 47;
const sameField = (a: FieldMatch | null, b: FieldMatch) => a?.field === b.field && a.term === b.term && a.exact === b.exact;
const otherLabel = (o: FieldMatch & { count: number; formerOnly: boolean }) => `${fieldMatchLabel(o)}${o.formerOnly ? "元職" : ""} ${count(o.count)} 名`;

/**
 * 名簿の全件は lib/members.ts に分けてある（数えるだけのページに gzip 40KB を読ませないため）。
 * この画面は一覧に氏名・かな・会派・選挙区・任期を全部出すので全件を読む。
 * 絞り込みは URL のクエリに持ち（戻る／進む・共有が効く）、バンドル済みの名簿に対してブラウザ内で行う。
 */
type Props = { data?: AssemblyIndex; members?: readonly MemberSummary[]; loadPlaces?: PlacesLoader; loadReadings?: ReadingsLoader };

export default function Members({ data = bundled, members = bundledMembers, loadPlaces = fetchPlaces, loadReadings = fetchReadings }: Props) {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useKeptState("query", "");
  // 氏名の代わりに照合する欄。入力を変えたら氏名の検索に戻す。
  const [fieldMatch, setFieldMatch] = useKeptState<FieldMatch | null>("field", null);
  const searchId = useId();
  const formerId = useId();
  const listId = useId();
  const groupId = useId();
  const assemblyFieldId = useId();
  const districtId = useId();
  const nearId = useId();

  // assemblies/index.json が無い古いデータは国会の 2 議会として扱う。
  const assemblies: readonly Assembly[] = data.assemblies ?? DIET_ASSEMBLIES;
  const uncollected = PREFECTURES - assemblies.filter((a) => a.kind === "prefectural").length;
  const assemblyName = useMemo(() => new Map<string, string>(assemblies.map((a) => [a.id, a.name])), [assemblies]);

  // hydration はクエリ由来の値を最初から持っていても、プリレンダーの DOM の selected（「すべて」）を直さない。
  // だから描画には state を使い、マウント後・クエリ変更後に URL から同期して再描画させる。
  const queried = useMemo(() => membersScopeFromQuery(params, assemblies, members), [params, assemblies, members]);
  const [scope, setScope] = useKeptState<MembersScope>("scope", { assemblyId: "", assemblyName: undefined, group: "", district: "", includeFormer: false });
  useEffect(() => setScope(queried), [queried]);
  const { assemblyId, group, district, includeFormer } = scope;

  // 市区町村の結果から選挙区へ進むと同じ画面のままなので、語を消して、その選挙区の一覧を出す。
  const location = useLocation();
  const returned = useNavigationType() === NavigationType.Pop;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!location.state?.fromDistrict || returned) return;
    setQuery("");
    setFieldMatch(null);
    headingRef.current?.focus();
  }, [location.key, location.state, returned]);

  // 履歴に積むので、戻る／進むで前の絞り込みに戻る。
  function applyScope(next: Pick<MembersScope, "assemblyId" | "group" | "district" | "includeFormer">) {
    setScope({ ...next, assemblyName: assemblyName.get(next.assemblyId) });
    setParams(membersQueryString(next));
  }

  // 議会を替えると会派・選挙区の選択肢も替わる。旧い選択を残すと select は「すべて」に見えるのに 0 名になる。
  function changeAssembly(next: AssemblyId | "") {
    applyScope({ ...scope, assemblyId: next, group: "", district: "" });
  }

  // 元職を外すと元職しかいない会派・選挙区が選択肢から消えるので、同じ理由で落とす。
  function changeIncludeFormer(next: boolean) {
    applyScope(next ? { ...scope, includeFormer: true } : { ...scope, includeFormer: false, group: "", district: "" });
  }

  function chooseField(next: FieldMatch | null, formerOnly: boolean) {
    setFieldMatch(next);
    if (next && formerOnly) changeIncludeFormer(true);
  }

  // 既定は現職（最新回次の名簿に載っている人）だけ。元職も事実なのでトグルで同じ一覧に出す。current が無い古いデータは現職扱い。
  const inAssembly = useMemo(() => members.filter((m) => !assemblyId || memberAssemblyId(m) === assemblyId), [members, assemblyId]);
  const all = useMemo(() => inAssembly.filter((m) => includeFormer || m.current !== false), [inAssembly, includeFormer]);
  const groups = useMemo(() => distinctSorted(all.map((m) => m.group)), [all]);
  const districts = useMemo(() => distinctSorted(all.map((m) => m.district)), [all]);
  const inScope = useMemo(() => filterMembers(all, { group, district }), [all, group, district]);
  const roster = useMemo(() => filterMembers(inAssembly, { group, district }), [inAssembly, group, district]);
  const formerInScope = useMemo(() => roster.filter((m) => m.current === false), [roster]);
  const search = useCallback(
    (list: MemberSummary[]) => (fieldMatch ? filterByField(list, fieldMatch, assemblyName) : filterMembers(list, { query }, roster)),
    [query, fieldMatch, assemblyName, roster],
  );
  const hits = useMemo(() => search(inScope), [search, inScope]);
  // 現職に一致が無い語（現職のいない会派など）は、元職の一致を出す。
  const others = useMemo(() => {
    const shown = otherFieldMatches(inScope, query, assemblyName).map((o) => ({ ...o, formerOnly: false }));
    const former = otherFieldMatches(formerInScope, query, assemblyName).map((o) => ({ ...o, formerOnly: true }));
    return [...shown, ...former.filter((o) => !shown.some((s) => sameField(s, o)))];
  }, [inScope, formerInScope, query, assemblyName]);
  const formerHits = useMemo(() => (normalizeForSearch(query) === "" ? 0 : search(formerInScope).length), [query, search, formerInScope]);
  const hasOthers = others.length > 0 || formerHits > 0;
  const formerLabel = `元職 ${count(formerHits)} 名も含める`;
  const unseen = [...(fieldMatch ? [] : others.map(otherLabel)), ...(formerHits > 0 && !includeFormer ? [formerLabel] : [])];
  const variants = fieldMatch ? 0 : countGlyphVariants(hits, query);
  const variantNote = variants > 0 ? `うち ${count(variants)} 名は、入力と字体のちがう氏名です。` : "";
  const nameOnly = fieldMatch || hits.length === 0 ? undefined : withoutHonorific(query);
  const honorificNote = nameOnly ? `敬称や役職を除いた「${nameOnly}」でさがしました。` : "";
  const named = useMemo(() => filterMembers(roster, { query }).length > 0, [roster, query]);
  const placeSearch = usePlaces(query, named, loadPlaces, loadReadings);
  const places = placeSearch.status === "done" ? placeSearch.places : [];
  const nothing = query !== "" && hits.length === 0 && !hasOthers && placeSearch.status !== "loading" && places.length === 0;
  // 市区町村名の一致があるか、まだ分からないのに「0 名」とだけ書かない。
  const nameOnlyZero = !fieldMatch && hits.length === 0 && (placeSearch.status !== "done" || places.length > 0);
  const countLabel = `${nameOnlyZero ? "氏名の一致 " : ""}${count(hits.length)} 名`;
  const placeNote = {
    loading: nameOnlyZero ? "市区町村名かどうかを確かめています" : "",
    failed: "市区町村名かどうかは確かめられていません",
    done: places.length > 0 ? `市区町村：${places.map((p) => p.name).join("、")}` : "",
  }[placeSearch.status];
  const near = useMemo(() => (nothing ? nearMembers(roster, query) : []), [nothing, roster, query]);
  const withoutKana = useMemo(() => inScope.filter((m) => m.kana === "").length, [inScope]);
  const allSections = useMemo(() => groupByKanaRow(hits), [hits]);
  // 絞り込んでいる間は折りたたまない。絞った結果が 200 名を超えるのは稀で、さらに「さらに表示」を押させない。
  const filtering = query !== "" || group !== "" || district !== "";
  const [expanded, setExpanded] = useKeptState("expanded", false);
  const fold = useMemo(
    () => (filtering || expanded ? { groups: allSections, hidden: 0 } : foldKanaGroups(allSections, MEMBERS_FOLD)),
    [allSections, filtering, expanded],
  );
  // 見出しは件数と同じ絞り込みから作る。
  const heading = membersHeading(scope);
  const description = membersDescription(scope);
  useSingleHeadMeta(description);

  return (
    <>
      <main className="page members">
        <header className="cover">
          <CoverBrand to="/" />
          <h1 className="cover__title" ref={headingRef} tabIndex={-1}>
            {heading}
          </h1>
          <p className="cover__lead">{description}</p>
        </header>

        {members.length === 0 ? (
          <section className="section">
            <p className="note">取得前です。</p>
          </section>
        ) : (
          <>
            <section className="section members-controls" aria-label="絞り込み">
              <label className="members-field" htmlFor={searchId}>
                <span className="members-field__label">氏名・ふりがな・ローマ字・市区町村名</span>
                <input
                  id={searchId}
                  type="search"
                  className="members-input"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setFieldMatch(null);
                  }}
                  placeholder="例：ふじかわ"
                  autoComplete="off"
                />
              </label>
              <div className="members-selects">
                <label className="members-field" htmlFor={assemblyFieldId}>
                  <span className="members-field__label">議会</span>
                  <select id={assemblyFieldId} className="members-select" value={assemblyId} onChange={(e) => changeAssembly(e.target.value as AssemblyId | "")}>
                    <option value="">すべて</option>
                    {assemblies.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="members-field" htmlFor={groupId}>
                  <span className="members-field__label">会派</span>
                  <select id={groupId} className="members-select" value={group} onChange={(e) => applyScope({ ...scope, group: e.target.value })}>
                    <option value="">すべて</option>
                    {groups.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="members-field" htmlFor={districtId}>
                  <span className="members-field__label">選挙区</span>
                  <select id={districtId} className="members-select" value={district} onChange={(e) => applyScope({ ...scope, district: e.target.value })}>
                    <option value="">すべて</option>
                    {districts.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {uncollected > 0 && (
                <Link className="members-uncollected" to="/assemblies#disclosure-heading">
                  個人別の表決を確認できない {uncollected} 都道府県は未収録です
                </Link>
              )}
              {district && (
                <p className="members-chips" aria-label="絞り込み中">
                  <span className="members-chip">
                    <span>選挙区：{district}</span>
                    <button type="button" className="members-chip__clear" aria-label="選挙区の絞り込みを解除" onClick={() => applyScope({ ...scope, district: "" })}>
                      ×
                    </button>
                  </span>
                </p>
              )}
              <label className="members-check" htmlFor={formerId}>
                <input id={formerId} type="checkbox" checked={includeFormer} onChange={(e) => changeIncludeFormer(e.target.checked)} />
                <span>元職も含める</span>
              </label>
              {/*
                見出しの差し替えは支援技術に通知されないので、見出しと件数を 1 文にして読み上げる（画面には出さない）。
                折りたたみ中は表示中の人数も読む。該当数だけだと、直列に読む利用者は全員を辿れると思って読み進める。
              */}
              <p className="members-status" role="status">
                {heading}　{fieldMatch && `${fieldMatchLabel(fieldMatch)} `}
                {countLabel}{fold.hidden > 0 && `（うち ${count(hits.length - fold.hidden)} 名を表示中）`}
                {variantNote && `　${variantNote}`}
                {honorificNote && `　${honorificNote}`}
                {near.length > 0 && `　1 字ちがいの氏名 ${count(near.length)} 名`}
                {unseen.length > 0 && `　ほかの一致：${unseen.join("、")}`}
                {placeNote && `　${placeNote}`}
              </p>
              <p className="members-count" aria-hidden="true">
                <span className="num">{countLabel}</span>
                {hits.length !== all.length && <span className="members-count__of">／ {count(all.length)} 名</span>}
              </p>
              {variantNote && (
                <p className="note" aria-hidden="true">
                  {variantNote}
                </p>
              )}
              {honorificNote && (
                <p className="note" aria-hidden="true">
                  {honorificNote}
                </p>
              )}
              {hasOthers && (
                <div className="members-others" role="group" aria-label="ほかの一致">
                  <span className="members-field__label">ほかの一致</span>
                  {others.map((o) => {
                    const pressed = sameField(fieldMatch, o);
                    return (
                      <button key={fieldMatchLabel(o)} type="button" className="members-other" aria-pressed={pressed} onClick={() => chooseField(pressed ? null : o, o.formerOnly)}>
                        {otherLabel(o)}
                      </button>
                    );
                  })}
                  {formerHits > 0 && (
                    <button type="button" className="members-other" aria-pressed={includeFormer} onClick={() => changeIncludeFormer(!includeFormer)}>
                      {formerLabel}
                    </button>
                  )}
                </div>
              )}
            </section>

            <PlaceMatches key={query} search={placeSearch} query={query} alone={hits.length === 0} members={members} assemblies={assemblies} />

            <section className="section" aria-label="議員一覧" id={listId}>
              {fold.groups.length === 0 ? (
                <>
                  <p className="note">
                    {query === "" || fieldMatch ? "該当する議員はいません。" : `${heading}に、氏名・ふりがなが「${query}」に一致する人はいません。`}
                  </p>
                  {near.length > 0 && (
                    <div className="members-row-group">
                      <h2 className="members-row-heading members-near" id={nearId}>
                        1 字ちがいの氏名
                      </h2>
                      <p className="note">「{query}」とは、氏名かふりがなが 1 字ちがいます。さがしている人とは限りません。</p>
                      <ul className="members-list" aria-labelledby={nearId}>
                        {near.map((m) => (
                          <MemberRow key={m.id} member={m} assemblyName={assemblyId === "" ? assemblyName : undefined} />
                        ))}
                      </ul>
                    </div>
                  )}
                  {nothing && withoutKana > 0 && !/\p{Script=Han}/u.test(query) && (
                    <p className="note">このサイトにふりがなの無い議員が {count(withoutKana)} 名います。その人は、漢字の氏名でさがしてください。</p>
                  )}
                  {nothing && near.length === 0 && (
                    <p className="note">
                      この欄では、郵便番号と、市区町村名の無い町名からはさがせません。<Link to="/">トップの郵便番号の欄</Link>からさがせます。
                    </p>
                  )}
                </>
              ) : (
                fold.groups.map((s) => (
                  <div key={s.row} className="members-row-group">
                    <h2 className="members-row-heading" id={`row-${s.row}`}>
                      {s.row}
                    </h2>
                    <ul className="members-list" aria-labelledby={`row-${s.row}`}>
                      {s.members.map((m) => (
                        <MemberRow key={m.id} member={m} assemblyName={assemblyId === "" ? assemblyName : undefined} />
                      ))}
                    </ul>
                  </div>
                ))
              )}
              <MoreButton opened={expanded} hidden={fold.hidden} unit="名" className="members" controls={listId} onExpand={() => setExpanded(true)} />
            </section>
          </>
        )}

        <footer className="section members-source">
          {data.meta ? (
            <span>
              国会の名簿の取得 <time dateTime={data.meta.fetchedAt}>{formatDateTime(data.meta.fetchedAt)}</time>
            </span>
          ) : null}
          <span>出典：参議院「議員一覧」、衆議院「議員一覧」、各県議会の議員名簿。それぞれの議員ページの末尾に、その議員の出典と取得日時があります。</span>
        </footer>
      </main>
      <SiteFooter />
    </>
  );
}

/** assemblyName を渡す（すべての議会を表示している）ときだけ、各行に議会名（assemblies/index.json の原文）を添える。 */
function MemberRow({ member, assemblyName }: { member: MemberSummary; assemblyName?: ReadonlyMap<string, string> }) {
  const term = formatTermEnd(member.termEnd);
  const assembly = assemblyName?.get(memberAssemblyId(member));
  return (
    <li className="members-item">
      <Link className="members-item__link" to={`/members/${member.id}`}>
        <span className="members-item__kana">{member.kana}</span>
        <span className="members-item__name">{member.name}</span>
      </Link>
      <span className="members-item__meta num">
        {[assembly, member.group, member.district, term, member.current === false ? "元職" : undefined]
          .filter(Boolean)
          .join(" ・ ")}
      </span>
    </li>
  );
}
