import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText, resolveShimaneUrl, SHIMANE_ASSEMBLY, SHIMANE_ROSTER_URL, warekiYear } from "./site.ts";

/**
 * 島根県議会 議員名簿（選挙区別）（Issue #221）。
 *   /gikai/gaido/meibo/tiku.html      選挙区の表（12 選挙区へのリンク）。Assembly.sourceUrl。
 *   /gikai/gaido/meibo/{選挙区}.html  議員 1 人ぶんが 1 セル（td / th。1 人区は表が無く div のまま）で、
 *                                     ふりがな・氏名（プロフィールへのリンク）・所属会派が <p> と <br> で並ぶ。
 * 「議員名別名簿」「会派別名簿」は PDF だが、選挙区・ふりがな・会派が 1 ページで揃うのは選挙区別ページなので
 * こちらを名簿にする（PDF の役職つきレイアウトを推定で読まない）。
 *
 * id はプロフィールページ（/simeibetu/{slug}.html）の slug から `p_32_{slug}`。氏名からは作らない。
 * 掲載日は選挙区ページの「（令和5年5月17日現在）」（caption か本文の <p>）のうち最新。取得日で代用しない。
 */
export { SHIMANE_ROSTER_URL };

/** tiku.html の表の並び順。取得順を固定し、ページが増減したら気づけるようにする。 */
export const DISTRICT_PAGES = [
  { district: "松江", slug: "matsue", path: "/gikai/gaido/meibo/matsue.html" },
  { district: "浜田", slug: "hamada", path: "/gikai/gaido/meibo/hamada.html" },
  { district: "出雲", slug: "izumo", path: "/gikai/gaido/meibo/izumo.html" },
  { district: "益田", slug: "masuda", path: "/gikai/gaido/meibo/masuda.html" },
  { district: "大田", slug: "ooda", path: "/gikai/gaido/meibo/ooda.html" },
  { district: "安来", slug: "yasugi", path: "/gikai/gaido/meibo/yasugi.html" },
  { district: "江津", slug: "goutu", path: "/gikai/gaido/meibo/goutu.html" },
  { district: "雲南・飯石", slug: "unnan", path: "/gikai/gaido/meibo/unnan.html" },
  { district: "仁多", slug: "nita", path: "/gikai/gaido/meibo/nita.html" },
  { district: "邑智", slug: "outi", path: "/gikai/gaido/meibo/outi.html" },
  { district: "鹿足", slug: "kanoashi", path: "/gikai/gaido/meibo/kanoashi.html" },
  { district: "隠岐", slug: "oki", path: "/gikai/gaido/meibo/oki.html" },
] as const;

export interface DistrictLink {
  district: string;
  url: string;
}

export interface DistrictPage {
  members: LocalMember[];
  /** 1 人区のページには掲載日が無いこともある */
  asOf: string | undefined;
}

export interface Roster {
  members: LocalMember[];
  asOf: string;
}

const PROFILE_LINK = "a[href*='/simeibetu/']";
const PROFILE = /\/gikai\/gaido\/meibo\/simeibetu\/([\w-]+)\.html$/;
const AS_OF = /[（(](令和|平成)(\d+|元)年(\d{1,2})月(\d{1,2})日現在[）)]/;
const KANA = /^[ぁ-ゖー\s]+$/;
/** 1 人区は表が無く、ページの見出しもセルの中に入る。会派として読まないために落とす。 */
const HEADING = /選挙区島根県議会議員（写真）一覧/;

function pageContent(html: string, baseUrl: string): HTMLElement {
  const contents = parse(html).querySelector("#page-content");
  if (!contents) throw new Error(`${baseUrl}: #page-content not found`);
  return contents;
}

function asOfOf(text: string): string | undefined {
  const m = text.match(AS_OF);
  return m ? `${warekiYear(m[1], m[2])}-${m[3].padStart(2, "0")}-${m[4].padStart(2, "0")}` : undefined;
}

export function parseDistrictIndex(html: string, baseUrl: string): DistrictLink[] {
  const table = pageContent(html, baseUrl)
    .querySelectorAll("table")
    .find((t) => cleanText(t.querySelector("caption")?.text ?? "") === "選挙区");
  if (!table) throw new Error(`${baseUrl}: 選挙区 table not found`);
  const districts: DistrictLink[] = [];
  for (const a of table.querySelectorAll("a")) {
    const district = cleanText(a.text);
    if (district === "") continue;
    const url = resolveShimaneUrl(a.getAttribute("href") ?? "", baseUrl);
    if (districts.some((d) => d.url === url)) throw new Error(`${baseUrl}: duplicate district page ${url}`);
    districts.push({ district, url });
  }
  if (districts.length === 0) throw new Error(`${baseUrl}: no district pages found`);
  return districts;
}

