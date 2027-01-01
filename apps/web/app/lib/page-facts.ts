/**
 * 組み立てたページの字を、`data/` の別のファイルと突き合わせる（smoke から呼ぶ）。
 * 議員ページは `members/{id}.json` を読んで描くので、相手には `members/index.json` を使う。
 * 描画の関数を通すと同じ読み違いを 2 度するだけなので、ここでは呼ばない。
 */
import type { BuildFiles } from "./smoke";

export interface MemberRow {
  id: string;
  name: string;
  /** 「参議院」「鳥取県議会」 */
  assemblyName: string;
  district: string;
  group: string;
  termEnd?: string;
  current?: boolean;
}

export interface VoteRow {
  /** 議員ページの無い人（名簿に無い名前）は、無いか空文字 */
  memberId?: string;
  /** 判の読み上げ文。国会は「賛成」、地方は「○（賛成）」 */
  label: string;
  /** 氏名の横に出る字。国会は採決の日の選挙区、会派の表が無い県議会は会派。ページに出ていないはずの票には無い */
  district?: string;
}

export interface RollCallRow {
  votes: VoteRow[];
  /** 議決の結果の原文。`data/` に無ければ、ページにも出ていないこと */
  result?: string;
  /** 会派の表に出るはずの数（0 は書かない）。表の無い採決では空 */
  groupCounts?: GroupCount[];
}

export interface GroupCount {
  group: string;
  /** 「人数」か、賛否。県議会は凡例の原文 */
  label: string;
  count: number;
}

export interface PageFacts {
  members: MemberRow[];
  /** 採決のページのファイル名 → その採決 */
  rollCalls: Map<string, RollCallRow>;
  /** 内閣総理大臣の指名のページのファイル名 → 議員ごとの投票先（`label`）。`district` は、氏名の横に出る字（会派と選挙区） */
  nominations?: Map<string, VoteRow[]>;
}

export interface PageFactsReport {
  checkedMembers: number;
  checkedVotes: number;
  /** そのうち、選挙区も突き合わせた票 */
  checkedDistricts: number;
  failures: string[];
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'" };

function textOf(html: string): string {
  return html.replace(/<!--.*?-->|<[^>]*>/gs, "").replace(/&(?:amp|lt|gt|quot|#x27);/g, (e) => ENTITIES[e]!).trim();
}

function textIn(html: string, className: string): string | undefined {
  const m = new RegExp(`<(\\w+) class="${className}(?: [^"]*)?">(.*?)</\\1>`, "s").exec(html);
  return m ? textOf(m[2]!) : undefined;
}

function memberCover(m: MemberRow): Record<string, string | undefined> {
  return {
    "member-name": m.name,
    "member-affil": [m.assemblyName, m.district, m.group, m.current === false && "元職"].filter(Boolean).join(" ・ "),
    "member-term": m.termEnd && `任期満了 ${m.termEnd.slice(0, 7).replace("-", ".")}`,
  };
}

const VOTE = /<li class="rollcall-vote"><span [^>]*?aria-label="([^"]*)"[^>]*>[^<]*<\/span>(?:<a href="\/members\/([^"]*)"[^>]*>[^<]*<\/a>|<span>[^<]*<\/span>)(?:<span class="rollcall-vote-note">([^<]*)<\/span>)?/g;

/** 採決の日のあとで最初に満了する任期の選挙区。ページ側（rollcall.ts の districtOn）とは別の引き方で確かめる。 */
export function districtInForce(terms: readonly { district: string; to?: string }[], date: string): string | undefined {
  const ahead = terms.filter((t) => t.to !== undefined && t.to >= date);
  const next = ahead.map((t) => t.to!).sort()[0];
  const districts = new Set(ahead.filter((t) => t.to === next).map((t) => t.district));
  return districts.size === 1 ? [...districts][0] : undefined;
}

/** 衆議院の票。採決の回次を覆う名簿の行の選挙区。ページ側（rollcall.ts の districtInSession）とは別の引き方で確かめる。 */
export function districtOnRoster(terms: readonly { district: string; sessionFrom: number; sessionTo?: number }[], session: number): string | undefined {
  const covering = terms.filter(({ sessionFrom, sessionTo = sessionFrom }) => Math.min(Math.max(session, sessionFrom), sessionTo) === session);
  return covering.every((t) => t.district === covering[0]!.district) ? covering[0]?.district : undefined;
}

const GROUP_TABLE = /<table class="rollcall-groups num">(.*?)<\/table>/s;

/** 会派の表を、列の見出しの読み上げ文（県議会は「○＝賛成」）から読む。 */
function groupCountsIn(html: string): GroupCount[] {
  const [head = "", ...rows] = (GROUP_TABLE.exec(html)?.[1] ?? "").split("<tr>").slice(1);
  const labels = [...head.matchAll(/<th scope="col"(?: aria-label="([^"]*)")?>([^<]*)</g)].map(([, name, text]) => textOf(name ?? text!).replace(/^[^＝]+＝/, ""));
  return rows.flatMap((row) => {
    const [group, ...cells] = [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell]) => textOf(cell!));
    return cells.map((n, i) => ({ group: group!, label: labels[i + 1]!, count: Number(n) }));
  });
}

/** 凡例が同じで記号の違う列（読めなかった記号）は、足して比べる。 */
function groupKeys(counts: readonly GroupCount[]): string {
  const sums = new Map<string, number>();
  for (const { group, label, count } of counts) sums.set(`${group} ${label}`, (sums.get(`${group} ${label}`) ?? 0) + count);
  return [...sums].filter(([, n]) => n !== 0).map(([key, n]) => `${key} ${n}`).sort().join(" / ");
}

const BALLOT_SECTION = /<section class="rollcall-group" [^>]*><h2 [^>]*>(.*?)<\/h2>(.*?)<\/section>/gs;
const NAMED = /<li class="rollcall-vote">(?:<a href="\/members\/([^"]*)"[^>]*>[^<]*<\/a>|<span>[^<]*<\/span>)(?:<span class="rollcall-vote-note">([^<]*)<\/span>)?/g;

