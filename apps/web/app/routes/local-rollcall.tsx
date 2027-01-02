import { type LoaderFunctionArgs, Link, type MetaArgs, useLoaderData } from "react-router";
import { SourceLine } from "../components";
import { LocalStamp } from "../components/LocalStamp";
import { SiteFooter } from "../components/SiteFooter";
import { VoteLists, VoteSummary } from "../components/VoteSections";
import { findAssembly } from "../lib/assemblies";
import type { Assembly, LocalAssemblyMeta, LocalRollCall } from "../lib/data-contract";
import { defaultDataDir, readAssemblies, readLocalAssemblyMeta, readLocalRollCall } from "../lib/data-files";
import { formatDate } from "../lib/format";
import { seoMeta } from "../lib/seo";
import { breakdown } from "../lib/vote-breakdown";
import { legendOf, markOf } from "../lib/vote-filter";
import { legendText, voteSubjectNote, voteSubjectOf } from "../lib/vote-subject";
import "./rollcall.css";

type Vote = LocalRollCall["votes"][number];

export type LocalRollCallLoaderData = { rollCall: LocalRollCall; assembly: Assembly | undefined; meta: LocalAssemblyMeta | null };

export async function loader({ params }: LoaderFunctionArgs): Promise<LocalRollCallLoaderData> {
  const dir = defaultDataDir();
  const assemblyId = params.assemblyId ?? "";
  const [rollCall, assemblies, meta] = await Promise.all([readLocalRollCall(dir, assemblyId, params.id ?? ""), readAssemblies(dir), readLocalAssemblyMeta(dir, assemblyId)]);
  if (!rollCall) throw new Response("Not Found", { status: 404 });
  return { rollCall, assembly: findAssembly(assemblies ?? [], assemblyId), meta };
}

export function meta({ data }: MetaArgs<typeof loader>) {
  if (!data) return [{ title: "議員レコード" }];
  const { rollCall, assembly } = data;
  const name = assembly?.name ?? rollCall.assemblyId;
  // 空の欄は落とす（#1003）。つなぐと `・・` が検索結果に出る（滋賀は 163 件すべて `number` が空）。
  const fields = [rollCall.sessionLabel, rollCall.number, resultTextForMeta(rollCall)].filter((s) => s !== "");
  return seoMeta({
    title: `${[name, numberForTitle(rollCall), rollCall.title].filter(Boolean).join(" ")} ・ ${rollCall.sessionLabel} 採決の賛否`,
    description: `${formatDate(rollCall.date)} ${name}本会議の表決（${fields.join("・")}）。各議員の賛否（表決）を、表決結果の原文と凡例のまま、出典付きで並べます。`,
    // 前の URL（#1024）で開いたページも、正規の URL はいまの id にする
    pathname: `/assemblies/${rollCall.assemblyId}/rollcalls/${encodeURIComponent(rollCall.id)}`,
    type: "article",
    breadcrumb: { parent: { name: `${name}の採決`, pathname: `/assemblies/${rollCall.assemblyId}/rollcalls` }, name: rollCall.title },
  });
}

/** 数字だけの番号には、同じ会期の別の種別と区別できるよう種別を添える。注記つきの種別（「※は議員提出」など）はどれに当たるか決まらないので添えない。 */
function numberForTitle({ kind, number, title }: LocalRollCall): string {
  if (/^[〃ー－]*$/.test(number) || title.startsWith(number)) return "";
  return /^[\d年-]+$/.test(number) && !kind.includes("（") ? `${kind}${number}` : number;
}

/**
 * `resultAbsent` の無い空は読み取り事故なので何も書かない。「読めなかった」を「県が書いていない」と言い換えない（#569）。
 * `counts` から「可決」を埋めない（可否を多数決から推論しない。docs/DATA_CONTRACT.md）。推論した文字列は、県が書いたものと見分けがつかない。
 */
export function resultTextForMeta(rollCall: Pick<LocalRollCall, "result" | "resultAbsent">): string {
  if (rollCall.result !== "") return rollCall.result;
  return rollCall.resultAbsent === true ? "議決結果の記載なし" : "";
}

export default function LocalRollCallRoute() {
  const { rollCall, assembly, meta } = useLoaderData<typeof loader>();
  return <LocalRollCallPage rollCall={rollCall} assembly={assembly} meta={meta} />;
}

/**
 * URL を国会の `/rollcalls/{回次}/{id}` と分けるのは、地方の会期 id が回次の数ではないから（docs/DATA_CONTRACT.md）。
 * 集計しない・順位をつけない・賛成率を出さない（#791）。
 */
