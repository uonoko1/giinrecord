import type { ReactNode } from "react";
import { Link, type MetaArgs, useLoaderData } from "react-router";
import { CoverBrand } from "../components/CoverBrand";
import { SiteFooter } from "../components/SiteFooter";
import { assemblyPath, bundledSessions } from "../lib/assemblies";
import { billsBySession as bundledBillsBySession } from "../lib/bills";
import { buildCoverage, countedSpeechSessions, type Coverage, type DietCoverage, formatLocalSessionRange, formatSessionRange, hasSessionGaps, type LinkedRecordCounts, type LocalCoverage, rosterlessSessions, rosterScope, sangiinUnlinkedVotes, type SangiinVoteLinkStats, type SessionRange, sessionRange, shugiinBillNameCoverage, type ShugiinBillNameStats, shugiinQuestionCoverage, shugiinSpeechSessions, speechCoverage, type UnmatchedSpeechStats, unmatchedSpeechCoverage } from "../lib/coverage";
import type { BillSessionCount, MemberAssemblyCount } from "@seiji-kiroku/shared";
import type { AssemblySession, LocalAssemblyMeta } from "../lib/data-contract";
import { countMismatchSummary } from "../lib/count-mismatch";
import { lossyNameSummary } from "../lib/lossy-name";
import { SEATS_CHANGED_FLAG, sessionRosterCoverageSummary } from "../lib/session-roster-coverage";
import { defaultDataDir, readLinkedRecordCounts, readLocalAssemblyMetas, readSangiinVoteLinkStats, readShugiinBillNameStats, readUnmatchedSpeechStats } from "../lib/data-files";
import { type Dataset, dataset as bundled } from "../lib/dataset";
import { membersByAssembly as bundledMembersByAssembly } from "../lib/members-by-assembly";
import { formatDate, formatDateTime } from "../lib/format";
import { seoMeta } from "../lib/seo";
import "../styles/pages.css";
import "./assemblies.css";

const DESCRIPTION = "このサイトに入っている議会・回次・会期と、採決件数・議員数・取得元。すべてデータセットから数えた件数です。";

// 議案の氏名・紐づけ件数・地方の meta.json は配信されないので、ビルド時（prerender）に Node で数えて渡す。
export type CoverageLoaderData = {
  shugiinBillNames: ShugiinBillNameStats | null;
  sangiinVotes: SangiinVoteLinkStats | null;
  unmatchedSpeeches: UnmatchedSpeechStats | null;
  linked: LinkedCounts;
  /** null は「読めていない」。空配列（「読んだが 0 議会」）とは別の事実 */
  localMetas: LocalAssemblyMeta[] | null;
};

export async function loader(): Promise<CoverageLoaderData> {
  const dataDir = defaultDataDir();
  return {
    shugiinBillNames: await readShugiinBillNameStats(dataDir),
    sangiinVotes: await readSangiinVoteLinkStats(dataDir),
    unmatchedSpeeches: await readUnmatchedSpeechStats(dataDir),
    linked: await readLinkedRecordCounts(dataDir),
    localMetas: await readLocalAssemblyMetas(dataDir),
  };
}

export function meta({ location }: MetaArgs) {
  return seoMeta({ title: "収録範囲", description: DESCRIPTION, pathname: location.pathname });
}

const n = (v: number) => v.toLocaleString("ja-JP");

const KIND_LABEL = { national: "国会", prefectural: "都道府県議会", municipal: "政令指定都市議会" } as const;
const HOUSE_LABEL = { sangiin: "参議院", shugiin: "衆議院" } as const;

type LinkedCounts = { sangiin: LinkedRecordCounts | null; shugiin: LinkedRecordCounts | null };

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

function AssemblyHeading({ assemblyId, name }: { assemblyId: string; name: string }) {
  return (
    <h3 className="coverage-assembly__name">
      <Link to={assemblyPath(assemblyId)}>{name}</Link>
    </h3>
  );
}

const sum = <T,>(xs: readonly T[], f: (x: T) => number) => xs.reduce((acc, x) => acc + f(x), 0);

/** 地方議会の meta.json ごとの要約。要約の無い議会は落とし、名前は収録範囲の議会名で引く */
function summarizeLocal<S>(local: LocalCoverage[], metas: LocalAssemblyMeta[], summarize: (m: LocalAssemblyMeta) => S | null) {
  const nameOf = new Map(local.map((a) => [a.assemblyId, a.name]));
  return metas.flatMap((meta) => {
    const summary = summarize(meta);
    return summary === null ? [] : [{ meta, name: nameOf.get(meta.assemblyId) ?? meta.assemblyId, summary }];
  });
}

export default function CoverageRoute() {
  const { shugiinBillNames, sangiinVotes, unmatchedSpeeches, linked, localMetas } = useLoaderData<typeof loader>();
  return <CoveragePage shugiinBillNames={shugiinBillNames} sangiinVotes={sangiinVotes} unmatchedSpeeches={unmatchedSpeeches} linked={linked} localMetas={localMetas} />;
}

