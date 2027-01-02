import { Link, type MetaArgs } from "react-router";
import { CoverBrand } from "../components/CoverBrand";
import { SiteFooter } from "../components/SiteFooter";
import { ZipLookup } from "../components/ZipLookup";
import { localAssemblies } from "../lib/assemblies";
import { type Dataset, dataset as bundled, formatSessions, REPO_URL } from "../lib/dataset";
import { formatDateTime } from "../lib/format";
import { SHUGIIN_VOTES_NOTE } from "../lib/shugiin-votes-note";
import { HOUSE_NAME, houseOf } from "../lib/rollcall";
import { seoMeta, siteNameJsonLd } from "../lib/seo";
import "../styles/pages.css";
import { currentMembersOfHouse, membersByAssembly as bundledMembersByAssembly } from "../lib/members-by-assembly";
import type { MemberAssemblyCount } from "@seiji-kiroku/shared";

// リード文と meta description を兼ねる。
// 投票と発言を別の文にするのは、発言は委員会も収録するから（#242）。「本会議で」が 3 つの動詞に係ると発言まで本会議に限られて読める。
// 個人別の投票が公表されるのは本会議だけなので、投票には「本会議で」を残す。
// 地方議会も収録しているので、国会だけを指す文にしない（#358）。
const DESCRIPTION = "国会議員が本会議でどう投票したか、どの法案を出したか、本会議と委員会で何を発言したか。地方議会は議員ごとの表決を。公式記録だけを、そのまま並べます。評価はしません。";

export function meta({ location }: MetaArgs) {
  return [...seoMeta({ title: "国会と地方議会の議員の賛否・提出法案・発言", description: DESCRIPTION, pathname: location.pathname }), siteNameJsonLd()];
}

const RECENT_LIMIT = 4;
const PENDING = "［集計中］";

const countOrPending = (n: number) => (n > 0 ? n : PENDING);

// 議員は院ごとの現職数しか使わないので、members/index.json（gzip 40KB）ではなく ETL の集計 by-assembly.json（gzip 187B）を読む（#441）。
// data と membersByAssembly は、テストが人数を作れるように prop で差し替えられる。
export default function Home({ data = bundled, membersByAssembly = bundledMembersByAssembly }: { data?: Dataset; membersByAssembly?: readonly MemberAssemblyCount[] }) {
  const recent = [...data.rollcalls].sort((a, b) => b.date.localeCompare(a.date)).slice(0, RECENT_LIMIT);
  // 回次は meta.sessions ではなく採決から取る。召集されたばかりの国会には採決も採決一覧のページも無い（#1643）
  const latestSession = recent[0]?.session;
  // 現職だけを数える（#351）。元職を足すと参院が 307 名になり定数 248 を超え、/members の既定（現職のみ）とも食い違う。
  // 元職の収録は /coverage が書いている。
  const figures: { label: string; value: string | number }[] = [
    { label: "参議院議員", value: countOrPending(currentMembersOfHouse(membersByAssembly, "sangiin")) },
    { label: "衆議院議員", value: countOrPending(currentMembersOfHouse(membersByAssembly, "shugiin")) },
    { label: "本会議採決", value: countOrPending(data.rollcalls.length) },
    { label: "国会", value: (data.meta ? formatSessions(data.meta.sessions) : undefined) ?? PENDING },
    // assemblies/index.json の無い古いデータでは数えられない（#158）。0 議会は 0 と出す
    { label: "地方議会", value: data.assemblies ? localAssemblies(data.assemblies).length.toLocaleString("ja-JP") : PENDING },
  ];

  return (
    <>
      <main className="page">
        <header className="cover">
          <CoverBrand />
          <h1 className="cover__title">
            言ったことではなく、
            <br />
            やったことを。
          </h1>
          <p className="cover__lead">{DESCRIPTION}</p>
        </header>

        <section className="section entry" aria-label="さがす">
          <Link className="entry__link" to="/members">
            議員一覧
            <span className="entry__sub">　名前・ふりがなでさがす</span>
          </Link>
          {data.rollcalls.length > 0 && (
            <Link className="entry__link" to="/rollcalls">
              採決一覧
              <span className="entry__sub">　法案・質問主意書の件名、発言のさがし方</span>
            </Link>
          )}
          {/* クライアント専用。JS 無しでは /members へのリンク（#112） */}
          <ZipLookup assemblies={data.assemblies} />
          <Link className="entry__link" to="/assemblies">
            議会一覧
            <span className="entry__sub">　国会と地方議会、個人別表決の公開状況</span>
          </Link>
        </section>

        {latestSession !== undefined && (
          <section className="section" aria-labelledby="recent-heading">
            <h2 id="recent-heading" className="section__title">
              最近の本会議採決
            </h2>
            <ul className="list">
              {recent.map((rc) => (
                <li key={rc.id} className="list__item">
                  <Link to={`/rollcalls/${rc.session}/${rc.id}`}>{rc.title}</Link>
                  <div className="list__meta">
                    <b>{formatDateTime(rc.date)}</b>
                    {" ・ "}第{rc.session}回国会 {HOUSE_NAME[houseOf(rc)]}{" ・ "}
                    {rc.result}
                    {" ・ "}
                    {rc.totals.yes}–{rc.totals.no}
                  </div>
                </li>
              ))}
            </ul>
            <Link className="list__more" to={`/rollcalls/${latestSession}`}>
              第{latestSession}回国会の採決 {data.rollcalls.filter((r) => r.session === latestSession).length}件すべて
            </Link>
          </section>
        )}

        <section className="section" aria-labelledby="scale-heading">
          <h2 id="scale-heading" className="section__title">
            このサイトにあるもの
          </h2>
          <div className="figures">
            {figures.map(({ label, value }) => (
              <div key={label} className="figure">
                <div className="figure__num">{value}</div>
                <div className="figure__label">{label}</div>
              </div>
            ))}
          </div>
          <p className="note">{SHUGIIN_VOTES_NOTE}ほかの採決は、議員ページで、所属会派の態度を「推定」として分けて示します。</p>
        </section>

        <section className="section" aria-labelledby="sources-heading">
          <h2 id="sources-heading" className="section__title">
            出典と更新
          </h2>
          {data.meta ? (
            <div className="rows">
              {data.meta.sources.map((s) => (
                <div key={s.url} className="row">
                  <a href={s.url} rel="noreferrer">
                    {s.name}
                  </a>
                  <span>{formatDateTime(s.fetchedAt)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="note">取得前です。</p>
          )}
          <div className="links">
            <Link to="/about">このデータについて</Link>
            <a href={REPO_URL} rel="noreferrer">
              ソースコード
            </a>
            <Link to="/terms#funding">支援する</Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