export function LocalRollCallPage({ rollCall, assembly, meta }: { rollCall: LocalRollCall; assembly: Assembly | undefined; meta: LocalAssemblyMeta | null }) {
  const name = assembly?.name ?? rollCall.assemblyId;
  const grouped = groupsRecorded(rollCall.votes);
  const view = breakdownOf(rollCall.votes, grouped);
  const target = voteSubjectNote(voteSubjectOf(rollCall));
  return (
    <>
      <main className="rollcall">
        <header className="rollcall-cover">
          <div className="rollcall-cover-top">
            <Link to="/">← 議員レコード</Link>
            <Link to={`/assemblies/${rollCall.assemblyId}/rollcalls`}>{name}の採決</Link>
          </div>
          <p className="rollcall-date">
            <time className="num" dateTime={rollCall.date}>
              {formatDate(rollCall.date)}
            </time>
            <span>
              {name}本会議 ・ {rollCall.sessionLabel}
            </span>
          </p>
          <h1 className="rollcall-title">{rollCall.title}</h1>
          <p className="rollcall-note">
            {[rollCall.kind, rollCall.number, rollCall.method && `表決方法 ${rollCall.method.legend}`].filter(Boolean).join(" ・ ")}
          </p>
          <ResultAbsentNote rollCall={rollCall} />
          <ResultDittoNote rollCall={rollCall} />
          {rollCall.referredCommittees && rollCall.referredCommittees.length > 0 && <p className="rollcall-note">付託委員会 {rollCall.referredCommittees.join(" ・ ")}</p>}
          {rollCall.result && <p className="rollcall-result">{rollCall.result}</p>}
          <ResultMarkNote rollCall={rollCall} />
          {/* 人数より先に置く。後ろの小さい注記では、先に「賛成 33」を件名の請願への賛成と読まれた */}
          {(target ?? rollCall.voteSubject) && <p className="rollcall-target">{target ?? rollCall.voteSubject}</p>}
          <Counts counts={rollCall.counts} countsRaw={rollCall.countsRaw} />
          <Legend votes={rollCall.votes} />
          <p className="rollcall-note">○ などの記号は、表決結果の原文です。記録に説明の無い記号は、賛成・反対に置き換えません。</p>
          {assembly && (
            <p className="rollcall-note">
              議員の選挙区は、<Link to={`/assemblies/${assembly.id}#assembly-members-heading`}>{name}のページ</Link>で見られます（いまの名簿の選挙区）。
            </p>
          )}
          <RosterNote rollCall={rollCall} meta={meta} />
        </header>

        {rollCall.votes.length === 0 ? (
          <p className="rollcall-empty">個人別の表決はありません。</p>
        ) : (
          <>
            <VoteSummary breakdown={view} target={target}>
              <p className="rollcall-summary-note">下の一覧の記号を数えた人数です。議会が公表した人数ではありません。{!grouped && groupNote(rollCall.votes)}</p>
            </VoteSummary>
            <VoteLists breakdown={view} target={(side) => (side.votes[0]?.value.mapped === "投票なし" ? null : target)} mark={(v) => <LocalStamp vote={v.value} />} note={(v) => (grouped ? undefined : v.group)} />
          </>
        )}

        <SourceLine sourceUrl={rollCall.sourceUrl} sourceName={`${name} 表決結果（${rollCall.page} ページ目）`} fetchedAt={meta?.fetchedAt ?? "未取得"} />
      </main>
      <SiteFooter />
    </>
  );
}

/**
 * 一次資料の議決結果の欄が空だったこと（#1003）。空セルのままだとサイトのバグにしか見えない。
 * `resultAbsent` の無い空（読み取り事故）には出さない。出すと事故を県のせいにする。
 * 書くのは県の公表物で確かめられる事実だけ。我々が何をしなかったか（「人数から可否を補っていません」）は
 * PO 判断で書かない（書き始めると際限がない）。`counts` があるのに結果が空である理由は `/about` か `/coverage` に一度だけ書く（別 PBI）。
 *
 * 母数を取り違えないこと（#1025 / #1026 で一度取り違えた）。`number` が空で `・・` が出ていたページは 174
 * （pref-02: 2 / pref-04: 4 / pref-05: 2 / pref-25: 163 / pref-31: 3）。`resultAbsent` を持つ採決は 3 件、すべて滋賀。
 * いまは 172（#1024 で青森の 2 件に番号が入った）。秋田の 2 件も読み違いで、検査はこれを除いた 170 を数える。
 * `・・` は `number` が空なら `resultAbsent` と無関係に出るので、2 つは別の母数。
 * この数は `packages/etl/test/published-data-validate.test.ts` の `CORPUS` が議会ごとに固定している。直すときは向こうも直す。
 */
function ResultAbsentNote({ rollCall }: { rollCall: Pick<LocalRollCall, "result" | "resultAbsent"> }) {
  if (rollCall.result !== "" || rollCall.resultAbsent !== true) return null;
  return (
    <p className="rollcall-note" data-testid="local-rollcall-result-absent">
      議決結果は、一次資料（表決結果）の欄が空のため記載がありません。
    </p>
  );
}