/** どの議会のどこまでが入っているか。数値はすべてデータを数えた値で、評価・解釈は書かない */
export function CoveragePage({
  data = bundled,
  sessions = bundledSessions(),
  billsBySession = bundledBillsBySession,
  membersByAssembly = bundledMembersByAssembly,
  shugiinBillNames = null,
  sangiinVotes = null,
  unmatchedSpeeches = null,
  linked = { sangiin: null, shugiin: null },
  localMetas = null,
}: {
  data?: Dataset;
  sessions?: ReadonlyMap<string, AssemblySession[]>;
  billsBySession?: readonly BillSessionCount[];
  membersByAssembly?: readonly MemberAssemblyCount[];
  shugiinBillNames?: ShugiinBillNameStats | null;
  sangiinVotes?: SangiinVoteLinkStats | null;
  unmatchedSpeeches?: UnmatchedSpeechStats | null;
  linked?: LinkedCounts;
  localMetas?: LocalAssemblyMeta[] | null;
}) {
  const coverage = buildCoverage(data, sessions, billsBySession, membersByAssembly);
  return (
    <>
      <main className="page assemblies">
        <header className="cover">
          <CoverBrand to="/" />
          <h1 className="cover__title">収録範囲</h1>
          <p className="cover__lead">{DESCRIPTION}</p>
          {data.meta && <p className="note">取得 {formatDateTime(data.meta.fetchedAt)}</p>}
        </header>

        <TotalsSection coverage={coverage} />
        <DietSection diet={coverage.diet} metaSessions={coverage.metaSessions} />
        <LocalSection local={coverage.local} />
        <UnreadableSection local={coverage.local} metas={localMetas} />
        <LossyNameSection local={coverage.local} metas={localMetas} />
        <CountMismatchSection local={coverage.local} metas={localMetas} />
        <SessionRosterCoverageSection local={coverage.local} metas={localMetas} />

        <SpeechSection data={data} unmatchedSpeeches={unmatchedSpeeches} linked={linked} />
        <RosterlessSection meta={data.meta} votes={sangiinVotes} />
        <ShugiinRosterSection data={data} billNames={shugiinBillNames} linked={linked.shugiin} />

        <section className="section" aria-labelledby="coverage-not-recorded-heading">
          <h2 id="coverage-not-recorded-heading" className="section__title">
            記録にないこと
          </h2>
          <p className="card__body">
            一次資料に無いもの（参議院の議員立法の共同発議者・賛成者名、「投票なし」が欠席か棄権かの区別、委員会での採決など）は、このサイトにもありません。一覧は
            <Link to="/about#none-heading">このデータについて「記録にないこと」</Link>
            にあります。
          </p>
        </section>

        <section className="section">
          <div className="links">
            <Link to="/assemblies">議会一覧</Link>
            <Link to="/about">このデータについて</Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

function TotalsSection({ coverage }: { coverage: Coverage }) {
  const { totals } = coverage;
  return (
    <section className="section" aria-labelledby="coverage-totals-heading">
      <h2 id="coverage-totals-heading" className="section__title">
        合計
      </h2>
      <div className="figures coverage-totals">
        <div className="figure">
          <span className="figure__num">{n(totals.assemblies)}</span>
          <span className="figure__label">議会</span>
        </div>
        <div className="figure">
          <span className="figure__num">{n(totals.dietMembers + totals.localMembers)}</span>
          <span className="figure__label">議員</span>
        </div>
        <div className="figure">
          <span className="figure__num">{n(totals.dietRollcalls + totals.localRollcalls)}</span>
          <span className="figure__label">採決・表決</span>
        </div>
        <div className="figure">
          <span className="figure__num">{n(totals.bills)}</span>
          <span className="figure__label">議案</span>
        </div>
      </div>
    </section>
  );
}

/** 回次の範囲。範囲内に行の無い回次（歯抜け）があれば実数を添え、連続収録と読ませない */
function SessionRangeCell({ range, unit }: { range: SessionRange | null; unit: string }) {
  const text = formatSessionRange(range);
  if (!text || !range) return <>—</>;
  return (
    <>
      {text}
      {hasSessionGaps(range) && <span className="assemblies-status-note">うち{unit}のある回次 {n(range.count)}</span>}
    </>
  );
}

/**
 * 衆院の記録が議員ページに紐づく範囲。根は 1 つ（衆院の名簿は「現在」の 1 時点しかない）。
 * 参院を「制約が無い」とは書かない: 参院も最古の名簿より前は同じで、それは RosterlessSection が書いている。
 * 件数は members/index.json の counts の合計で、代理値の主張はしない。
 * robots.txt・利用規約・WARP の話は利用者向けの情報ではないので書かない（docs/research/shugiin-tenure-sessions.md 7 節）。
 */
function ShugiinRosterSection({ data, billNames, linked }: { data: Dataset; billNames: ShugiinBillNameStats | null; linked: LinkedRecordCounts | null }) {
  const scope = rosterScope(data.meta);
  const bills = shugiinBillNameCoverage(billNames);
  const questions = shugiinQuestionCoverage(data.meta);
  const questionsFetched = formatSessionRange(questions?.fetched ?? null);
  const sangiinRoster = formatSessionRange(scope.sangiin);
  const shugiinSessions = sessionRange(shugiinSpeechSessions(data.meta));
  if (!scope.shugiin && !bills) return null;
  return (
    <section className="section" aria-labelledby="coverage-shugiin-roster-heading">
      <h2 id="coverage-shugiin-roster-heading" className="section__title">
        衆議院の記録が議員ページに紐づく範囲
      </h2>
      <p className="card__body">
        議員名簿が公開されている範囲は院によって違います。衆議院が公開している議員名簿は
        <strong>「現在」の 1 時点だけで、回次ごとの名簿はありません</strong>。
        {scope.shugiin && (
          <>
            {" "}
            このサイトが持っている衆議院の名簿も
            <ExternalLink href={scope.shugiin.url}>
              議員一覧
            </ExternalLink>
            の <span className="num">{formatDate(scope.shugiin.asOf)}</span> 現在の 1 枚です。
            {shugiinSessions && shugiinSessions.count > 1 && (
              <>
                {" "}
                過ぎた回次については、その回次が最新だった間に取得した名簿の記載を残していて、照合に使えるのは{" "}
                <span className="num">{formatSessionRange(shugiinSessions)}</span>です。
              </>
            )}
            {" "}
            名簿から外れた人は「元職」として残し、議員だった間の記録を出します。外れた理由と日は名簿に書かれていないので、
            ほかの一次資料で確かめられた人にだけ書きます。
          </>
        )}
        {sangiinRoster && scope.sangiin && (
          <>
            {" "}
            参議院は回次ごとの名簿があり、このサイトが持っているのは <span className="num">{sangiinRoster}</span>（
            <span className="num">{n(scope.sangiin.count)}</span> 回次）のぶんです。
            <strong>それより前の回次に名簿が無いことは参議院も同じ</strong>で、上の「議員ページに紐づかない回次」に書いています。
          </>
        )}
      </p>
      <p className="card__body">
        名簿のある範囲の外では、議案の提出者・賛成者、質問主意書の提出者、会議録の発言者は、
        <strong>氏名がこの名簿と一致しても、その人本人であることを一次資料から確認できません</strong>。
        氏名だけを手がかりに議員に紐づけることはしていません（同姓同名の別人を 1 人にしないため）。
      </p>
      <p className="card__body">
        回次ごとの名簿にあたるものが<strong>衆議院のサイト以外にもないか</strong>を調べました。
        <strong>国会会議録</strong>には発言者の会派が記録されていますが、記録されるのは発言した人だけで、
        その回次に議員だった人の一覧にはなりません。<strong>総選挙の結果</strong>（総務省）には当選した人の氏名がありますが、
        投票用紙に書く通称で記載されており、議員名簿の氏名とは別の表記です。比例代表の当選者は、
        資料の形の都合で当選・落選の別を機械的に読み取れません。<strong>官報</strong>は、
        発行から 90 日を過ぎた過去の分が公開の対象外です。
      </p>
      <p className="card__body">
        総選挙の結果が使えたとしても、それは<strong>その総選挙で当選した人</strong>であって、
        会期の途中の辞職・死去・補欠選挙・繰上補充は反映されません。
        このサイトは、確認できないものを推測で補うことはしていません。調査の記録は{" "}
        <ExternalLink href="https://github.com/uonoko1/giinrecord/blob/main/docs/research/shugiin-tenure-sessions.md">
          docs/research/shugiin-tenure-sessions.md
        </ExternalLink>
        にあります。
      </p>
      {bills?.largest && (
        <p className="card__body">
          衆議院の議案にいちばん多くの氏名が載る<span className="num">第{bills.largest.session}回</span>では、議案に載る提出者・賛成者{" "}
          <span className="num">{n(bills.largest.names)}</span> 人のうち、現在の名簿にあるのは{" "}
          <span className="num">{n(bills.largest.inRoster)}</span> 人です。残りの氏名は現在の名簿にありません。
        </p>
      )}
      {bills && (
        <p className="card__body">
          衆議院の議案に載る提出者・賛成者の氏名は延べ <span className="num">{n(bills.names)}</span> 件あり、そのうち議員に紐づいているのは{" "}
          <span className="num">{n(bills.linked)}</span> 件です。残る <span className="num">{n(bills.unlinked)}</span>{" "}
          件の氏名は、衆議院の議案情報には原文のまま載っていますが、このサイトの議員ページには出ません。
          {bills.rosterDuplicateNames === 0 && (
            <>
              {" "}
              現在の名簿 <span className="num">{n(bills.rosterMembers)}</span>{" "}
              人どうしに同じ氏名の人はいませんが、本人がその回次に議員だったことを確かめられなければ、名簿の人と同じ氏名であっても紐づけていません。
            </>
          )}
        </p>
      )}
      {linked && (
        <p className="card__body">
          いま衆議院の議員ページに出ている記録は、提出・賛成した議案が <span className="num">{n(linked.bills)}</span> 件、
          質問主意書が <span className="num">{n(linked.questions)}</span> 件、発言が{" "}
          <span className="num">{n(linked.speeches)}</span> 件です。
          {questionsFetched && linked.questions === 0 && (
            <>
              {" "}
              質問主意書は <span className="num">{questionsFetched}</span> の一覧を取得していますが、
              <strong>そのうち提出者を名簿に照合できたものはありません</strong>（取得した回次に載る氏名が、現在の名簿と照合できる回次のものではないため）。
            </>
          )}
          {questionsFetched && linked.questions > 0 && (
            <>
              {" "}
              質問主意書は <span className="num">{questionsFetched}</span> の一覧を取得しています。
            </>
          )}
        </p>
      )}
    </section>
  );
}

/**
 * 発言をどの会議まで取っているか（meta.sources の会議録 API の URL から）と、議員ページに出ている件数。
 * 遡れる回次は名簿の範囲の話で下の 2 節が書いているので、ここではそちらへ案内するだけにする。
 */
function SpeechSection({ data, unmatchedSpeeches, linked }: { data: Dataset; unmatchedSpeeches: UnmatchedSpeechStats | null; linked: LinkedCounts }) {
  const scopes = speechCoverage(data.meta);
  const unmatched = unmatchedSpeechCoverage(unmatchedSpeeches);
  const counted = countedSpeechSessions(data.meta);
  if (scopes.length === 0) return null;
  const { sangiin, shugiin } = linked;
  const committees = scopes.filter((c) => c.committees).map((c) => HOUSE_LABEL[c.house]);
  const plenaryOnly = scopes.filter((c) => !c.committees).map((c) => HOUSE_LABEL[c.house]);
  return (
    <section className="section" aria-labelledby="coverage-speech-heading">
      <h2 id="coverage-speech-heading" className="section__title">
        発言をどの会議まで収録しているか
      </h2>
      <p className="card__body">
        発言は
        <ExternalLink href={scopes[0].url}>
          国会会議録検索システム 検索用API
        </ExternalLink>
        から取っています。
        {committees.length > 0 && (
          <>
            {" "}
            <strong>{committees.join("・")}は本会議だけでなく委員会も収録しています</strong>
            （分科会・審査会・連合審査会・公聴会・調査会を含みます）。会議名は会議録の原文のまま各行に出すので、本会議か委員会かは議員ページで見分けられます。
          </>
        )}
        {plenaryOnly.length > 0 && <> {plenaryOnly.join("・")}は本会議だけを収録しています。</>}
      </p>
      <p className="card__body">
        委員会の会議録には、議員でない発言者（政府参考人・参考人・公述人など）も載ります。
        <strong>会派の記載がない発言者は議員に紐づけません</strong>（同姓同名の別人を議員にしないため）。
        議員に紐づかなかった発言は、会議録には残りますが議員ページには出ません。
      </p>
      <p className="card__body">
        会議録は<strong>会議の院</strong>で分かれますが、発言した人がその院の議員とは限りません。
        参議院の会議には<strong>他院の議員</strong>が大臣・副大臣として答弁に立ち、連合審査会にも出ます（逆も同じです）。
        こうした発言も、
        <strong>発言した議員の院の名簿がその回次を覆っている場合にかぎり議員ページに紐づけます</strong>。
        覆っていない回次の発言は、会議録には残りますが議員ページには出ません。
      </p>
      {unmatched && (
        <p className="card__body">
          いま議員ページに紐づけられていない発言は
          <span className="num"> {n(unmatched.speeches)} </span>件（
          <span className="num">{n(unmatched.speakers)}</span> 名分）です
          {unmatched.sessions.length > 0 && (
            <>
              （
              {unmatched.sessions.map((x, i) => (
                <span key={x.session}>
                  {i > 0 && "、"}第<span className="num">{x.session}</span>回 <span className="num">{n(x.speeches)}</span> 件
                </span>
              ))}
              ）
            </>
          )}
          。
          {counted && (
            <>
              直近の取り込みで取得した
              {counted.map((x) => `${HOUSE_LABEL[x.house]}の第${x.sessions.join("・")}回`).join("と")}
              の会議録を数えた件数です。ほかの回次の発言は数えていません（0 件という意味ではありません）。
            </>
          )}
          会議録に役職の記載がある発言者（政府参考人など）の分は、この件数に入れていません。会議録には残っており、
          <ExternalLink href={scopes[0].url}>
            検索用API
          </ExternalLink>
          からたどれます。
        </p>
      )}
      {(sangiin || shugiin) && (
        <p className="card__body">
          いま議員ページに出ている発言は、
          {sangiin && (
            <>
              参議院が <span className="num">{n(sangiin.speeches)}</span> 件
            </>
          )}
          {sangiin && shugiin && "、"}
          {shugiin && (
            <>
              衆議院が <span className="num">{n(shugiin.speeches)}</span> 件
            </>
          )}
          です。どの回次まで遡れるかは院ごとの議員名簿が公開されている範囲で決まります（下の 2 つの節）。
        </p>
      )}
    </section>
  );
}

/**
 * 参院の名簿が公開されていない回次の票。主張の範囲は参議院のサイトに限る（他の一次資料は調べていない）。
 * 件数は票に memberId があるかを数えた結果で、個々の票がなぜ紐づいたかは数えていないので書かない。
 */
function RosterlessSection({ meta, votes }: { meta: Dataset["meta"]; votes: SangiinVoteLinkStats | null }) {
  const rosterless = rosterlessSessions(meta);
  const range = formatSessionRange(rosterless?.range ?? null);
  const counted = sangiinUnlinkedVotes(votes, rosterless);
  const countedRange = formatSessionRange(counted?.range ?? null);
  if (!rosterless || !range || rosterless.sessions.length === 0) return null;
  return (
    <section className="section" aria-labelledby="coverage-rosterless-heading">
      <h2 id="coverage-rosterless-heading" className="section__title">
        議員ページに紐づかない回次
      </h2>
      <p className="card__body">
        参議院の回次ごとの議員名簿は、<span className="num">第{rosterless.earliestRoster}回</span>より前が公開されていません。そのため{" "}
        <span className="num">{range}</span>（<span className="num">{n(rosterless.sessions.length)}</span> 回次）の票は、
        採決ページには氏名と当時の会派が載りますが、<strong>その多くが議員ページには紐づいていません</strong>。
        氏名だけを手がかりに議員に紐づけることはしていません（同姓同名の別人を 1 人にしないため）。
      </p>
      <p className="card__body">
        現在の名簿と氏名が一致する票も同じです。名簿には任期満了日はありますが<strong>在職開始日にあたる項目が無く</strong>、
        その議員がその回次に在職していたことを一次資料から確認できないためです。
        <strong>在職を確認できない氏名一致では紐づけません</strong>（
        <ExternalLink href="https://github.com/uonoko1/giinrecord/issues/230">
          Issue #230
        </ExternalLink>
        ）。名簿より前の回次でも、<strong>より前の回次の名簿に載っていて、任期満了日が採決の日以後である</strong>ことを
        名簿から確認できれば紐づけます。この確認ができる票がどれだけあるかは回次によって違うので、
        名簿より前の回次の票が一律に出ないわけではありません。
      </p>
      <p className="card__body">
        在職開始日は<strong>参議院の議員個人ページにもありません</strong>。個人ページに載る在職の手がかりは
        <span className="num">当選年</span>（「昭和61年、平成4年、10年…」）だけで、<strong>月日がありません</strong>。
        参議院の通常選挙は会期の途中に行われるので、当選した年には選挙の前の回次と後の回次の両方があり、
        年だけではどちらの回次から在職していたかが決まりません（
        <ExternalLink href="https://github.com/uonoko1/giinrecord/issues/274">
          Issue #274
        </ExternalLink>
        に調査の記録があります）。ここで書いているのは参議院のサイトに載っている情報についてで、
        <strong>参議院のサイト以外の一次資料は調べていません</strong>。
      </p>
      {counted && countedRange && counted.unlinked > 0 && (
        <p className="card__body">
          名簿より前の <span className="num">{countedRange}</span> にある票は延べ <span className="num">{n(counted.votes)}</span> 件で、
          そのうち議員に紐づいているのは <span className="num">{n(counted.linked)}</span> 件、
          残る <span className="num">{n(counted.unlinked)}</span> 件は<strong>議員ページに出ていません</strong>。
          この数は、いま配信しているデータの採決 1 件ずつを数えた結果です（票に議員の id が入っているかを数えています）。
        </p>
      )}
      <p className="card__body">
        紐づかなかった票も、氏名・当時の会派・採決ページへのリンクはそのまま残ります。
        <strong>発言・議案・質問主意書</strong>も同じで、議員に紐づかなかったものは各記録のページに原文のまま載り、
        一次資料へのリンクも残ります。
      </p>
    </section>
  );
}

/** 「個人票を載せていない」と「データが無い」は別の事実なので、衆院は個人票を「まだ載せていません」としつつ議案の範囲を同じ表に出す */
function DietSection({ diet, metaSessions }: { diet: DietCoverage[]; metaSessions: Coverage["metaSessions"] }) {
  const metaRange = formatSessionRange(metaSessions);
  return (
    <section className="section" aria-labelledby="coverage-diet-heading">
      <h2 id="coverage-diet-heading" className="section__title">
        国会
      </h2>
      {metaRange && metaSessions && (
        <p className="note">
          取得の対象にした回次: <span className="num">{metaRange}</span>（<span className="num">{n(metaSessions.count)}</span> 回次）。
          下の表は、その対象のうち実際に記録のある回次と件数です。
        </p>
      )}
      <div className="assemblies-table-wrap">
        <table role="table" className="assemblies-table table-stack" aria-label="国会の収録範囲">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">院</th>
              <th role="columnheader" scope="col">記録の種類</th>
              <th role="columnheader" scope="col">回次</th>
              <th role="columnheader" scope="col">件数</th>
              <th role="columnheader" scope="col">議員</th>
              <th role="columnheader" scope="col">出典</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {diet.map((d) => (
              <DietRows key={d.assemblyId} coverage={d} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">
        衆議院の本会議は、ほとんどが起立などによる採決で、議員ごとの賛否は記録されません。記名投票のときだけ、会議録に議員の名前が載ります（このサイトにはまだ載せていません）。議員ページに出る衆議院の会派の態度は、上の議案情報の「賛成会派／反対会派」に
        その議員の所属会派が載っていたことの記録で、<b>推定</b>として個人の賛否（事実）と分けて表示します。
      </p>
    </section>
  );
}

/** 個人別の投票と議案情報は行を分ける（同じ行だと「個人票を載せていない＝データが無い」と読める） */
function DietRows({ coverage: d }: { coverage: DietCoverage }) {
  const rows = [
    {
      key: "votes",
      kind: d.individualVotes ? "個人別の投票（本会議の記名・押しボタン投票）" : "個人別の投票：まだ載せていません（本会議の記名投票だけ、会議録に名前が載る）",
      range: d.rollcallSessions,
      unit: "記名投票",
      count: d.individualVotes ? d.rollcalls : null,
    },
    { key: "bills", kind: "議案情報（提出者・賛成者・各院の結果）", range: d.billSessions, unit: "議案", count: d.bills > 0 ? d.bills : null },
  ];
  return (
    <>
      {rows.map((r, i) => (
        <tr role="row" key={r.key}>
          {i === 0 && (
            <th role="rowheader" className="table-stack__lead" scope="row" rowSpan={rows.length}>
              <Link to={assemblyPath(d.assemblyId)}>{d.name}</Link>
            </th>
          )}
          <td role="cell" className="table-stack__title">{r.kind}</td>
          <td role="cell" className="num">
            <SessionRangeCell range={r.range} unit={r.unit} />
          </td>
          <td role="cell" className="num">{r.count === null ? "—" : `${n(r.count)} 件`}</td>
          {i === 0 && (
            <td role="cell" className="table-stack__lead num" rowSpan={rows.length}>
              {n(d.members)} 名
            </td>
          )}
          {i === 0 && (
            <td role="cell" className="table-stack__lead" rowSpan={rows.length}>
              <ExternalLink href={d.sourceUrl}>
                議員一覧（公式）
              </ExternalLink>
            </td>
          )}
        </tr>
      ))}
    </>
  );
}

/**
 * 公表されているのに機械で読めない表決結果（meta.unreadableSources）。書かないと「採決が無かった」と読める（#1273）。
 * 理由の欄は取得処理の例外の文なので出さない。
 */
function UnreadableSection({ local, metas }: { local: LocalCoverage[]; metas: LocalAssemblyMeta[] | null }) {
  if (!metas) return null;
  const rows = summarizeLocal(local, metas, (m) => m.unreadableSources ?? []);
  if (rows.length === 0) return null;
  const hit = rows.filter((r) => r.summary.length > 0);
  return (
    <section className="section" aria-labelledby="coverage-unreadable-heading">
      <h2 id="coverage-unreadable-heading" className="section__title">
        公表されているが、まだ読み取れていない表決結果
      </h2>
      <p className="card__body">
        議会が PDF で公表していても、表の形が違う、文字の情報が入っていないなどの理由で、機械で読み取れていないものがあります。
        <strong>採決が無かったという意味ではありません。</strong>いま収録している{" "}
        <span className="num">{n(rows.length)}</span> 議会のうち、取得のときに読めなかったと記録しているのは <span className="num">{n(hit.length)}</span> 議会・{" "}
        <span className="num">{n(sum(hit, (r) => r.summary.length))}</span> 本です。
      </p>
      {hit.map((r) => (
        <section key={r.meta.assemblyId} className="coverage-assembly" aria-label={r.name} data-testid={`coverage-unreadable-${r.meta.assemblyId}`}>
          <AssemblyHeading assemblyId={r.meta.assemblyId} name={r.name} />
          <p className="card__body num">
            {n(r.summary.length)} 本（この議会で読み取れているのは {n(r.meta.sessions.length)} 会期）
          </p>
          <div className="assemblies-table-wrap">
            <table className="assembly-sessions" aria-label={`${r.name}の読み取れていない表決結果`}>
              <thead>
                <tr>
                  <th scope="col">会期</th>
                  <th scope="col">取得元</th>
                </tr>
              </thead>
              <tbody>
                {r.summary.map((u) => (
                  <tr key={u.url}>
                    <td>{u.sessionLabel ?? u.url.split("/").pop()}</td>
                    <td>
                      <ExternalLink href={u.url}>表決結果（公式）</ExternalLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </section>
  );
}

/**
 * 字が落ちたまま名簿に突き合わせた氏名（meta.lossyNameMatches）。unmatched と違い票は本人に付いているので、
 * 画面からは見えない。寄せ方が正しいかは書かない。metas が null なら「0 件」と言えないので節ごと出さない。
 */
function LossyNameSection({ local, metas }: { local: LocalCoverage[]; metas: LocalAssemblyMeta[] | null }) {
  if (!metas) return null;
  const rows = summarizeLocal(local, metas, lossyNameSummary);
  if (rows.length === 0) return null;
  const hit = rows.filter((r) => r.summary.members > 0);
  const totalRollCalls = sum(rows, (r) => r.summary.totalRollCalls);
  const lossyRollCalls = sum(hit, (r) => r.summary.rollCalls);
  const lossyMembers = sum(hit, (r) => r.summary.members);
  return (
    <section className="section" aria-labelledby="coverage-lossy-heading">
      <h2 id="coverage-lossy-heading" className="section__title">
        字が落ちたまま名簿に突き合わせた氏名
      </h2>
      <p className="card__body">
        地方議会の表決結果は PDF で公表されており、氏名の字が PDF の文字層に入っていないことがあります。
        名簿の氏名にその並びが順序どおり含まれていれば議員に突き合わせるので、
        <strong>字が落ちたままでも表決は議員ページに出ます</strong>。
        いま収録している <span className="num">{n(rows.length)}</span> 議会・表決{" "}
        <span className="num">{n(totalRollCalls)}</span> 件のうち、そうして突き合わせたのは{" "}
        <span className="num">{n(lossyMembers)}</span> 名・<span className="num">{n(lossyRollCalls)}</span> 件です。
      </p>
      {hit.length === 0 ? (
        <p className="card__body" data-testid="coverage-lossy-none">
          該当する議会はありません。
        </p>
      ) : (
        hit.map((r) => (
          <section key={r.meta.assemblyId} className="coverage-assembly" aria-label={r.name} data-testid={`coverage-lossy-${r.meta.assemblyId}`}>
            <AssemblyHeading assemblyId={r.meta.assemblyId} name={r.name} />
            <p className="card__body num">
              {n(r.summary.members)} 名 ・ {n(r.summary.rollCalls)} 件（この議会の表決 {n(r.summary.totalRollCalls)} 件のうち）
            </p>
            <div className="assemblies-table-wrap">
              <table className="assembly-sessions" aria-label={`${r.name}の字が落ちた氏名`}>
                <thead>
                  <tr>
                    <th scope="col">表決結果に印字されていた氏名</th>
                    <th scope="col">議員名簿の氏名</th>
                    <th scope="col">表決</th>
                    <th scope="col">議員ページ</th>
                  </tr>
                </thead>
                <tbody>
                  {(r.meta.lossyNameMatches ?? []).map((m) => (
                    <tr key={m.memberId}>
                      <td>{m.nameText}</td>
                      <td>{m.rosterName}</td>
                      <td className="num">{n(m.rollCalls)} 件</td>
                      <td>
                        <Link to={`/members/${m.memberId}`}>{m.rosterName}</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {r.meta.sources.length > 0 && (
              <p className="card__body">
                原文：
                {r.meta.sources.map((s, i) => (
                  <span key={s.url}>
                    {i > 0 && " ・ "}
                    <ExternalLink href={s.url}>
                      {s.name}
                    </ExternalLink>
                  </span>
                ))}
              </p>
            )}
          </section>
        ))
      )}
    </section>
  );
}

/**
 * 記号の数と公表された賛成者数・反対者数の突き合わせ（meta.countChecked / countMismatches）。
 * 議長を数えるかは議会ごとに違うので、食い違いで記録を止めず、両方の数を出す。どちらが正しいかは書かない。
 */
function CountMismatchSection({ local, metas }: { local: LocalCoverage[]; metas: LocalAssemblyMeta[] | null }) {
  if (!metas) return null;
  const rows = summarizeLocal(local, metas, countMismatchSummary);
  if (rows.length === 0) return null;
  const checked = sum(rows, (r) => r.summary.checked);
  const mismatches = sum(rows, (r) => r.summary.mismatches);
  const noCounts = sum(rows, (r) => r.summary.noCounts);
  const unreadable = sum(rows, (r) => r.summary.unreadableCells);
  const hit = rows.filter((r) => r.summary.mismatches > 0);
  return (
    <section className="section" aria-labelledby="coverage-count-mismatch-heading">
      <h2 id="coverage-count-mismatch-heading" className="section__title">
        記号の数と公表された賛成者数・反対者数の突き合わせ
      </h2>
      <p className="card__body">
        地方議会の表決結果 PDF には、議員ごとの記号（○ × など）とは別に、
        <strong>その議案の賛成者数・反対者数の欄</strong>があります。どちらも同じ一次資料の別の場所なので、
        数が合うかを突き合わせています。いま突き合わせたのは <span className="num">{n(checked)}</span> 件で、
        食い違ったのは <span className="num">{n(mismatches)}</span> 件です。
        {noCounts > 0 && (
          <>
            {" "}
            <span className="num">{n(noCounts)}</span> 件は<strong>賛成者数・反対者数が PDF にそろって書かれていない</strong>ため、
          </>
        )}
        {unreadable > 0 && (
          <>
            {" "}
            <span className="num">{n(unreadable)}</span> 件は<strong>賛成・反対のどちらにも数えられない記号（継続審査・棄権・読み取れない欄など）がある</strong>ため、
          </>
        )}
        {(noCounts > 0 || unreadable > 0) && "突き合わせていません（合っているとも食い違っているとも言えません）。"}
      </p>
      <p className="card__body">
        食い違いがあっても<strong>表決の記録はそのまま出します</strong>。公表された賛成者数に議長の記号を
        含めるかどうかは議会ごとに違い（山梨県議会には含めていない行が、佐賀県議会には含めている行が実在します）、
        議長に関係なく、原本の欄と記号の数がもともと合っていない行もあるためです。
        <strong>どちらが正しいかはこのサイトでは判断しません。</strong>数えた数と公表された数の両方を出します。
      </p>
      {hit.length === 0 ? (
        <p className="card__body" data-testid="coverage-count-mismatch-none">
          食い違った表決はありません。
        </p>
      ) : (
        hit.map((r) => (
          <section key={r.meta.assemblyId} className="coverage-assembly" aria-label={r.name} data-testid={`coverage-count-mismatch-${r.meta.assemblyId}`}>
            <AssemblyHeading assemblyId={r.meta.assemblyId} name={r.name} />
            <p className="card__body num">
              {n(r.summary.mismatches)} 件（この議会で突き合わせた {n(r.summary.checked)} 件のうち）
            </p>
            <div className="assemblies-table-wrap">
              <table className="assembly-sessions" aria-label={`${r.name}の記号の数と公表値の食い違い`}>
                <thead>
                  <tr>
                    <th scope="col">表決</th>
                    <th scope="col">数えた賛成／反対</th>
                    <th scope="col">公表された賛成／反対</th>
                  </tr>
                </thead>
                <tbody>
                  {(r.meta.countMismatches ?? []).map((m) => (
                    <tr key={m.rollCallId}>
                      <td>
                        <Link to={`${assemblyPath(r.meta.assemblyId)}/rollcalls/${m.rollCallId}`}>{m.rollCallId}</Link>
                      </td>
                      <td className="num">
                        {n(m.counted.yes)} ／ {n(m.counted.no)}
                      </td>
                      <td className="num">
                        {n(m.published.yes)} ／ {n(m.published.no)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
    </section>
  );
}

/**
 * 今の名簿を古い会期に当てたときの入れ替わりの数（meta.sessionRosterCoverage）。
 * 同じ氏名が同じ人かは確かめられないので、誰と誰が入れ替わったかも、選挙があったかも書かない。
 */
function SessionRosterCoverageSection({ local, metas }: { local: LocalCoverage[]; metas: LocalAssemblyMeta[] | null }) {
  if (!metas) return null;
  const rows = summarizeLocal(local, metas, sessionRosterCoverageSummary);
  if (rows.length === 0) return null;
  const sessions = sum(rows, (r) => r.summary.sessions);
  const hit = rows.filter((r) => r.summary.flagged.length > 0);
  const maxSeats = rows.reduce((acc, r) => Math.max(acc, r.summary.maxSeatsChanged), 0);
  return (
    <section className="section" aria-labelledby="coverage-session-roster-heading">
      <h2 id="coverage-session-roster-heading" className="section__title">
        古い会期に今の議員名簿を当てていないか
      </h2>
      <p className="card__body">
        地方議会の議員名簿は、どの県も<strong>いま在職している議員の一覧</strong>しか公表していません。
        表決の記録を古い会期まで広げると、その頃の議員の氏名に今の名簿を当てることになります。
        一般選挙をはさむと議員が入れ替わりますが、<strong>同じ氏名が同じ人かどうかは、公表されている資料からは確かめられません</strong>。
        そこで会期ごとに、<strong>名簿に載っているのにその会期の表決に出てこない議員の数</strong>と、
        <strong>その会期の表決に出てくるのに、いまの名簿に無い氏名の数</strong>を数えています。
        いま数えたのは <span className="num">{n(sessions)}</span> 会期で、
        入れ替わりがいちばん多い会期でも <span className="num">{n(maxSeats)}</span> 人です。
      </p>
      <p className="card__body">
        <strong>誰と誰が入れ替わったかは書きません。</strong>
        公表されている資料からは、同じ氏名が同じ人なのか別の人なのかを確かめられないためです。
        <strong>選挙があったとも書きません</strong>——まとまった辞職と区別できないからです。出すのは数だけです。
      </p>
      {hit.length === 0 ? (
        <p className="card__body" data-testid="coverage-session-roster-none">
          入れ替わりが <span className="num">{n(SEATS_CHANGED_FLAG)}</span> 人以上の会期はありません（
          <span className="num">{n(sessions)}</span> 会期すべてを数えた結果です）。
        </p>
      ) : (
        hit.map((r) => (
          <section key={r.meta.assemblyId} className="coverage-assembly" aria-label={r.name} data-testid={`coverage-session-roster-${r.meta.assemblyId}`}>
            <AssemblyHeading assemblyId={r.meta.assemblyId} name={r.name} />
            <p className="card__body num">
              {n(r.summary.flagged.length)} 会期（この議会の {n(r.summary.sessions)} 会期のうち。名簿は {n(r.summary.rosterSize)} 人）
            </p>
            <div className="assemblies-table-wrap">
              <table className="assembly-sessions" aria-label={`${r.name}の会期ごとの名簿の写り方`}>
                <thead>
                  <tr>
                    <th scope="col">会期</th>
                    <th scope="col">最終議決日</th>
                    <th scope="col">名簿にいるが出てこない</th>
                    <th scope="col">出てくるが名簿に無い</th>
                    <th scope="col">入れ替わり</th>
                  </tr>
                </thead>
                <tbody>
                  {r.summary.flagged.map((s) => (
                    <tr key={s.sessionId}>
                      <td>{s.sessionId}</td>
                      <td>{formatDate(s.date)}</td>
                      <td className="num">{n(s.rosterAbsent)}</td>
                      <td className="num">{n(s.unmatchedNames)}</td>
                      <td className="num">{n(s.seatsChanged)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
    </section>
  );
}

function LocalSection({ local }: { local: LocalCoverage[] }) {
  return (
    <section className="section" aria-labelledby="coverage-local-heading">
      <h2 id="coverage-local-heading" className="section__title">
        地方議会
      </h2>
      {local.length === 0 ? (
        <p className="note">地方議会のデータはまだありません。</p>
      ) : (
        local.map((a) => <LocalAssembly key={a.assemblyId} coverage={a} />)
      )}
    </section>
  );
}

function LocalAssembly({ coverage: a }: { coverage: LocalCoverage }) {
  const range = formatLocalSessionRange(a);
  return (
    <section className="coverage-assembly" aria-label={a.name}>
      <AssemblyHeading assemblyId={a.assemblyId} name={a.name} />
      <dl className="assembly-facts">
        <div className="assembly-facts__item">
          <dt>種別</dt>
          <dd>{KIND_LABEL[a.kind]}</dd>
        </div>
        <div className="assembly-facts__item">
          <dt>会期</dt>
          <dd>{range ?? "会期の一覧は未取得です。"}</dd>
        </div>
        <div className="assembly-facts__item">
          <dt>表決</dt>
          <dd className="num">
            {n(a.rollcalls)} 件（{n(a.sessions)} 会期）
          </dd>
        </div>
        <div className="assembly-facts__item">
          <dt>議員</dt>
          <dd className="num">{n(a.members)} 名</dd>
        </div>
        <div className="assembly-facts__item">
          <dt>名簿</dt>
          <dd>
            <ExternalLink href={a.sourceUrl}>
              議員名簿（公式）
            </ExternalLink>
          </dd>
        </div>
      </dl>
      {a.sources.length > 0 && (
        <div className="assemblies-table-wrap">
          <table className="assembly-sessions" aria-label={`${a.name}の取得元`}>
            <thead>
              <tr>
                <th scope="col">会期</th>
                <th scope="col">議決日</th>
                <th scope="col">表決</th>
                <th scope="col">取得元</th>
              </tr>
            </thead>
            <tbody>
              {a.sources.map((s) => (
                <tr key={s.id}>
                  <td>{s.label}</td>
                  <td className="num">
                    <time dateTime={s.date}>{formatDate(s.date)}</time>
                  </td>
                  <td className="num">{n(s.rollcalls)} 件</td>
                  <td>
                    <ExternalLink href={s.sourceUrl}>
                      表決結果（公式）
                    </ExternalLink>
                    <span className="assemblies-status-note">取得 {formatDateTime(s.fetchedAt)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
