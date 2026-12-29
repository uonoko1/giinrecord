import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText } from "../okinawa/site.ts";
import { KUMAMOTO_ASSEMBLY, KUMAMOTO_ROSTER_URL, resolveKumamotoUrl } from "./site.ts";

/**
 * 熊本県議会の全議員名簿（会派別。#781）。
 *
 * ```html
 * <span>更新日：2026年12月26日更新</span>
 * <tr><td>自由民主党</td><td><a href="/site/gikai/8055.html">高野洋介</a>（注2）</td><td>タカノ　ヨウスケ</td><td>八代市</td><td>…期</td></tr>
 * （注2）正確には「高」は「はしご高」。
 * ```
 *
 * - id は議員ごとの紹介ページの番号（`8055`）から作る。紹介ページは開かない。
 * - 氏名は名簿の字のまま出す。注記のある 6 人は PDF と字が違う（`高`／`髙`）が、突き合わせの鍵が寄せる（`name-match.ts`）。
 * - 名簿は 1 枚だけで、辞めた議員は残らない。前の会期にだけ出る議員は「未照合」になる。
 */
export interface Roster {
  members: LocalMember[];
  /** ページの更新日（ISO） */
  asOf: string;
}

const HEADERS = "会派｜氏名｜フリガナ｜選挙区｜期数";

const fail = (why: string): never => {
  throw new Error(`${KUMAMOTO_ROSTER_URL}: ${why}`);
};

const cellTexts = (tr: HTMLElement): string[] => tr.querySelectorAll("th, td").map((c) => cleanText(c.text));

/** ほかの県の `kana` と同じひらがなにする */
const toHiragana = (s: string): string => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

export function parseRoster(html: string): Roster {
  const body = parse(html);
  const [, y, m, d] = /更新日：(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(body.text) ?? fail("更新日が読めない");
  const asOf = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const [header, ...rows] = body.querySelector("#main_body table")?.querySelectorAll("tr") ?? fail("名簿の表が無い");
  if (cellTexts(header).join("｜") !== HEADERS) fail(`表の見出しが「${HEADERS}」ではない（${cellTexts(header).join("｜")}）`);
  const members = rows.map((tr) => memberOf(tr, asOf));
  if (members.length === 0) fail("議員が 1 人も読めない");
  if (new Set(members.map((member) => member.id)).size !== members.length) fail("同じ紹介ページの議員が 2 人居る");
  return { members, asOf };
}

function memberOf(tr: HTMLElement, asOf: string): LocalMember {
  const [group, printed, kana, district] = cellTexts(tr);
  const link = tr.querySelector("a") ?? fail(`紹介ページへのリンクが無い行（${cleanText(tr.text)}）`);
  const name = cleanText(link.text);
  if (!/^（注\d）$|^$/.test(printed.replace(name, ""))) fail(`氏名の欄が読めない（${printed}）`);
  if (!group || !name || !district || !/^[ァ-ヶー ]+$/.test(kana)) fail(`空か、読めない欄がある行（${cleanText(tr.text)}）`);
  const profileUrl = resolveKumamotoUrl(link.getAttribute("href") ?? "", KUMAMOTO_ROSTER_URL);
  const [, page] = /\/site\/gikai\/(\d+)\.html$/.exec(profileUrl) ?? fail(`${name} の紹介ページの番号が読めない（${profileUrl}）`);
  return {
    id: `p_${KUMAMOTO_ASSEMBLY.prefCode}_${page}`,
    assemblyId: KUMAMOTO_ASSEMBLY.id,
    name,
    kana: toHiragana(kana),
    group,
    district,
    profileUrl,
    current: true,
    asOf,
    sourceUrl: KUMAMOTO_ROSTER_URL,
    counts: { rollcalls: 0 },
  };
}
