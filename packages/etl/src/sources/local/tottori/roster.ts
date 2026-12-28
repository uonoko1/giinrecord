import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText, resolveTottoriUrl, toIsoDate, TOTTORI_ASSEMBLY, TOTTORI_ROSTER_URL } from "./site.ts";

/**
 * 鳥取県議会 議員名簿（五十音順。Issue #184）。1 ページに全議員が並ぶ。
 * 議員ごとに p.CreatedDate（項目の掲載日）→ h2.Title の a（「姓　名（かな）」→ /item/{番号}.htm）→ p.Status のカテゴリのリンク。
 * カテゴリは 選挙区（…選挙区）・委員会（…委員会）・会派（それ以外）。会派がちょうど 1 つに決まらなければ例外（推定しない）。
 * id は項目の番号から作る（氏名からは作らない）。ページ自体に掲載日が無いので、as-of は項目の掲載日のうち最新。
 */
export { TOTTORI_ROSTER_URL };

export interface Roster {
  members: LocalMember[];
  /** 項目の掲載日のうち最新（ISO） */
  asOf: string;
}

interface Entry {
  slug: string;
  name: string;
  kana: string;
  profileUrl: string;
  categories: string[];
  date: string;
}

const NAME_KANA = /^(.+?)（(.+?)）$/;
const ITEM = /\/item\/(\d+)\.htm$/;
const DISTRICT = /選挙区$/;
const COMMITTEE = /委員会$/;

/** h2 から dir の向きに、次の h2 より手前にある p.{className}。 */
function siblingParagraph(h2: HTMLElement, dir: "previousElementSibling" | "nextElementSibling", className: string): HTMLElement | undefined {
  for (let el = h2[dir]; el && el.tagName !== "H2"; el = el[dir]) {
    if (el.tagName === "P" && el.classNames.includes(className)) return el;
  }
  return undefined;
}

function readEntry(h2: HTMLElement, a: HTMLElement): Entry {
  const profileUrl = resolveTottoriUrl(a.getAttribute("href") ?? "", TOTTORI_ROSTER_URL);
  const item = profileUrl.match(ITEM);
  if (!item) throw new Error(`profile link is not /item/{番号}.htm: ${profileUrl}`);
  const title = cleanText(a.text);
  const nameKana = title.match(NAME_KANA);
  if (!nameKana) throw new Error(`${title}: cannot read 氏名（かな）`);
  const created = siblingParagraph(h2, "previousElementSibling", "CreatedDate");
  const date = created && toIsoDate(cleanText(created.text));
  if (!date) throw new Error(`${title}: 掲載日 (p.CreatedDate) not found`);
  const status = siblingParagraph(h2, "nextElementSibling", "Status");
  if (!status) throw new Error(`${title}: categories (p.Status) not found`);
  return {
    slug: `item_${item[1]}`,
    name: nameKana[1],
    kana: nameKana[2],
    profileUrl,
    categories: status.querySelectorAll("a").map((x) => cleanText(x.text)),
    date,
  };
}

function toMember(e: Entry, asOf: string): LocalMember {
  const districts = e.categories.filter((c) => DISTRICT.test(c));
  const groups = e.categories.filter((c) => !DISTRICT.test(c) && !COMMITTEE.test(c));
  if (districts.length !== 1) throw new Error(`${e.name}: 選挙区 must be exactly one category, got ${JSON.stringify(districts)}`);
  if (groups.length !== 1) throw new Error(`${e.name}: 会派 (a category that is neither 選挙区 nor 委員会) must be exactly one, got ${JSON.stringify(groups)}`);
  return {
    id: `p_${TOTTORI_ASSEMBLY.prefCode}_${e.slug}`,
    assemblyId: TOTTORI_ASSEMBLY.id,
    name: e.name,
    kana: e.kana,
    group: groups[0],
    district: districts[0],
    profileUrl: e.profileUrl,
    current: true,
    asOf,
    sourceUrl: TOTTORI_ROSTER_URL,
    counts: { rollcalls: 0 },
  };
}

export function parseRoster(html: string): Roster {
  const root = parse(html);
  const contents = root.querySelector("#ContentPane") ?? root;
  const entries: Entry[] = [];
  for (const h2 of contents.querySelectorAll("h2.Title")) {
    const a = h2.querySelector("a");
    if (a) entries.push(readEntry(h2, a));
  }
  if (entries.length === 0) throw new Error("no members found in roster page");
  const asOf = entries.map((e) => e.date).sort().at(-1)!;
  const seen = new Set<string>();
  const members = entries.map((e) => {
    if (seen.has(e.slug)) throw new Error(`${e.name} (${e.slug}) listed twice`);
    seen.add(e.slug);
    return toMember(e, asOf);
  });
  return { members, asOf };
}
