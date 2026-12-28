import { parse } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { AKITA_ASSEMBLY, AKITA_ROSTER_URL, cleanText, isoDate, resolveAkitaUrl } from "./site.ts";

/**
 * 秋田県議会の議員名簿（Issue #759）。`/doc/2018042300017/` の 1 ページに 4 つの一覧がある。
 *   - `#gojuon`   五十音別。41 人。これを名簿の実体とする
 *   - `#senkyoku` 選挙区別。`<h4>秋田市 （１２人）</h4>` ＋ 表
 *   - `#iinkai`   委員会別。読まない（委員会は採決の記録ではない）
 *   - `#kaiha`    会派別。`<h4>自由民主党（27人）</h4>` ＋ 表
 *
 * 一覧どうしは氏名ではなくプロフィールの URL（`/profile/{13桁}/`。実測 41 / 41）で突き合わせ、
 * id もそのファイル名から作る。氏名は字がぶれる（青森 #529 と同じ判断）。
 *
 * 会派別一覧では `川邉隼之介` が 1 つの `<td>` の中で `川邉` `隼` `之介` の 3 つの `<a>` に割れていて、
 * うち 2 つが `http://`、1 つが `https://` を指す（実測 2026-09-13）。`<a>` ごとに数えると 1 人が 3 人になり、
 * URL をそのまま鍵にすると 2 つの鍵になる。だから `<td>` 1 つ ＝ 議員 1 人として `<a>` のテキストを繋ぎ、
 * URL は `resolveAkitaUrl` で `https:` に寄せる。五十音別では 1 つの `<a>` なので同じ氏名になる（実測）。
 *
 * 選挙区の `（１２人）` は定数（ページの注記 `※カッコ内は各選挙区定数`）。合計 43 に対して載るのは 41 人（欠員 2）。
 * 定数を議員数として使わない（大分 #617 の罠）ので、選挙区の人数の検算は置けない。代わりに 3 つの一覧に同じ 41 人が
 * 居ること（1 人の読み落としでも必ず落ちる）と、会派の見出しの人数（青森 #750 と同じ）を検算にする。
 *
 * kana は空にする。議員紹介ページにふりがなは無く（`<rt>` も併記も無い）、URL も連番で氏名の情報を持たない。プロフィールページには
 * あるかもしれないが、毎月 41 リクエスト増えるので取りに行かない（青森 #750 と同じ判断）。空は「比較できない」で
 * あって「壊れている」ではないので、かなとの比の検算（#632）はこの議会では効かない。
 */
export interface Roster {
  members: LocalMember[];
  /** 名簿ページの公開日（`<p class="publishedAt">`）。ページに日付があるので取得日で代用しない */
  asOf: string;
}

const PUBLISHED_AT = /(\d{4})年(\d{1,2})月(\d{1,2})日/;
const PROFILE_ID = /\/profile\/(\d+)\/?$/;
/** 「自由民主党（27人）」「秋田市 （１２人）」。人数は全角の本も半角の本もある */
const COUNTED_HEADING = /^(.+?)[（(]([\d０-９]+)人[）)]$/;

/** ページの中の並び順。どのアンカーも 1 回ずつ出る（実測）。`giin` は会派別一覧の終わりを決めるためだけに使う */
const ANCHORS = ["gojuon", "senkyoku", "iinkai", "kaiha", "giin"] as const;

type SectionEntry = { profileUrl: string; name: string; heading: string };

