import { type LoaderFunctionArgs, Link, type MetaArgs, useLoaderData } from "react-router";
import { SourceLine, Stamp } from "../components";
import { SiteFooter } from "../components/SiteFooter";
import { DistrictSection, VoteLists, VoteSummary } from "../components/VoteSections";
import type { DatasetMeta, RollCall } from "../lib/data-contract";
import { distinctDistricts } from "../lib/by-district";
import { referralLabels } from "../lib/bill-referral";
import { defaultDataDir, readMeta, readRollCall, readRollCallOutcome, type RollCallBill, type RollCallOutcome, type RollCallWithDistricts, type VotedBill, type VoteWithDistrict, withDistricts } from "../lib/data-files";
import { kokkaiFetchedAt } from "../lib/fetched-at";
import { formatDate } from "../lib/format";
import { groupsBySize, HOUSE_NAME, houseOf, unlistedGroups } from "../lib/rollcall";
import { seoMeta } from "../lib/seo";
import { breakdown } from "../lib/vote-breakdown";
import "./rollcall.css";

// ssr:false では loader を持てるのは prerender するルートだけなので、routes.ts は
// data/rollcalls/index.json が在るときだけこのルートを登録する。だから引数の型は手で書く。

export type RollCallLoaderData = { rollCall: RollCallWithDistricts; districts: string[]; outcome: RollCallOutcome; meta: DatasetMeta | null };

export async function loader({ params }: LoaderFunctionArgs): Promise<RollCallLoaderData> {
  const dir = defaultDataDir();
  const [rollCall, meta] = await Promise.all([readRollCall(dir, params.session ?? "", params.id ?? ""), readMeta(dir)]);
  if (!rollCall) throw new Response("Not Found", { status: 404 });
  const [located, outcome] = await Promise.all([withDistricts(dir, rollCall), readRollCallOutcome(dir, rollCall)]);
  return { rollCall: located, districts: distinctDistricts(located.votes.map((v) => v.district)), outcome, meta };
}

export { shouldRevalidate } from "../lib/revalidate";

export function meta({ data }: MetaArgs<typeof loader>) {
  if (!data) return [{ title: "議員レコード" }];
  const { rollCall, outcome } = data;
  const house = HOUSE_NAME[houseOf(rollCall)];
  return seoMeta({
    // 議事日程の番号はその日の審議順で、案件を探す手がかりにならない。見出し（h1）は原文のまま
    title: `${rollCall.title.replace(/^日程第[０-９]+　/, "")} ・ ${house} ${formatDate(rollCall.date)} 採決の賛否`,
    // 検索結果で見えるのは先頭だけなので、結果と人数を先に書く
    description: `${formatDate(rollCall.date)} ${house}本会議${outcome.decision ? ` ${outcome.decision}` : "の記名投票"}。${tallyText(rollCall)}。第${rollCall.session}回国会の記名投票で、${rollCall.house === "shugiin" ? "会議録に載った議員ごとの賛否" : "全議員の賛否を会派ごと"}に、出典付きで並べます。`,
    // 前の URL で開いたページも、正規の URL はいまの id にする
    pathname: `/rollcalls/${rollCall.session}/${rollCall.id}`,
    type: "article",
    breadcrumb: { parent: { name: `第${rollCall.session}回国会の採決`, pathname: `/rollcalls/${rollCall.session}` }, name: rollCall.title },
  });
}

export default function RollCallRoute() {
  const { rollCall, districts, outcome, meta } = useLoaderData<typeof loader>();
  return <RollCallPage rollCall={rollCall} districts={districts} outcome={outcome} meta={meta} />;
}

const SOURCE_NAME = { sangiin: "参議院 本会議投票結果", shugiin: "国会会議録 衆議院本会議" } as const;

function tallyText(rc: Pick<RollCall, "house" | "totals">): string {
  const invalid = rc.house === "shugiin" ? rc.totals.total - rc.totals.yes - rc.totals.no : 0;
  return `賛成 ${rc.totals.yes} ・ 反対 ${rc.totals.no} ・ ${invalid > 0 ? `無効 ${invalid} ・ ` : ""}投票総数 ${rc.totals.total}`;
}

export function RollCallPage({ rollCall, districts, outcome, meta }: RollCallLoaderData) {
  const house = houseOf(rollCall);
  const fetchedAt = meta && (house === "shugiin" ? kokkaiFetchedAt(meta) : meta.fetchedAt);
  const view = breakdownOf(rollCall);
  const unlisted = house === "shugiin" ? [] : unlistedGroups(rollCall.groups, rollCall.votes);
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
            <span>{HOUSE_NAME[house]}本会議 ・ 記名投票</span>
          </p>
          <h1 className="rollcall-title">{rollCall.title}</h1>
          {outcome.decision && <p className="rollcall-result">{outcome.decision}</p>}
          <p className="rollcall-tally num">{tallyText(rollCall)}</p>
          {!outcome.decision && <p className="rollcall-note">議決の結果（可決・同意など）は、参議院の議案情報と照合できていないため載せていません。</p>}
          <p className="rollcall-note">
            {house === "shugiin"
              ? "会議録に氏名が載っていない議員は、理由（議長・欠席・棄権など）が書かれていないので、ここにも書いていません。会派も会議録の一覧に無いので、会派ごとには分けていません。"
              : "「投票なし」は欠席と棄権を区別しません（公式記録に理由は載りません）。"}
          </p>
        </header>

        {rollCall.votes.length > 0 && (
          <VoteSummary breakdown={view}>
            {outcome.groupStance && <GroupStance stance={outcome.groupStance} />}
            {unlisted.length > 0 && <p className="rollcall-summary-note">{unlisted.join("、")}は、公表された会派別の集計にありません。</p>}
          </VoteSummary>
        )}

        {house === "shugiin" ? (
          <VotedBillsSection rollCall={rollCall} bills={outcome.votedBills ?? []} />
        ) : (
          <BillSection session={rollCall.session} billUrl={rollCall.billUrl} bill={outcome.bill} />
        )}

        {rollCall.votes.length > 0 && <DistrictSection votes={rollCall.votes} districts={districts} house={HOUSE_NAME[house]} what="採決" mark={stampOf} note={(v) => v.group} />}

        {rollCall.votes.length === 0 ? (
          <p className="rollcall-empty">個人別の票はありません。</p>
        ) : (
          <VoteLists breakdown={view} mark={stampOf} note={(v) => v.district} describe={house === "shugiin" ? (s) => `会議録の「${RECORDED[s.name]}」` : undefined} />
        )}

        <SourceLine sourceUrl={rollCall.sourceUrl} sourceName={SOURCE_NAME[house]} fetchedAt={fetchedAt ?? "未取得"} />
      </main>
      <SiteFooter />
    </>
  );
}

