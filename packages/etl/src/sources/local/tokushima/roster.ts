import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText, resolveTokushimaUrl, TOKUSHIMA_ASSEMBLY, TOKUSHIMA_ORIGIN } from "./site.ts";

/**
 * 徳島県議会 議員紹介（Issue #183）。会派別と選挙区別の 2 ページを突き合わせて 1 人分にする。
 * id はプロフィールページ（/gikai/giin/{slug}/）の slug から作る（氏名からは作らない）。
 * 2 ページで人や所属会派が食い違えば例外（どちらを正とするか推定しない）。
 * ページに掲載日が無いので as-of は呼び出し側（取得日）が渡す。
 */
export const ROSTER_URLS = {
  kaihabetu: `${TOKUSHIMA_ORIGIN}/gikai/giin/kaihabetu/`,
  senkyoku: `${TOKUSHIMA_ORIGIN}/gikai/giin/senkyoku/`,
} as const;

export interface RosterPages {
  kaihabetu: string;
  senkyoku: string;
}

export interface Roster {
  members: LocalMember[];
  /** 会派別ページの「※定数38名」 */
  seats: number;
  asOf: string;
}

interface Link {
  slug: string;
  profileUrl: string;
  text: string;
  /** リンク直後の ul（選挙区別の「所属会派：」「当選回数：」） */
  details: string[];
}

const SLUG = /\/gikai\/giin\/([A-Za-z0-9_-]+)\/$/;
const GROUP_HEADING = /^(.+?)（(\d+)人）$/;
const DISTRICT_HEADING = /^(.+?)\s*選挙区（(\d+)人）$/;
const KANA_TEXT = /^(.+?)\s*[（(](.+?)[）)]$/;
const GROUP_PREFIX = "所属会派：";

function memberLinks(el: HTMLElement, baseUrl: string): Link[] {
  return el.querySelectorAll("a").flatMap((a) => {
    const href = a.getAttribute("href") ?? "";
    // 会派ホームページ（外部サイト）や「会派別 議員紹介はこちら」などの案内リンクは議員ではない（取得もしない）
    if (!SLUG.test(href.trim())) return [];
    const profileUrl = resolveTokushimaUrl(href, baseUrl);
    const ul = a.nextElementSibling?.tagName === "UL" ? a.nextElementSibling : undefined;
    const details = ul ? ul.querySelectorAll("li").map((li) => cleanText(li.text)) : [];
    return [{ slug: profileUrl.match(SLUG)![1], profileUrl, text: cleanText(a.text), details }];
  });
}

/**
 * 見出し「…（N人）」に当たる h3 ごとに、その節の議員リンクと見出しの一致を返す。見出しに当たらない h3 は飛ばす。
 * N は実際のリンク数と一致しなければならない（原文の整合）。
 */
function* countedSections(html: string, baseUrl: string, heading: RegExp): Generator<{ match: RegExpMatchArray; links: Link[] }> {
  const sections = parse(html)
    .querySelectorAll("h3")
    .map((h) => {
      const links: Link[] = [];
      // h3 は <div class="block"><div class="heading"><h3> の中。後ろの block を、次の h3 を含む block の手前まで読む
      for (let block = h.closest(".block")?.nextElementSibling ?? null; block && !block.querySelector("h3"); block = block.nextElementSibling) {
        links.push(...memberLinks(block, baseUrl));
      }
      return { text: cleanText(h.text), links };
    });
  for (const { text, links } of sections) {
    const match = text.match(heading);
    if (!match) continue;
    if (links.length !== Number(match[2])) throw new Error(`${text}: ${links.length} members listed`);
    yield { match, links };
  }
}

export function parseRoster(pages: RosterPages, opts: { asOf: string }): Roster {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.asOf)) throw new Error(`asOf must be ISO date: ${opts.asOf}`);
  const seatsMatch = pages.kaihabetu.match(/※定数(\d+)名/);
  if (!seatsMatch) throw new Error("会派別: 定数 not found");
  const seats = Number(seatsMatch[1]);

  const byGroup = new Map<string, { profileUrl: string; name: string; group: string }>();
  for (const { match, links } of countedSections(pages.kaihabetu, ROSTER_URLS.kaihabetu, GROUP_HEADING)) {
    for (const l of links) {
      if (byGroup.has(l.slug)) throw new Error(`${l.text} (${l.slug}) listed twice in 会派別`);
      byGroup.set(l.slug, { profileUrl: l.profileUrl, name: l.text, group: match[1] });
    }
  }
  if (byGroup.size === 0) throw new Error("会派別: no members found");

  const byDistrict = new Map<string, { district: string; kana: string; group: string }>();
  for (const { match, links } of countedSections(pages.senkyoku, ROSTER_URLS.senkyoku, DISTRICT_HEADING)) {
    for (const l of links) {
      const kana = l.text.match(KANA_TEXT);
      if (!kana) throw new Error(`選挙区別: cannot read 氏名（ふりがな） from "${l.text}"`);
      const group = l.details.find((d) => d.startsWith(GROUP_PREFIX));
      if (!group) throw new Error(`選挙区別: 所属会派 not found for ${l.text}`);
      if (byDistrict.has(l.slug)) throw new Error(`${l.text} (${l.slug}) listed twice in 選挙区別`);
      byDistrict.set(l.slug, { district: `${match[1]}選挙区`, kana: cleanText(kana[2]), group: group.slice(GROUP_PREFIX.length).trim() });
    }
  }

  const members: LocalMember[] = [...byGroup].map(([slug, g]) => {
    const d = byDistrict.get(slug);
    if (!d) throw new Error(`${g.name} (${slug}) is in 会派別 but not in 選挙区別`);
    if (d.group !== g.group) throw new Error(`${g.name} (${slug}): 所属会派 "${d.group}" in 選挙区別 but "${g.group}" in 会派別`);
    return {
      id: `p_${TOKUSHIMA_ASSEMBLY.prefCode}_${slug}`,
      assemblyId: TOKUSHIMA_ASSEMBLY.id,
      name: g.name,
      kana: d.kana,
      group: g.group,
      district: d.district,
      profileUrl: g.profileUrl,
      current: true,
      asOf: opts.asOf,
      sourceUrl: ROSTER_URLS.kaihabetu,
      counts: { rollcalls: 0 },
    };
  });
  for (const slug of byDistrict.keys()) if (!byGroup.has(slug)) throw new Error(`${slug} is in 選挙区別 but not in 会派別`);
  if (members.length > seats) throw new Error(`${members.length} members exceed 定数 ${seats}`);
  return { members, seats, asOf: opts.asOf };
}
