import { type LoaderFunctionArgs, Link, type MetaArgs, useLoaderData } from "react-router";
import { SourceLine } from "../components";
import { NominationLinks } from "../components/NominationLinks";
import { SiteFooter } from "../components/SiteFooter";
import { DistrictSection, VoteSection } from "../components/VoteSections";
import { distinctDistricts } from "../lib/by-district";
import type { DatasetMeta } from "../lib/data-contract";
import { defaultDataDir, readMeta, readNominations, withDistricts } from "../lib/data-files";
import { kokkaiFetchedAt } from "../lib/fetched-at";
import { formatDate } from "../lib/format";
import { ballotText, invalidNote, NOT_A_NOMINEE, nominationPath, nominationSummary, type NominationSummary, type NominationWithDistricts } from "../lib/nominations";
import { HOUSE_NAME } from "../lib/rollcall";
import { seoMeta } from "../lib/seo";
import "./rollcall.css";

export { shouldRevalidate } from "../lib/revalidate";

export type NominationLoaderData = { nomination: NominationWithDistricts; districts: string[]; sameDay: NominationSummary[]; meta: DatasetMeta | null };

export async function loader({ params }: LoaderFunctionArgs): Promise<NominationLoaderData> {
  const dir = defaultDataDir();
  const [all, meta] = await Promise.all([readNominations(dir), readMeta(dir)]);
  const found = all.find((n) => n.id === params.id);
  if (!found) throw new Response("Not Found", { status: 404 });
  const nomination = await withDistricts(dir, found);
  const sameDay = all.filter((n) => n.date === found.date && n.id !== found.id).map(nominationSummary);
  return { nomination, districts: distinctDistricts(nomination.votes.map((v) => v.district)), sameDay, meta };
}

export function meta({ data }: MetaArgs<typeof loader>) {
  if (!data) return [{ title: "議員レコード" }];
  const { nomination } = data;
  const day = `${HOUSE_NAME[nomination.house]} ${formatDate(nomination.date)}`;
  return seoMeta({
    title: `${nomination.title} ・ ${day} 議員ごとの投票先`,
    description: `${day} ${nomination.title}。${nomination.tallies.map((t) => `${t.ballot} ${t.count}`).join(" ・ ")} ・ 投票総数 ${nomination.total}。どの議員がだれに投票したかを、出典付きで並べます。`,
    pathname: nominationPath(nomination),
    type: "article",
    breadcrumb: { parent: { name: "本会議採決", pathname: "/rollcalls" }, name: nomination.title },
  });
}

export default function NominationRoute() {
  const { nomination, districts, sameDay, meta } = useLoaderData<typeof loader>();
  return <NominationPage nomination={nomination} districts={districts} sameDay={sameDay} meta={meta} />;
}

const SOURCE_NAME = { sangiin: "参議院 本会議投票結果（PDF）", shugiin: "国会会議録 衆議院本会議" } as const;

export function NominationPage({ nomination, districts, sameDay, meta }: NominationLoaderData) {
  const { house, session, date, title, total, tallies, votes, outcomeText, sourceUrl } = nomination;
  const fetchedAt = meta && (house === "shugiin" ? kokkaiFetchedAt(meta) : meta.fetchedAt);
  return (
    <>
      <main className="rollcall nomination">
        <header className="rollcall-cover">
          <div className="rollcall-cover-top">
            <Link to="/">← 議員レコード</Link>
            <Link to="/rollcalls">本会議採決の一覧</Link>
          </div>
          <p className="rollcall-date">
            <time className="num" dateTime={date}>
              {formatDate(date)}
            </time>
            <span>
              {HOUSE_NAME[house]}本会議 ・ 第{session}回国会
            </span>
          </p>
          <h1 className="rollcall-title">{title}</h1>
          <p className="rollcall-tally num">投票総数 {total}</p>
          {outcomeText && <p className="rollcall-note">{house === "shugiin" ? "会議録" : "投票結果"}の記述：「{outcomeText}」</p>}
          <p className="rollcall-note">
            賛成か反対かではなく、だれの氏名を書いて投票したかの記録です。「無効」「白票」は{house === "shugiin" ? "会議録" : "投票結果"}の区分のままです。氏名が載っていない議員は、理由が書かれていないので、ここにも書いていません。
            {house === "shugiin" && "会派も会議録の一覧に無いので、書いていません。"}
          </p>
        </header>

        <section className="rollcall-bill" aria-labelledby="tally">
          <h2 id="tally" className="rollcall-group-name">
            票数
          </h2>
          <dl className="rollcall-bill-facts nomination-tally">
            {tallies.map((t, i) => (
              <div key={t.ballot}>
                <dt>
                  <a href={`#ballot-${i}`}>{t.ballot}</a>
                </dt>
                <dd className="num">{t.count}</dd>
              </div>
            ))}
          </dl>
        </section>

        <DistrictSection votes={votes} districts={districts} house={HOUSE_NAME[house]} what="投票" note={(v) => ballotText(v.ballot)} />

        {tallies.map((t, i) => (
          <VoteSection key={t.ballot} id={`ballot-${i}`} name={t.ballot} votes={votes.filter((v) => v.ballot === t.ballot)} note={(v) => [v.group, v.district].filter(Boolean).join(" ・ ")}>
            {t.count}票{t.ballot === "無効" && invalidNote(nomination) && ` ・ ${invalidNote(nomination)}`}{!NOT_A_NOMINEE.has(t.ballot) && " ・ この人に投票した議員"}
          </VoteSection>
        ))}

        {sameDay.length > 0 && (
          <section className="rollcall-bill" aria-labelledby="same-day">
            <h2 id="same-day" className="rollcall-group-name">
              同じ日の投票
            </h2>
            <NominationLinks nominations={sameDay} />
          </section>
        )}

        <SourceLine sourceUrl={sourceUrl} sourceName={SOURCE_NAME[house]} fetchedAt={fetchedAt ?? "未取得"} />
      </main>
      <SiteFooter />
    </>
  );
}