const stampOf = (v: VoteWithDistrict) => <Stamp value={v.value} />;

const SIDES = (["賛成", "反対", "投票なし"] as const).map((value) => ({ mark: value, name: value, ranked: value !== "投票なし" }));
const RECORDED: Record<string, string> = { 賛成: "可とする議員", 反対: "否とする議員" };

/** 会派の順は人数の多い順。会議録には「投票なし」も会派も無いので、衆議院は賛成と反対だけになる。 */
function breakdownOf({ house, groups, votes }: RollCallWithDistricts) {
  const names = [...groupsBySize(groups).map((g) => g.group), ...unlistedGroups(groups, votes)];
  return breakdown(votes, (v) => SIDES.find((s) => s.name === v.value)!, names, house === "shugiin" ? SIDES.slice(0, 2) : SIDES);
}

/** 議案情報に載る会派の賛否。本人の票ではないので、推定の見た目で、票とは別に置く。 */
function GroupStance({ stance: { yes, no } }: { stance: NonNullable<RollCallOutcome["groupStance"]> }) {
  return (
    <div className="rollcall-stance">
      <h3>会派の態度（推定）</h3>
      <dl className="rollcall-bill-facts">
        {([["賛成会派", yes], ["反対会派", no]] as const).map(([label, names]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{names.join("、") || "記載なし"}</dd>
          </div>
        ))}
      </dl>
      <p>衆議院の議案情報に、会派ごとに書かれた賛否です。議員ひとりひとりの票ではないので、本人の賛否としては推定になります。本人の票は、下の一覧にあります。</p>
    </div>
  );
}

/** 議案ページの URL を持たない採決（ETL が議案情報を取り直していない回次）の行き先。人事案件と決議案も同じ一覧に載る。 */
function sangiinBillListUrl(session: number): string {
  return `https://www.sangiin.go.jp/japanese/joho1/kousei/gian/${session}/gian.htm`;
}

/** 一覧の行に並ぶ PDF。予算・決算・人事案件の行には無い。 */
const LISTED_DOCUMENTS: Partial<Record<RollCallBill["kind"], string>> = { 閣法: "議案要旨と提出法律案", 衆法: "議案要旨と提出法律案", 参法: "議案要旨と提出法律案", 条約: "議案要旨", 承認: "議案要旨" };

/** 衆議院の記名投票にかかった議案。予算は、特別会計などと合わせて 1 回で採決される。 */
function VotedBillsSection({ rollCall: { session, title }, bills }: { rollCall: Pick<RollCall, "session" | "title">; bills: VotedBill[] }) {
  return (
    <section className="rollcall-bill" aria-labelledby="bill">
      <h2 id="bill" className="rollcall-group-name">
        審議の記録
      </h2>
      {/外[一二三四五六七八九十]+[案件]$/.test(title) && <p className="rollcall-bill-bundle">複数の議案をまとめて 1 回で採決したものです。賛否は、まとめた全体に対するものです。</p>}
      {bills.map((bill) => (
        <div key={bill.sourceUrl} className="rollcall-voted-bill">
          {bill.title !== title && <h3>{bill.title}</h3>}
          <BillFacts bill={bill} />
          <ul className="rollcall-bill-links">
            <li>
              <a href={bill.sourceUrl} target="_blank" rel="noopener noreferrer">
                衆議院 議案情報（{bill.title === title ? "この議案" : bill.title}の経過）
              </a>
            </li>
          </ul>
        </div>
      ))}
      {bills.length === 0 && (
        <ul className="rollcall-bill-links">
          <li>
            <a href={`https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/kaiji${session}.htm`} target="_blank" rel="noopener noreferrer">
              衆議院 議案情報（第{session}回国会の一覧）
            </a>
          </li>
        </ul>
      )}
    </section>
  );
}

function BillFacts({ bill }: { bill: RollCallBill }) {
  return (
    <dl className="rollcall-bill-facts">
      {billFacts(bill).map(([label, text]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="num">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function BillSection({ session, billUrl, bill }: { session: number; billUrl: string | undefined; bill: RollCallBill | undefined }) {
  const documents = bill && LISTED_DOCUMENTS[bill.kind];
  return (
    <section className="rollcall-bill" aria-labelledby="bill">
      <h2 id="bill" className="rollcall-group-name">
        審議の記録
      </h2>
      {bill && <BillFacts bill={bill} />}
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