export function parsePublishedAt(html: string): string {
  const m = parse(html).querySelector("p.publishedAt")?.text.match(PUBLISHED_AT);
  if (!m) throw new Error(`${AKITA_ROSTER_URL}: 公開日が読めない`);
  return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** `<article class="contentGpArticleDoc">` の中だけを読む（ヘッダ・サイドバー・フッタを読まない）。 */
function articleBody(html: string): string {
  const art = parse(html).querySelector("article.contentGpArticleDoc");
  if (!art) throw new Error(`${AKITA_ROSTER_URL}: 記事本文が見つからない`);
  return art.innerHTML;
}

/** アンカー `id` から、後に続くアンカーのうち最初に現れるものの手前まで。 */
function section(body: string, id: (typeof ANCHORS)[number]): string {
  const start = body.indexOf(`id="${id}"`);
  if (start < 0) throw new Error(`${AKITA_ROSTER_URL}: 一覧 ${id} が無い`);
  const ends = ANCHORS.slice(ANCHORS.indexOf(id) + 1)
    .map((n) => body.indexOf(`id="${n}"`, start))
    .filter((i) => i > start);
  return body.slice(start, Math.min(body.length, ...ends));
}

/** `<td>` 1 つ ＝ 議員 1 人。見出しの無い一覧（`"none"`）では heading が空。 */
export function parseSection(html: string, headingTag: "h4" | "none"): SectionEntry[] {
  const out: SectionEntry[] = [];
  let heading = "";
  for (const node of parse(`<div>${html}</div>`).querySelectorAll(headingTag === "h4" ? "h4, td" : "td")) {
    if (node.tagName === "H4") { heading = cleanText(node.text); continue; }
    const links = node.querySelectorAll("a").filter((a) => PROFILE_ID.test(a.getAttribute("href") ?? ""));
    if (links.length === 0) continue;
    const urls = new Set(links.map((a) => resolveAkitaUrl(a.getAttribute("href")!, AKITA_ROSTER_URL)));
    // 1 つの <td> に 2 人という本は無いが、出たら黙って 1 人にしない
    if (urls.size !== 1) throw new Error(`${AKITA_ROSTER_URL}: 1 つの td に ${urls.size} 人ぶんのリンクがある（${[...urls].join(" ")}）`);
    const name = cleanText(links.map((a) => a.text).join(""));
    if (name === "") continue;
    out.push({ profileUrl: [...urls][0], name, heading });
  }
  return out;
}

/** 見出しから「（N人）」を外す。N が読めない見出しは原文のまま名前にする。 */
function splitHeading(heading: string): { name: string; count: number | undefined } {
  const m = heading.match(COUNTED_HEADING);
  return m ? { name: m[1].trim(), count: Number(m[2].normalize("NFKC")) } : { name: heading, count: undefined };
}

export function parseRoster(html: string): Roster {
  const asOf = parsePublishedAt(html);
  const body = articleBody(html);
  // 五十音別の見出しは `あ` `か` … なので読まない
  const gojuon = parseSection(section(body, "gojuon"), "none");
  const districts = parseSection(section(body, "senkyoku"), "h4");
  const groups = parseSection(section(body, "kaiha"), "h4");
  if (gojuon.length === 0) throw new Error(`${AKITA_ROSTER_URL}: 五十音別一覧に議員が 1 人も居ない`);

  // 選挙区の人数は定数なので捨てる
  const districtOf = new Map(districts.map((d) => [d.profileUrl, splitHeading(d.heading).name]));
  const groupOf = new Map<string, string>();
  const declared = new Map<string, number>();
  for (const g of groups) {
    const { name, count } = splitHeading(g.heading);
    groupOf.set(g.profileUrl, name);
    if (count !== undefined) declared.set(name, count);
  }

  // 一覧が食い違えば止める。読み落としたまま unmatched.json が膨らむより、止まるほうがよい
  const members: LocalMember[] = [];
  const ids = new Set<string>();
  for (const p of gojuon) {
    const file = p.profileUrl.match(PROFILE_ID);
    if (!file) throw new Error(`プロフィールの URL が読めない: ${p.profileUrl}`);
    const id = `p_${AKITA_ASSEMBLY.prefCode}_${file[1]}`;
    if (ids.has(id)) throw new Error(`${p.profileUrl} が名簿に 2 回出た`);
    ids.add(id);
    const district = districtOf.get(p.profileUrl);
    if (district === undefined) throw new Error(`選挙区別一覧に ${p.profileUrl}（${p.name}）が無い`);
    const group = groupOf.get(p.profileUrl);
    if (group === undefined) throw new Error(`会派別一覧に ${p.profileUrl}（${p.name}）が無い`);
    members.push({
      id,
      assemblyId: AKITA_ASSEMBLY.id,
      name: p.name,
      // ローマ字からも起こさない（#569）
      kana: "",
      group,
      district,
      profileUrl: p.profileUrl,
      current: true,
      asOf,
      sourceUrl: AKITA_ROSTER_URL,
      counts: { rollcalls: 0 },
    });
  }
  // 選挙区別・会派別の側にだけ居る議員も捕まえる（片側だけの検算にしない）
  if (districtOf.size !== members.length) throw new Error(`五十音別 ${members.length} 人 / 選挙区別 ${districtOf.size} 人 で数が合わない`);
  if (groupOf.size !== members.length) throw new Error(`五十音別 ${members.length} 人 / 会派別 ${groupOf.size} 人 で数が合わない`);
  // かなの検算（#632）が使えないぶん、会派の見出しの人数で守る
  for (const [group, count] of declared) {
    const n = members.filter((m) => m.group === group).length;
    if (n !== count) throw new Error(`会派 ${group}: 見出しは ${count} 人だが ${n} 人しか読めない`);
  }
  return { members, asOf };
}