/** #1609。`result` も「〃」なら、上の行の結果が件名と合わず継いでいない。 */
function ResultDittoNote({ rollCall }: { rollCall: Pick<LocalRollCall, "result" | "resultRaw"> }) {
  const { result, resultRaw } = rollCall;
  if (resultRaw === undefined) return null;
  return (
    <p className="rollcall-note" data-testid="local-rollcall-result-ditto">
      議決結果の欄は、一次資料では「{resultRaw}」（上の行と同じ）です。
      {result === resultRaw ? "上の行の結果がこの議案の件名と合わないため、置き換えていません。" : `上の行の「${result}」を書いています。`}
    </p>
  );
}

/** 議決結果の「※」の説明は表の欄外にあり、`data/` に入っていない。出典の PDF を読んで確かめた分だけを、原文のまま書く。 */
const RESULT_MARKS: Record<string, string> = {
  "https://www.pref.nara.lg.jp/documents/13382/r060325giinbetsuhyoketsu.pdf": "※再議に付されたもの",
};

function ResultMarkNote({ rollCall: { result, sourceUrl } }: { rollCall: Pick<LocalRollCall, "result" | "sourceUrl"> }) {
  const text = RESULT_MARKS[sourceUrl];
  if (text === undefined || !result.endsWith("※")) return null;
  return <p className="rollcall-target">表決結果の欄外の注記：{text}</p>;
}

/**
 * `votes` から数え直さない（#757）。数え直した値を出すと公表値と区別がつかなくなる。
 * 公表していない議会（徳島・奈良）では「公表記録にありません」と書く。
 * 人数の欄が「不採択24」のような語なら、賛成・反対と読み替えずに原文を出す（#1273）。
 */
function Counts({ counts, countsRaw }: Pick<LocalRollCall, "counts" | "countsRaw">) {
  if (countsRaw !== undefined) {
    return (
      <p className="rollcall-tally num" data-testid="local-rollcall-counts">
        {countsRaw}
      </p>
    );
  }
  if (!counts) {
    return (
      <p className="rollcall-tally" data-testid="local-rollcall-counts">
        人数は公表記録にありません
      </p>
    );
  }
  const parts = [counts.present !== undefined ? `出席者数 ${counts.present}` : null, counts.voting !== undefined ? `表決者数 ${counts.voting}` : null, `賛成 ${counts.yes}`, `反対 ${counts.no}`, counts.continued !== undefined ? `継続審査 ${counts.continued}` : null].filter(Boolean);
  return (
    <p className="rollcall-tally num" data-testid="local-rollcall-counts">
      {parts.join(" ・ ")}
    </p>
  );
}

/** 表決結果の人数と、いまの名簿の人数。欠員や任期の途中の入れ替わりが考えられるが、表決結果に理由は無いので、日付と人数だけを書く。 */
function RosterNote({ rollCall: { date, votes }, meta }: { rollCall: LocalRollCall; meta: LocalAssemblyMeta | null }) {
  if (!meta || votes.length === 0 || votes.length === meta.counts.members) return null;
  return (
    <p className="rollcall-note num">
      この表決結果にあるのは、{formatDate(date)}の{votes.length}名です。いまの議員名簿（{formatDate(meta.fetchedAt)}に取得）は{meta.counts.members}名です。人数が違う理由は、表決結果に書かれていません。
    </p>
  );
}

/** このページの判に出る記号と、その議会の凡例での意味の原文。票に出ない記号は並べない。 */
function Legend({ votes }: { votes: readonly Vote[] }) {
  const items = [...new Set(votes.map(({ value }) => `${value.raw}＝${legendText(value)}`))];
  if (items.length === 0) return null;
  return (
    <p className="rollcall-note rollcall-legend" data-testid="local-rollcall-legend">
      <span>凡例</span>
      {items.map((item) => (
        <span key={item}>{item}</span>
      ))}
    </p>
  );
}

/** 秋田の PDF は会派名を 1 人の欄にだけ書く。それで会派の人数を数えると、どの会派も 1 名になる。 */
const groupsRecorded = (votes: readonly Vote[]) => new Set(votes.map((v) => v.group)).size > 1 && votes.filter((v) => v.group).length * 2 > votes.length;

const groupNote = (votes: readonly Vote[]) => (votes.some((v) => v.group) ? "会派は、表決結果に書かれている人だけ、氏名の横に出しています。" : "表決結果に会派の記載がありません。");

/** 表の列は、どの議会でもこの順を先にする。ほかの記号は記録に出てくる順。 */
const COLUMNS = ["○", "×", "●"];
const columnOf = ({ value }: Vote) => [...COLUMNS, markOf(value)].indexOf(markOf(value));

/** 会派は人数で並べ替えない。公表記録の順を変えない。 */
function breakdownOf(votes: readonly Vote[], grouped: boolean) {
  const kindOf = ({ value }: Vote) => ({ mark: markOf(value), name: legendOf(value), meaning: legendText(value), ranked: value.mapped !== "投票なし" && value.legend !== "抽出不能" });
  return breakdown([...votes].sort((a, b) => columnOf(a) - columnOf(b)), kindOf, grouped ? [...new Set(votes.map((v) => v.group ?? ""))] : []);
}
