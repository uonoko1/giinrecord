import type { ReactNode } from "react";
import { type LoaderFunctionArgs, Link, type MetaArgs, useLoaderData } from "react-router";
import { SourceLine, Stamp } from "../components";
import { SiteFooter } from "../components/SiteFooter";
import type { DatasetMeta, RollCall } from "../lib/data-contract";
import { defaultDataDir, readMeta, readRollCall } from "../lib/data-files";
import { formatDate } from "../lib/format";
import { groupsBySize, unlistedGroups, votesByGroup } from "../lib/rollcall";
import { seoMeta } from "../lib/seo";
import "./rollcall.css";

/* ---------- data (build time only; ssr:false + prerender) ----------
 * routes.ts registers this route only when data/rollcalls/index.json exists (a `loader`
 * under ssr:false is valid only on prerendered routes), so argument types are declared by hand. */

type Vote = RollCall["votes"][number];

export type RollCallLoaderData = { rollCall: RollCall; meta: DatasetMeta | null };

export async function loader({ params }: LoaderFunctionArgs): Promise<RollCallLoaderData> {
  const dir = defaultDataDir();
  const [rollCall, meta] = await Promise.all([readRollCall(dir, params.session ?? "", params.id ?? ""), readMeta(dir)]);
  if (!rollCall) throw new Response("Not Found", { status: 404 });
  return { rollCall, meta };
}

export function meta({ data }: MetaArgs<typeof loader>) {
  if (!data) return [{ title: "議員レコード" }];
  const { rollCall } = data;
  return seoMeta({
    // 議事日程の番号はその日の審議順で、案件を探す手がかりにならない。見出し（h1）は原文のまま
    title: `${rollCall.title.replace(/^日程第[０-９]+　/, "")} ・ 参議院 ${formatDate(rollCall.date)} 採決の賛否`,
    description: `${formatDate(rollCall.date)} 第${rollCall.session}回国会 参議院本会議の記名投票。${tallyText(rollCall)}。全議員の賛否を会派ごとに、出典付きで並べます。`,
    // 前の URL で開いたページも、正規の URL はいまの id にする
    pathname: `/rollcalls/${rollCall.session}/${rollCall.id}`,
    type: "article",
  });
}

export default function RollCallRoute() {
  const { rollCall, meta } = useLoaderData<typeof loader>();
  return <RollCallPage rollCall={rollCall} meta={meta} />;
}

/* ---------- page ---------- */

const SOURCE_NAME = "参議院 本会議投票結果";

function tallyText(rc: RollCall): string {
  return `賛成 ${rc.totals.yes} ・ 反対 ${rc.totals.no} ・ 投票総数 ${rc.totals.total}`;
}

export function RollCallPage({ rollCall, meta }: { rollCall: RollCall; meta: DatasetMeta | null }) {
  const groups = groupsBySize(rollCall.groups);
  const votes = votesByGroup(rollCall.votes);
  // groups[] に無い会派の票は黙って落とさず、集計なしとして末尾に出す（記録にあるものはすべて見せる）
  const unlisted = unlistedGroups(rollCall.groups, rollCall.votes);
  return (
    <>
      <main className="rollcall">
        <header className="rollcall-cover">
          <div className="rollcall-cover-top">
            <Link to="/">← 議員レコード</Link>
            <Link to={`/rollcalls/${rollCall.session}`}>第{rollCall.session}回国会の採決</Link>
          </div>
          <p className="rollcall-date">
            <time className="num" dateTime={rollCall.date}>
              {formatDate(rollCall.date)}
            </time>
            <span>参議院本会議 ・ 記名投票</span>
          </p>
          <h1 className="rollcall-title">{rollCall.title}</h1>
          <p className="rollcall-tally num">{tallyText(rollCall)}</p>
          <p className="rollcall-note">「投票なし」は欠席と棄権を区別しません（公式記録に理由は載りません）。</p>
        </header>

        {groups.length === 0 && unlisted.length === 0 ? (
          <p className="rollcall-empty">個人別の票はありません。</p>
        ) : (
          <>
            {groups.map((g, gi) => (
              <GroupSection key={g.group} id={`group-${gi}`} name={g.group} votes={votes.get(g.group) ?? []}>
                {g.size}名 ・ 賛成 {g.yes} ・ 反対 {g.no}
              </GroupSection>
            ))}
            {unlisted.map((name, ui) => (
              <GroupSection key={name} id={`group-unlisted-${ui}`} name={name} votes={votes.get(name) ?? []}>
                {votes.get(name)?.length ?? 0}名 ・ 会派別の集計は公表記録にありません
              </GroupSection>
            ))}
          </>
        )}

        <SourceLine sourceUrl={rollCall.sourceUrl} sourceName={SOURCE_NAME} fetchedAt={meta?.fetchedAt ?? "未取得"} />
      </main>
      <SiteFooter />
    </>
  );
}

function GroupSection({ id, name, votes, children }: { id: string; name: string; votes: Vote[]; children: ReactNode }) {
  return (
    <section className="rollcall-group" aria-labelledby={id}>
      <h2 id={id} className="rollcall-group-name">
        {name}
      </h2>
      <p className="rollcall-group-tally num">{children}</p>
      <ul className="rollcall-votes">
        {votes.map((v, i) => (
          <li key={`${v.memberId || v.nameText}-${i}`} className="rollcall-vote">
            <Stamp value={v.value} />
            {v.memberId ? <Link to={`/members/${v.memberId}`}>{v.nameText}</Link> : <span>{v.nameText}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
