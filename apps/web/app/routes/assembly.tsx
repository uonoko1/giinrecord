import { Link, type MetaArgs, useParams } from "react-router";
import type { Assembly } from "@seiji-kiroku/shared";
import { CoverBrand } from "../components/CoverBrand";
import { KeptDetails } from "../components/KeptDetails";
import { SiteFooter } from "../components/SiteFooter";
import { bundledSessions, disclosureFor, findAssembly, isDietAssemblyId, VOTE_DISCLOSURE } from "../lib/assemblies";
import { type AssemblySession, DIET_ASSEMBLIES } from "../lib/data-contract";
import { type Dataset, dataset as bundled, type MemberSummary } from "../lib/dataset";
import { members as bundledMembers } from "../lib/members";
import { formatDate, formatDateTime } from "../lib/format";
import { memberAssemblyId } from "../lib/member-search";
import { isCurrentMember } from "../lib/members-count";
import { groupByDistrict } from "../lib/by-district";
import { SHUGIIN_VOTES_NOTE } from "../lib/shugiin-votes-note";
import { houseOf } from "../lib/rollcall";
import { seoMeta } from "../lib/seo";
import "../styles/pages.css";
import "./assemblies.css";

const KIND_LABEL = { national: "国会", prefectural: "都道府県議会", municipal: "政令指定都市議会" } as const;

export function pageTitle(assembly: Assembly | undefined): string {
  return assembly?.name ?? "議会";
}

export function meta({ location, params }: MetaArgs) {
  const assembly = findAssembly(bundled.assemblies ?? DIET_ASSEMBLIES, params.id ?? "");
  return seoMeta({
    title: assembly ? `${assembly.name}の議員一覧` : pageTitle(assembly),
    description: assembly ? `${assembly.name}の議員一覧と会期。公式記録から出典つきで並べます。評価はしません。` : "議員レコードの議会ページ。",
    pathname: location.pathname,
  });
}

type PageSources = { data?: Dataset; sessions?: ReadonlyMap<string, AssemblySession[]>; allMembers?: readonly MemberSummary[] };

/**
 * 地方の採決は国会の `/rollcalls` に混ぜず `/assemblies/{id}/rollcalls` へ送る。`/rollcalls/{session}` は回次の数で切る作りで、
 * 地方の会期 id は数ではない（宮城 `398`・佐賀 `2026-06-teirei-list06680`。docs/DATA_CONTRACT.md「地方議会の採決の URL」）。
 *
 * 表決の件数は `sessions.json` の `rollcalls` の合計（ETL の公表集計）で、ここで数え直さない。
 * `rollcalls/index.json` をブラウザへバンドルしないため（#441）。
 */
export default function AssemblyRoute({ data = bundled, sessions, allMembers }: PageSources) {
  const { id = "" } = useParams();
  return <AssemblyPage id={id} data={data} sessions={sessions} allMembers={allMembers} />;
}

/** 名簿の全件（lib/members.ts）を読む。議員 1 人ずつの氏名・ふりがな・会派・選挙区を並べるため（#441 で Dataset から分けた）。 */
export function AssemblyPage({ id, data = bundled, sessions = bundledSessions(), allMembers = bundledMembers }: PageSources & { id: string }) {
  const assembly = findAssembly(data.assemblies ?? DIET_ASSEMBLIES, id);
  if (!assembly) return <NotFound />;
  const members = allMembers.filter((m) => memberAssemblyId(m) === assembly.id);
  // 見出しの人数は現職だけ（#355）。議会名の下で「その議会の議員数」と読まれ、元職を足すと参院が定数 248 を超える。
  // 一覧には元職も「元職」の印つきで載せる（収録していることを示すため）。
  const currentCount = members.filter(isCurrentMember).length;
  return (
    <>
      <main className="page assembly">
        <header className="cover">
          <CoverBrand to="/" />
          <h1 className="cover__title">{assembly.name}</h1>
          <p className="cover__lead">
            <span>{KIND_LABEL[assembly.kind]}</span>
            {" ・ "}
            <span className="num">{currentCount.toLocaleString("ja-JP")} 名</span>
          </p>
          <p className="note">
            <a href={assembly.sourceUrl} target="_blank" rel="noopener noreferrer">
              議員名簿（公式）
            </a>
          </p>
        </header>
        {isDietAssemblyId(assembly.id) ? <DietSections assembly={assembly} members={members} data={data} /> : <LocalSections assembly={assembly} members={members} sessions={sessions.get(assembly.id) ?? []} />}
        <AssembliesLink />
      </main>
      <SiteFooter />
    </>
  );
}

function NotFound() {
  return (
    <>
      <main className="page assembly">
        <header className="cover">
          <CoverBrand to="/" />
          <h1 className="cover__title">この議会はありません</h1>
        </header>
        <AssembliesLink />
      </main>
      <SiteFooter />
    </>
  );
}

function AssembliesLink() {
  return (
    <section className="section">
      <div className="links">
        <Link to="/assemblies">議会一覧</Link>
      </div>
    </section>
  );
}

const FORMER = "元職";

