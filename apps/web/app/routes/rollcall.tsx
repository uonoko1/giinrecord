import type { ReactNode } from "react";
import { type LoaderFunctionArgs, Link, type MetaArgs, useLoaderData } from "react-router";
import { SourceLine, Stamp } from "../components";
import { SiteFooter } from "../components/SiteFooter";
import type { DatasetMeta, RollCall } from "../lib/data-contract";
import { referralLabels } from "../lib/bill-referral";
import { defaultDataDir, readMeta, readRollCall, readRollCallOutcome, type RollCallBill, type RollCallOutcome } from "../lib/data-files";
import { formatDate } from "../lib/format";
import { groupsBySize, unlistedGroups, votesByGroup } from "../lib/rollcall";
import { seoMeta } from "../lib/seo";
import "./rollcall.css";

// ssr:false では loader を持てるのは prerender するルートだけなので、routes.ts は
// data/rollcalls/index.json が在るときだけこのルートを登録する。だから引数の型は手で書く。

export type RollCallLoaderData = { rollCall: RollCall; outcome: RollCallOutcome; meta: DatasetMeta | null };

export async function loader({ params }: LoaderFunctionArgs): Promise<RollCallLoaderData> {
  const dir = defaultDataDir();
  const [rollCall, meta] = await Promise.all([readRollCall(dir, params.session ?? "", params.id ?? ""), readMeta(dir)]);
  if (!rollCall) throw new Response("Not Found", { status: 404 });
  return { rollCall, outcome: await readRollCallOutcome(dir, rollCall), meta };
}

export function meta({ data }: MetaArgs<typeof loader>) {
  if (!data) return [{ title: "議員レコード" }];
  const { rollCall, outcome } = data;
  return seoMeta({
    // 議事日程の番号はその日の審議順で、案件を探す手がかりにならない。見出し（h1）は原文のまま
    title: `${rollCall.title.replace(/^日程第[０-９]+　/, "")} ・ 参議院 ${formatDate(rollCall.date)} 採決の賛否`,
    // 検索結果で見えるのは先頭だけなので、結果と人数を先に書く
    description: `${formatDate(rollCall.date)} 参議院本会議${outcome.decision ? ` ${outcome.decision}` : "の記名投票"}。${tallyText(rollCall)}。第${rollCall.session}回国会の記名投票で、全議員の賛否を会派ごとに、出典付きで並べます。`,
    // 前の URL で開いたページも、正規の URL はいまの id にする
    pathname: `/rollcalls/${rollCall.session}/${rollCall.id}`,
    type: "article",
    breadcrumb: { parent: { name: `第${rollCall.session}回国会の採決`, pathname: `/rollcalls/${rollCall.session}` }, name: rollCall.title },
  });
}

export default function RollCallRoute() {
  const { rollCall, outcome, meta } = useLoaderData<typeof loader>();
  return <RollCallPage rollCall={rollCall} outcome={outcome} meta={meta} />;
}

const SOURCE_NAME = "参議院 本会議投票結果";

function tallyText(rc: RollCall): string {
  return `賛成 ${rc.totals.yes} ・ 反対 ${rc.totals.no} ・ 投票総数 ${rc.totals.total}`;
}

