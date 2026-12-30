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
}

export interface RollCallRow {
  votes: VoteRow[];
  /** 議決の結果の原文。`data/` に無ければ、ページにも出ていないこと */
  result?: string;
}

export interface PageFacts {
  members: MemberRow[];
  /** 採決のページのファイル名 → その採決 */
  rollCalls: Map<string, RollCallRow>;
}

export interface PageFactsReport {
  checkedMembers: number;
  checkedVotes: number;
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

const VOTE = /<li class="rollcall-vote"><span [^>]*?aria-label="([^"]*)"[^>]*>[^<]*<\/span>(?:<a href="\/members\/([^"]*)")?/g;

function voteKeys(votes: VoteRow[]): string[] {
  return votes.map((v) => `${v.memberId || "（議員ページなし）"} ${v.label}`).sort();
}

export function checkPageFacts(files: BuildFiles, facts: PageFacts): PageFactsReport {
  const failures: string[] = [];
  let checkedVotes = 0;
  for (const m of facts.members) {
    const file = `members/${m.id}/index.html`;
    const html = files.get(file);
    if (html === undefined) continue; // 無いページは checkBuild が数える
    for (const [className, expected] of Object.entries(memberCover(m))) {
      const shown = textIn(html, className);
      if (shown !== expected) failures.push(`${file}: .${className} が「${shown ?? "なし"}」。members/index.json では「${expected ?? "なし"}」`);
    }
  }
  for (const [file, { votes, result }] of facts.rollCalls) {
    const html = files.get(file);
    if (html === undefined) continue;
    const shownResult = textIn(html, "rollcall-result");
    if (shownResult !== result) failures.push(`${file}: 議決の結果が「${shownResult ?? "なし"}」。data/ では「${result ?? "なし"}」`);
    const shown = voteKeys([...html.matchAll(VOTE)].map(([, label, memberId]) => ({ label: textOf(label!), memberId })));
    const expected = voteKeys(votes);
    checkedVotes += expected.length;
    const at = expected.findIndex((v, i) => v !== shown[i]);
    if (at >= 0 || shown.length !== expected.length) failures.push(`${file}: 票が data/ と違う（ページ ${shown.length} 人・data ${expected.length} 人。最初の違い: ページ「${shown[at] ?? "なし"}」、data「${expected[at] ?? "なし"}」）`);
  }
  return { checkedMembers: facts.members.length, checkedVotes, failures };
}
