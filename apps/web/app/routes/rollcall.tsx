import { type ReactNode, useEffect, useId, useState } from "react";
import { type LoaderFunctionArgs, Link, type MetaArgs, type ShouldRevalidateFunctionArgs, useLoaderData, useSearchParams } from "react-router";
import { SourceLine, Stamp } from "../components";
import { SiteFooter } from "../components/SiteFooter";
import type { DatasetMeta, RollCall } from "../lib/data-contract";
import { distinctDistricts } from "../lib/by-district";
import { referralLabels } from "../lib/bill-referral";
import { defaultDataDir, readMeta, readRollCall, readRollCallOutcome, type RollCallBill, type RollCallOutcome, type RollCallWithDistricts, type VotedBill, type VoteWithDistrict, withDistricts } from "../lib/data-files";
import { kokkaiFetchedAt } from "../lib/fetched-at";
import { formatDate } from "../lib/format";
import { groupsBySize, HOUSE_NAME, houseOf, unlistedGroups, votesByGroup } from "../lib/rollcall";
import { seoMeta } from "../lib/seo";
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

/** 選挙区を選ぶとクエリだけが変わる。読み直しても同じデータなので、取りに行かない。 */
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs): boolean {
  return currentUrl.pathname !== nextUrl.pathname && defaultShouldRevalidate;
}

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

        {house === "shugiin" ? (
          <VotedBillsSection rollCall={rollCall} bills={outcome.votedBills ?? []} />
        ) : (
          <BillSection session={rollCall.session} billUrl={rollCall.billUrl} bill={outcome.bill} />
        )}

        {rollCall.votes.length > 0 && <DistrictSection votes={rollCall.votes} districts={districts} house={HOUSE_NAME[house]} />}

        {house === "shugiin" ? <SideSections votes={rollCall.votes} /> : <GroupSections rollCall={rollCall} />}

        <SourceLine sourceUrl={rollCall.sourceUrl} sourceName={SOURCE_NAME[house]} fetchedAt={fetchedAt ?? "未取得"} />
      </main>
      <SiteFooter />
    </>
  );
}

/** 会派ごと。groups[] に無い会派の票も落とさず、集計なしとして末尾に出す。 */
function GroupSections({ rollCall }: { rollCall: RollCallWithDistricts }) {
  const groups = groupsBySize(rollCall.groups);
  const votes = votesByGroup(rollCall.votes);
  const unlisted = unlistedGroups(rollCall.groups, rollCall.votes);
  if (groups.length === 0 && unlisted.length === 0) return <p className="rollcall-empty">個人別の票はありません。</p>;
  return (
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
  );
}

const SIDES = [
  ["賛成", "可とする議員"],
  ["反対", "否とする議員"],
] as const;

/** 衆議院の会議録と同じく、賛成と反対に分けて、載っている順に出す。 */
function SideSections({ votes }: { votes: VoteWithDistrict[] }) {
  return SIDES.map(([value, recorded]) => {
    const side = votes.filter((v) => v.value === value);
    return (
      <GroupSection key={value} id={`side-${value === "賛成" ? "yes" : "no"}`} name={value} votes={side}>
        {side.length}名 ・ 会議録の「{recorded}」
      </GroupSection>
    );
  });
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

/** 選んだ選挙区はクエリ（?district=）に持つ。議員ページから戻っても、共有しても、同じ選挙区が開く。 */
function DistrictSection({ votes, districts, house }: { votes: VoteWithDistrict[]; districts: string[]; house: string }) {
  const selectId = useId();
  const [params, setParams] = useSearchParams();
  // hydration はプリレンダーの DOM の selected を直さないので、描画には state を使い、マウント後に URL から同期する（/members と同じ）
  const [district, setDistrict] = useState("");
  const queried = params.get("district") ?? "";
  useEffect(() => setDistrict(districts.includes(queried) ? queried : ""), [queried, districts]);
  const found = district ? votes.filter((v) => v.district === district) : [];
  const unplaced = votes.filter((v) => !v.district).length;
  return (
    <section className="rollcall-district" aria-labelledby="district">
      <h2 id="district" className="rollcall-group-name">
        選挙区でさがす
      </h2>
      {districts.length === 0 ? (
        <p className="rollcall-district-note">この採決には、名簿と照合できた票が無いため、選挙区を載せていません。</p>
      ) : (
        <>
          <p className="rollcall-district-note">氏名の横は、採決の日の選挙区です（{house}の議員名簿による）。{unplaced > 0 && `${unplaced}名は、名簿と照合できず、選挙区を載せていません。`}</p>
          <label className="rollcall-district-field" htmlFor={selectId}>
            選挙区
            <select id={selectId} value={district} onChange={(e) => setParams(e.target.value ? { district: e.target.value } : {}, { replace: true, preventScrollReset: true })}>
              <option value="">選んでください</option>
              {districts.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
          <div role="status">{district && `${district}の議員 ${found.length}名`}</div>
          <VoteList votes={found} note={(v) => v.group} />
        </>
      )}
    </section>
  );
}

function VoteList({ votes, note }: { votes: VoteWithDistrict[]; note: (vote: VoteWithDistrict) => string | undefined }) {
  if (votes.length === 0) return null;
  return (
    <ul className="rollcall-votes">
      {votes.map((v, i) => (
        <li key={`${v.memberId || v.nameText}-${i}`} className="rollcall-vote">
          <Stamp value={v.value} />
          {v.memberId ? <Link to={`/members/${v.memberId}`}>{v.nameText}</Link> : <span>{v.nameText}</span>}
          {note(v) && <span className="rollcall-vote-note">{note(v)}</span>}
        </li>
      ))}
    </ul>
  );
}

function GroupSection({ id, name, votes, children }: { id: string; name: string; votes: VoteWithDistrict[]; children: ReactNode }) {
  return (
    <section className="rollcall-group" aria-labelledby={id}>
      <h2 id={id} className="rollcall-group-name">
        {name}
      </h2>
      <p className="rollcall-group-tally num">{children}</p>
      <VoteList votes={votes} note={(v) => v.district} />
    </section>
  );
}