export function RollCallPage({ rollCall, outcome, meta }: RollCallLoaderData) {
  const groups = groupsBySize(rollCall.groups);
  const votes = votesByGroup(rollCall.votes);
  // groups[] に無い会派の票も落とさず、集計なしとして末尾に出す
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
          {outcome.decision && <p className="rollcall-result">{outcome.decision}</p>}
          <p className="rollcall-tally num">{tallyText(rollCall)}</p>
          {!outcome.decision && <p className="rollcall-note">議決の結果（可決・同意など）は、参議院の議案情報と照合できていないため載せていません。</p>}
          <p className="rollcall-note">「投票なし」は欠席と棄権を区別しません（公式記録に理由は載りません）。</p>
        </header>

        <BillSection session={rollCall.session} billUrl={rollCall.billUrl} bill={outcome.bill} />

        {groups.length === 0 && unlisted.length === 0 ? (
          <p className="rollcall-empty">個人別の票はありません。</p>
        ) : (
          <>
            {groups.map((g, gi) => (
              <GroupSection key={g.group} id={`group-${gi}`} name={g.group} votes={votes.get(g.group) ?? []}>
                {g.size}名 ・ 賛成 {g.yes} ・ 反対 {g.no}
              </GroupSection>
            ))}
            {unlisted.map((name, ui) => {
              const groupVotes = votes.get(name) ?? [];
              return (
                <GroupSection key={name} id={`group-unlisted-${ui}`} name={name} votes={groupVotes}>
                  {groupVotes.length}名 ・ 会派別の集計は公表記録にありません
                </GroupSection>
              );
            })}
          </>
        )}

        <SourceLine sourceUrl={rollCall.sourceUrl} sourceName={SOURCE_NAME} fetchedAt={meta?.fetchedAt ?? "未取得"} />
      </main>
      <SiteFooter />
    </>
  );
}

/** 議案ページの URL を持たない採決（ETL が議案情報を取り直していない回次）の行き先。人事案件と決議案も同じ一覧に載る。 */
function sangiinBillListUrl(session: number): string {
  return `https://www.sangiin.go.jp/japanese/joho1/kousei/gian/${session}/gian.htm`;
}

/** 一覧の行に並ぶ PDF。予算・決算・人事案件の行には無い。 */
const LISTED_DOCUMENTS: Partial<Record<RollCallBill["kind"], string>> = { 閣法: "議案要旨と提出法律案", 衆法: "議案要旨と提出法律案", 参法: "議案要旨と提出法律案", 条約: "議案要旨", 承認: "議案要旨" };

function BillSection({ session, billUrl, bill }: { session: number; billUrl: string | undefined; bill: RollCallBill | undefined }) {
  const documents = bill && LISTED_DOCUMENTS[bill.kind];
  return (
    <section className="rollcall-bill" aria-labelledby="bill">
      <h2 id="bill" className="rollcall-group-name">
        審議の記録
      </h2>
      {bill && (
        <dl className="rollcall-bill-facts">
          {billFacts(bill).map(([label, text]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="num">{text}</dd>
            </div>
          ))}
        </dl>
      )}
      <ul className="rollcall-bill-links">
        <li>
          <a href={billUrl ?? sangiinBillListUrl(session)} target="_blank" rel="noopener noreferrer">
            参議院 議案情報（{billUrl ? "この件のページ" : `第${session}回国会の一覧`}）
          </a>
          {documents && <span>{billUrl ? `経過と、${documents}があります。` : `この件名の行に、${documents}の PDF があります。`}</span>}
        </li>
        {bill && (
          <li>
            <a href={bill.sourceUrl} target="_blank" rel="noopener noreferrer">
              衆議院 議案情報（この議案の経過）
            </a>
          </li>
        )}
      </ul>
    </section>
  );
}

function billFacts({ session, kind, kindText, number, submitterText, referral, result, status }: RollCallBill): [label: string, text: string][] {
  const committees = referralLabels(referral);
  const houses = [result?.shugiin && `衆議院 ${result.shugiin}`, result?.sangiin && `参議院 ${result.sangiin}`].filter(Boolean);
  const rows: [string, string | undefined][] = [
    ["提出", [`第${session}回国会`, `${kindText ?? kind}${number === undefined ? "" : ` 第${number}号`}`, submitterText].filter(Boolean).join(" ・ ")],
    ["付託委員会", committees.join(" ／ ")],
    ["両院の結果", houses.join(" ・ ")],
    ["審議状況", status],
    ["公布", result?.promulgated && [formatDate(result.promulgated), result.lawNumber && `法律番号 ${result.lawNumber}`].filter(Boolean).join(" ・ ")],
  ];
  return rows.filter((row): row is [string, string] => Boolean(row[1]));
}

function GroupSection({ id, name, votes, children }: { id: string; name: string; votes: RollCall["votes"]; children: ReactNode }) {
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