/** 指名のページは、投票先ごとの見出しの下に氏名が並ぶ。 */
function ballotRows(html: string): VoteRow[] {
  return [...html.matchAll(BALLOT_SECTION)].flatMap(([, ballot, list]) => [...list!.matchAll(NAMED)].map(([, memberId, note]) => ({ label: textOf(ballot!), memberId, district: note })));
}

function voteKeys(votes: VoteRow[]): string[] {
  return votes.map((v) => `${v.memberId || "（議員ページなし）"} ${v.label}${v.district ? ` ${v.district}` : ""}`).sort();
}

export function checkPageFacts(files: BuildFiles, facts: PageFacts): PageFactsReport {
  const failures: string[] = [];
  let checkedVotes = 0;
  let checkedDistricts = 0;
  for (const m of facts.members) {
    const file = `members/${m.id}/index.html`;
    const html = files.get(file);
    if (html === undefined) continue; // 無いページは checkBuild が数える
    for (const [className, expected] of Object.entries(memberCover(m))) {
      const shown = textIn(html, className);
      if (shown !== expected) failures.push(`${file}: .${className} が「${shown ?? "なし"}」。members/index.json では「${expected ?? "なし"}」`);
    }
  }
  const compareVotes = (file: string, rows: VoteRow[], votes: VoteRow[]) => {
    const shown = voteKeys(rows);
    const expected = voteKeys(votes);
    checkedVotes += expected.length;
    checkedDistricts += votes.filter((v) => v.district).length;
    const at = expected.findIndex((v, i) => v !== shown[i]);
    if (at >= 0 || shown.length !== expected.length) failures.push(`${file}: 票が data/ と違う（ページ ${shown.length} 人・data ${expected.length} 人。最初の違い: ページ「${shown[at] ?? "なし"}」、data「${expected[at] ?? "なし"}」）`);
  };
  for (const [file, { votes, result, groupCounts }] of facts.rollCalls) {
    const html = files.get(file);
    if (html === undefined) continue;
    const shownResult = textIn(html, "rollcall-result");
    if (shownResult !== result) failures.push(`${file}: 議決の結果が「${shownResult ?? "なし"}」。data/ では「${result ?? "なし"}」`);
    compareVotes(file, [...html.matchAll(VOTE)].map(([, label, memberId, district]) => ({ label: textOf(label!), memberId, district })), votes);
    const [shownGroups, expectedGroups] = [groupKeys(groupCountsIn(html)), groupKeys(groupCounts ?? [])];
    if (shownGroups !== expectedGroups) failures.push(`${file}: 会派の表が data/ と違う（ページ「${shownGroups}」、data「${expectedGroups}」）`);
  }
  for (const [file, votes] of facts.nominations ?? []) {
    const html = files.get(file);
    if (html !== undefined) compareVotes(file, ballotRows(html), votes);
  }
  return { checkedMembers: facts.members.length, checkedVotes, checkedDistricts, failures };
}