/** 表が無いページ（1 人区）は #page-content 全体を 1 人ぶんとみなす。 */
function memberCells(contents: HTMLElement): HTMLElement[] {
  const cells = contents.querySelectorAll("td, th").filter((c) => c.querySelector(PROFILE_LINK));
  if (cells.length > 0) return cells;
  return contents.querySelector(PROFILE_LINK) ? [contents] : [];
}

/**
 * <br> と段落の境目だけで行に割る。ソースの改行は区切りにしない
 * （ふりがなが <span> ごとに改行されている人（角智子）を割らないため）。
 */
function cellLines(cell: HTMLElement): string[] {
  return cell.innerHTML
    .replace(/[\r\n]+/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|td|th|h\d|li|tr)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .split("\n")
    .map(cleanText);
}

/**
 * プロフィールへのリンクが氏名。残りの行のうち、ひらがなだけの行がふりがな、それ以外が会派（原文のまま）。
 * どちらも 1 つに決まらなければ例外（推定しない）。
 */
export function parseDistrictPage(html: string, baseUrl: string, district: string): DistrictPage {
  const contents = pageContent(html, baseUrl);
  const asOf = asOfOf(cleanText(contents.text));
  const members: LocalMember[] = [];
  for (const cell of memberCells(contents)) {
    const a = cell.querySelector(PROFILE_LINK);
    if (!a) continue;
    const profileUrl = resolveShimaneUrl(a.getAttribute("href") ?? "", baseUrl);
    const slug = profileUrl.match(PROFILE)?.[1];
    if (!slug) throw new Error(`${baseUrl}: profile link is not /gikai/gaido/meibo/simeibetu/{slug}.html: ${profileUrl}`);
    const name = cleanText(a.text);
    if (name === "") throw new Error(`${baseUrl}: profile link ${profileUrl} has no name`);
    const lines = cellLines(cell).filter((l) => l !== "" && l !== name && !AS_OF.test(l) && !HEADING.test(l));
    const kana = lines.filter((l) => KANA.test(l)).map((l) => l.replace(/\s/g, ""));
    const groups = lines.filter((l) => !KANA.test(l));
    if (kana.length !== 1) throw new Error(`${baseUrl} ${name}: expected 1 ふりがな line, got ${JSON.stringify(kana)}`);
    if (groups.length !== 1) throw new Error(`${baseUrl} ${name}: expected 1 所属会派 line, got ${JSON.stringify(groups)}`);
    members.push({
      id: `p_${SHIMANE_ASSEMBLY.prefCode}_${slug}`,
      assemblyId: SHIMANE_ASSEMBLY.id,
      name,
      kana: kana[0],
      group: groups[0],
      district,
      profileUrl,
      current: true,
      // 名簿全体の掲載日は parseRoster が決めて上書きする
      asOf: asOf ?? "",
      sourceUrl: baseUrl,
      counts: { rollcalls: 0 },
    });
  }
  if (members.length === 0) throw new Error(`${baseUrl}: no members found`);
  return { members, asOf };
}

export function parseRoster(pages: readonly { district: string; url: string; html: string }[]): Roster {
  const members: LocalMember[] = [];
  const pageOf = new Map<string, string>();
  const asOfs: string[] = [];
  for (const p of pages) {
    const page = parseDistrictPage(p.html, p.url, p.district);
    if (page.asOf) asOfs.push(page.asOf);
    for (const m of page.members) {
      const before = pageOf.get(m.id);
      if (before) throw new Error(`${m.name} (${m.id}) listed twice: ${before} and ${p.url}`);
      pageOf.set(m.id, p.url);
      members.push(m);
    }
  }
  if (members.length === 0) throw new Error("no members found in the district pages");
  if (asOfs.length === 0) throw new Error("名簿の掲載日（（令和N年M月D日現在））not found on any district page");
  const asOf = asOfs.reduce((a, b) => (a > b ? a : b));
  return { members: members.map((m) => ({ ...m, asOf })), asOf };
}
