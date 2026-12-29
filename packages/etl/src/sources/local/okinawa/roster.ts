import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText, OKINAWA_ASSEMBLY, OKINAWA_ROSTER_URL, resolveOkinawaUrl } from "./site.ts";

/**
 * 沖縄県議会の議員名簿（五十音順。#774）。
 *
 * ```html
 * <span class="idnumber">ページ番号1029769</span>　更新日　2026年3月26日
 * <table><caption>あ</caption>
 *   <tr><th>氏名</th><th>会派</th><th>選挙区</th><th>所属委員会</th></tr>
 *   <tr><td><ul><li><a href="…/1029780/1029819.html">新垣　光栄 （あらかき　こうえい）</a></li></ul></td>
 *       <td>立憲・無所属の会</td><td>中頭郡</td><td>…</td></tr>
 * ```
 *
 * - id は議員ごとの紹介ページの番号（`1029819`）から作る。紹介ページ（写真と経歴）は開かない。
 * - 括弧のあとに役職（`沖縄県議会副議長`）が続く議員がいる。
 * - 名簿は 1 枚だけで、辞めた議員は残らない。前の会期にだけ出る議員は「未照合」になる。
 */
export interface Roster {
  members: LocalMember[];
  /** ページの更新日（ISO） */
  asOf: string;
}

const UPDATED = /更新日\s*(\d{4})年(\d{1,2})月(\d{1,2})日/;
const NAME_KANA = /^([^（(]+)[（(]([ぁ-ゖー\s]+)[）)]/;
const PROFILE_ID = /\/1029780\/(\d+)\.html$/;
const HEADERS = "氏名｜会派｜選挙区｜所属委員会";

const fail = (why: string): never => {
  throw new Error(`${OKINAWA_ROSTER_URL}: ${why}`);
};

function asOfOf(article: HTMLElement): string {
  const [, y, m, d] = UPDATED.exec(cleanText(article.querySelector("p.update")?.text ?? "")) ?? fail("更新日が読めない");
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

export function parseRoster(html: string): Roster {
  const article = parse(html).querySelector("article#content") ?? fail("本文（article#content）が無い");
  const asOf = asOfOf(article);
  const members = article.querySelectorAll("table").flatMap((table) => {
    const header = table.querySelectorAll("th").map((th) => cleanText(th.text)).join("｜");
    if (header !== HEADERS) fail(`表の見出しが「${HEADERS}」ではない（${header}）`);
    return table.querySelectorAll("tr").filter((tr) => tr.querySelector("td")).map((tr) => memberOf(tr, asOf));
  });
  if (members.length === 0) fail("議員が 1 人も読めない");
  if (new Set(members.map((m) => m.id)).size !== members.length) fail("同じ紹介ページの議員が 2 人居る");
  return { members, asOf };
}

function memberOf(tr: HTMLElement, asOf: string): LocalMember {
  const link = tr.querySelector("td a") ?? fail(`紹介ページへのリンクが無い行（${cleanText(tr.text)}）`);
  const [, name, kana] = NAME_KANA.exec(cleanText(link.text)) ?? fail(`氏名とふりがなが読めない（${cleanText(link.text)}）`);
  const profileUrl = resolveOkinawaUrl(link.getAttribute("href") ?? "", OKINAWA_ROSTER_URL);
  const [, page] = PROFILE_ID.exec(profileUrl) ?? fail(`${name} の紹介ページの番号が読めない（${profileUrl}）`);
  const [group, district] = tr.querySelectorAll("td").slice(1).map((td) => cleanText(td.text));
  if (!group || !district) fail(`${name} の会派か選挙区が空`);
  return {
    id: `p_${OKINAWA_ASSEMBLY.prefCode}_${page}`,
    assemblyId: OKINAWA_ASSEMBLY.id,
    name: name.trim(),
    kana: kana.trim(),
    group,
    district,
    profileUrl,
    current: true,
    asOf,
    sourceUrl: OKINAWA_ROSTER_URL,
    counts: { rollcalls: 0 },
  };
}