function DietSections({ assembly, members, data }: { assembly: Assembly; members: readonly MemberSummary[]; data: Dataset }) {
  const house = assembly.id === "diet-sangiin" ? "sangiin" : "shugiin";
  const rollcallCount = data.rollcalls.filter((r) => houseOf(r) === house).length;
  return (
    <section className="section entry" aria-label="さがす">
      <Link className="entry__link" to={`/members?assembly=${assembly.id}`}>
        {assembly.name}の議員一覧
        <span className="entry__sub">　名前・ふりがな・会派・選挙区でさがす</span>
      </Link>
      {rollcallCount > 0 && (
        <Link className="entry__link" to={`/rollcalls?house=${house}`}>
          本会議採決
          <span className="entry__sub">　{rollcallCount.toLocaleString("ja-JP")} 件</span>
        </Link>
      )}
      {house === "shugiin" && <p className="note">{SHUGIIN_VOTES_NOTE}所属会派の態度は「推定」として区別して示します。</p>}
      {/* /members の一覧は 200 名で折りたたむので（#340）、JS 無しで全員のページへ着ける道はここだけ */}
      <KeptDetails name="seats">
        <summary>選挙区ごとの氏名の一覧（元職を含む {members.length.toLocaleString("ja-JP")} 名）</summary>
        <dl className="assembly-seats">
          {groupByDistrict(members).map(({ district, members: seat }) => (
            <div key={district}>
              <dt>{district}</dt>
              <dd className="links">
                {seat.map((m) => (
                  <Link key={m.id} to={`/members/${m.id}`}>
                    {m.name}
                    {m.current === false && `（${FORMER}）`}
                  </Link>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </KeptDetails>
    </section>
  );
}

const districtAnchor = (district: string) => `district-${district}`;

function LocalSections({ assembly, members, sessions }: { assembly: Assembly; members: MemberSummary[]; sessions: readonly AssemblySession[] }) {
  const disclosure = disclosureFor(assembly.id);
  const seats = groupByDistrict(members);
  const rollcallCount = sessions.reduce((n, x) => n + x.rollcalls, 0);
  return (
    <>
      <section className="section entry" aria-label="さがす">
        {/* 0 件のときにリンクを出すと、空の一覧が「表決が無かった」と読める（#757） */}
        {rollcallCount > 0 && (
          <Link className="entry__link" to={`/assemblies/${assembly.id}/rollcalls`}>
            本会議表決
            <span className="entry__sub">　{rollcallCount.toLocaleString("ja-JP")} 件　議案名・議決日・各議員の表決</span>
          </Link>
        )}
        <Link className="entry__link" to={`/members?assembly=${assembly.id}`}>
          {assembly.name}の議員一覧
          <span className="entry__sub">　名前・ふりがな・会派・選挙区でさがす</span>
        </Link>
      </section>
      {disclosure && (
        <section className="section" aria-labelledby="assembly-disclosure-heading">
          <h2 id="assembly-disclosure-heading" className="section__title">
            個人別表決の公開状況
          </h2>
          <dl className="assembly-facts">
            <div className="assembly-facts__item">
              <dt>個人別表決</dt>
              <dd>
                {disclosure.status}
                {disclosure.statusNote && `（${disclosure.statusNote}）`}
              </dd>
            </div>
            <div className="assembly-facts__item">
              <dt>形式</dt>
              <dd>{disclosure.format}</dd>
            </div>
            <div className="assembly-facts__item">
              <dt>確認した会期・備考</dt>
              <dd>{disclosure.note}</dd>
            </div>
            <div className="assembly-facts__item">
              <dt>出典</dt>
              <dd>
                <a href={disclosure.sourceUrl} target="_blank" rel="noopener noreferrer">
                  確認したページ
                </a>
                {" ・ "}調査日 <span className="num">{formatDate(VOTE_DISCLOSURE.surveyedAt)}</span>
              </dd>
            </div>
          </dl>
        </section>
      )}

      <section className="section" aria-labelledby="assembly-members-heading">
        <h2 id="assembly-members-heading" className="section__title">
          選挙区ごとの議員
        </h2>
        {seats.length === 0 ? (
          <p className="note">取得前です。</p>
        ) : (
          <>
            <nav className="links" aria-label="選挙区">
              {seats.map(({ district }) => (
                <a key={district} href={`#${districtAnchor(district)}`}>
                  {district}
                </a>
              ))}
            </nav>
            {seats.map(({ district, members: seat }) => (
              <div key={district}>
                <h3 id={districtAnchor(district)} className="assembly-district">
                  {district}
                </h3>
                <ul className="assembly-members" aria-labelledby={districtAnchor(district)}>
                  {seat.map((m) => (
                    <li key={m.id} className="assembly-member">
                      <Link className="assembly-member__link" to={`/members/${m.id}`}>
                        <span className="assembly-member__kana">{m.kana}</span>
                        <span className="assembly-member__name">{m.name}</span>
                      </Link>
                      <span className="assembly-member__meta">{[m.group, m.current === false ? FORMER : undefined].filter(Boolean).join(" ・ ")}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </>
        )}
      </section>

      <section className="section" aria-labelledby="assembly-sessions-heading">
        <h2 id="assembly-sessions-heading" className="section__title">
          会期
        </h2>
        {sessions.length === 0 ? (
          <p className="note">会期の一覧は未取得です。</p>
        ) : (
          <div className="assemblies-table-wrap">
            <table className="assembly-sessions" aria-label="会期">
              <thead>
                <tr>
                  <th scope="col">会期</th>
                  <th scope="col">議決日</th>
                  <th scope="col">表決</th>
                  <th scope="col">出典</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td>{s.label}</td>
                    <td className="num">
                      <time dateTime={s.date}>{formatDate(s.date)}</time>
                    </td>
                    <td className="num">{s.rollcalls.toLocaleString("ja-JP")} 件</td>
                    <td>
                      <a href={s.sourceUrl} target="_blank" rel="noopener noreferrer">
                        表決結果（公式）
                      </a>
                      <span className="assemblies-status-note">取得 {formatDateTime(s.fetchedAt)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
