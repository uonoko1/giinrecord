import { parse } from "node-html-parser";
import type { Member } from "@seiji-kiroku/shared";
import { memberIdFromProfileId } from "./sangiin-members.ts";
import { memberIdFromName } from "./shugiin-members.ts";

/**
 * 衆参の公式サイトの議員プロフィール（#1141）。歴代内閣の名簿に載った人が、いまの議員本人かを確かめる裏付け。
 *
 * 使うのは「当選した選挙」と「略歴の文」の 2 つ。どちらも院が本人の欄に載せているもので、氏名の一致とは独立している。
 */
export interface MemberProfile {
  sourceUrl: string;
  /** 議員だったと言える期間 [from, to)。補欠・繰上当選は始まりの日が載っていないので入れない。 */
  seated: { from: string; to: string }[];
  /** 略歴の原文を NFKC にして空白を除いたもの。 */
  text: string;
}

/** 衆院総選挙の投票日。第31回〜。出典: 衆議院「総選挙一覧」（.../statics/shiryo/senkyolist.htm、2026-12-29 に照合）。 */
const SHUGIIN_ELECTIONS: readonly string[] = [
  "1967-01-29", "1969-12-27", "1972-12-10", "1976-12-05", "1979-10-07", "1980-06-22", "1983-12-18",
  "1986-07-06", "1990-02-18", "1993-07-18", "1996-10-20", "2000-06-25", "2003-11-09", "2005-09-11",
  "2009-08-30", "2012-12-16", "2014-12-14", "2017-10-22", "2021-10-31", "2024-10-27", "2026-02-08",
];
const FIRST_LISTED_ELECTION = 31;

function shugiinSeat(election: number): { from: string; to: string }[] {
  const from = SHUGIIN_ELECTIONS[election - FIRST_LISTED_ELECTION];
  return from === undefined ? [] : [{ from, to: SHUGIIN_ELECTIONS[election - FIRST_LISTED_ELECTION + 1] ?? "9999-12-31" }];
}

/** 参院の任期 6 年。改選の年によって 7 月のどこで替わるかが違うので、どの年でも任期の内側になる日で切る。 */
const sangiinSeat = (year: number): { from: string; to: string } => ({ from: `${year}-07-29`, to: `${year + 6}-07-01` });
const isRegularSangiinYear = (year: number): boolean => year % 3 === 2022 % 3;

/** 「当選六回（46 47 48 49 50 51）」「参二回（20補22）」。補・繰の付く回は通常の選挙ではないので除く。 */
function electionNumbers(text: string, label: "当選" | "参"): number[] {
  const list = new RegExp(`${label}[一二三四五六七八九十]+回\\(([\\d補繰\\s]+)\\)`).exec(text)?.[1] ?? "";
  return [...list.matchAll(/(\d+)([補繰]?)/g)].filter((m) => m[2] === "").map((m) => Number(m[1]));
}

export function parseShugiinProfile(html: string, sourceUrl: string): MemberProfile {
  const text = (parse(html).querySelector("#contents")?.text ?? "").normalize("NFKC");
  if (!text.includes("選出")) throw new Error(`${sourceUrl}: 衆院のプロフィールとして読めません`);
  const seated = [
    ...electionNumbers(text, "当選").flatMap(shugiinSeat),
    // 参院の通常選挙は 3 年ごとで、第26回が 2022 年。
    ...electionNumbers(text, "参").map((n) => sangiinSeat(2022 + 3 * (n - 26))),
  ];
  return { sourceUrl, seated, text: text.replace(/\s+/g, "") };
}

export function parseSangiinProfile(html: string, sourceUrl: string): MemberProfile {
  const root = parse(html);
  for (const el of root.querySelectorAll("script, style")) el.remove();
  const page = root.text.normalize("NFKC").replace(/\s+/g, "");
  const text = page.slice(Math.max(0, page.indexOf("選挙種類")));
  // 「…選出／平成28年、令和4年／当選 2 回」。元号は変わったときだけ書かれる。
  const years = /選出\/([^/]+)\/当選/.exec(text)?.[1];
  if (years === undefined) throw new Error(`${sourceUrl}: 参院のプロフィールとして読めません`);
  const ERA: Readonly<Record<string, number>> = { 昭和: 1925, 平成: 1988, 令和: 2018 };
  let base = Number.NaN;
  const seated: MemberProfile["seated"] = [];
  for (const [, era, n] of years.matchAll(/(昭和|平成|令和)?(元|\d+)年/g)) {
    if (era) base = ERA[era];
    const year = base + (n === "元" ? 1 : Number(n));
    if (isRegularSangiinYear(year)) seated.push(sangiinSeat(year));
  }
  return { sourceUrl, seated, text };
}

/** 参院の現在の名簿から、議員 id → プロフィール URL。元議員のプロフィールは公開されていない（404）ので載らない。 */
export function sangiinProfileUrls(html: string, listUrl: string): Map<Member["id"], string> {
  return new Map(parse(html).querySelectorAll('a[href*="/profile/"]').flatMap((a) => {
    const href = a.getAttribute("href")!;
    const profileId = /profile\/(\d{7})\.htm$/.exec(href)?.[1];
    return profileId ? [[memberIdFromProfileId(profileId), new URL(href, listUrl).href] as const] : [];
  }));
}

/** 衆院の名簿 1 ページから、議員 id → プロフィール URL。番号は総選挙ごとに振り直されるので毎回名簿から引く。 */
export function shugiinProfileUrls(html: string, listUrl: string): Map<Member["id"], string> {
  const out = new Map<string, string>();
  for (const a of parse(html).querySelectorAll('a[href*="itdb_giinprof.nsf/html/profile/"]')) {
    const kana = a.closest("td")?.nextElementSibling?.text;
    if (kana !== undefined) out.set(memberIdFromName(a.text.replace(/\s*君\s*$/, ""), kana), new URL(a.getAttribute("href")!, listUrl).href);
  }
  return out;
}

export const wasSeated = (p: MemberProfile, date: string): boolean => p.seated.some((s) => s.from <= date && date < s.to);

/**
 * 略歴に同じ役職が書かれているか。
 *
 * 見るのは職の名前だけ（「○○担当」は党の役職とも重なるので使わない）。「財務大臣」は「財務大臣政務官」に、
 * 「環境大臣」は「環境大臣秘書官」「環境大臣表彰」に当たらない。野党の「次の内閣」の役職は落とす。
 */
export function mentionsPost(p: MemberProfile, roles: readonly string[]): boolean {
  const text = p.text.replace(/[^○〇。、]*(?:ネクスト|次の内閣|シャドー|影の)[^○〇。]*/g, "");
  return roles.flatMap(postNames).some((post) =>
    text.split(post).slice(1).some((after) => !/^(?:政務官|秘書|補佐|表彰|賞|感謝)/.test(after)));
}

/** 「防衛副大臣」「兼内閣府副大臣」→ 略歴で探す形。「環境大臣政務官」は「環境政務官」とも書かれる。 */
function postNames(role: string): string[] {
  return role.normalize("NFKC").replace(/\s+/g, "").replace(/[〔]/g, "(").replace(/[〕]/g, ")").split("兼").flatMap((r) => {
    const special = /^内閣府特命担当大臣\(([^()]+)\)$/.exec(r);
    if (special) return [r, `${special[1]}担当大臣`];
    if (!/(?:大臣|政務官|長官|国家公安委員会委員長)$/.test(r)) return [];
    return r.endsWith("大臣政務官") ? [r, r.replace(/大臣政務官$/, "政務官")] : [r];
  });
}
