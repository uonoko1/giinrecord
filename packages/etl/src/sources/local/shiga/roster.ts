/**
 * 滋賀県議会 議員名簿（五十音順。#741）。1 ページ（Shift_JIS）の表が議員ごとに 2 行で、
 * 1 行目の td が `<a href='g07_giinlistS.asp?SrchID=197'>辻　正隆</a>　(つじ　まさたか)<br />　期数：　3期<br />
 * 　所属会派：　…<br />　選挙区：　…`、2 行目は住所・電話（読まない）。
 *
 * 議員 id は SrchID から作り、氏名からは作らない。
 *
 * 名簿ページに掲載日が 1 つも無い（実測 #741）ので `asOf` は取得日（JST）。徳島（#183）と同じ扱い
 * （docs/DATA_CONTRACT.md）。日付が「在るのに読めなかった」ときに取得日で代用してはいけない。
 */
import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { localNameKey, matchByExact, matchBySubsequence, type NameMatch } from "../name-match.ts";
import { cleanText, resolveShigaUrl, SHIGA_ASSEMBLY, SHIGA_ROSTER_URL } from "./site.ts";

export { SHIGA_ROSTER_URL };

export interface Roster {
  members: LocalMember[];
  asOf: string;
}

const ID_PREFIX = `p_${SHIGA_ASSEMBLY.prefCode}_`;

/**
 * 名簿が氏名をかなに変える前の表記（SrchID → 旧表記。#1535）。PDF の票は当時の表記のままなので、
 * これが無いと在職中の本人から過去の票が外れる。根拠は 2 枚の名簿（2026-09-13 の
 * `test/fixtures/shiga/giinlist.html` と 2026-12-28）で、同じ SrchID・ふりがな・選挙区のまま氏名だけが変わった。
 * 読みが同じというだけの人は足さない。
 */
const FORMER_NAMES: Readonly<Record<string, { name: string; kana: string }>> = {
  "171": { name: "小川 泰江", kana: "おがわ やすえ" },
  "174": { name: "佐口 佳恵", kana: "さぐち よしえ" },
  "94": { name: "中沢 啓子", kana: "なかざわ けいこ" },
};

/**
 * PDF の氏名 → 名簿の議員。名簿の氏名で候補が 1 人も無いときだけ旧表記の完全一致で引く。
 * SrchID が別人に振り直されていたら寄せないよう、ふりがなの一致も求める。
 */
export function matchShigaName(nameText: string, roster: readonly LocalMember[]): NameMatch {
  const now = matchBySubsequence(nameText, roster);
  if (now.memberId !== "" || now.candidates.length > 0) return now;
  const former = roster.flatMap((m) => {
    const f = FORMER_NAMES[m.id.slice(ID_PREFIX.length)];
    return f && localNameKey(f.kana) === localNameKey(m.kana) ? [{ id: m.id, name: f.name }] : [];
  });
  const hit = matchByExact(nameText, former);
  return hit.memberId === "" ? now : hit;
}

const PROFILE_HREF = /^g07_giinlistS\.asp\?SrchID=(\d+)$/;
const KANA = /^[（(](.+?)[）)]$/;
const FIELD = /^(期数|所属会派|選挙区)：\s*(.*)$/;

export function parseRoster(html: string, opts: { asOf: string }): Roster {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.asOf)) throw new Error(`asOf must be ISO date: ${opts.asOf}`);
  const members: LocalMember[] = [];
  const ids = new Set<string>();
  for (const td of parse(html).querySelectorAll("td")) {
    const member = readMember(td, opts.asOf);
    if (!member) continue;
    if (ids.has(member.id)) throw new Error(`SrchID ${member.id.slice(ID_PREFIX.length)} が 2 回出た`);
    ids.add(member.id);
    members.push(member);
  }
  if (members.length === 0) throw new Error("no members found in roster page");
  return { members, asOf: opts.asOf };
}

/** 議員の氏名の td なら 1 人ぶん。それ以外の td は undefined */
function readMember(td: HTMLElement, asOf: string): LocalMember | undefined {
  // 写真の td にも同じプロフィールへのリンクがあるが、中身が画像だけで氏名が取れない。
  const a = td.querySelector("a");
  if (!a || a.querySelector("img")) return undefined;
  const href = (a.getAttribute("href") ?? "").trim();
  const srchId = href.match(PROFILE_HREF)?.[1];
  if (srchId === undefined) return undefined;

  // 1 行目は「氏名 （ふりがな）」、以降は「項目：値」
  const lines = td.innerHTML
    .split(/<br\s*\/?>/i)
    .map((s) => cleanText(parse(s).text))
    .filter((s) => s !== "");
  if (lines.length === 0) throw new Error(`SrchID ${srchId}: 議員の行が空`);
  const name = cleanText(a.text);
  const kana = cleanText(lines[0].slice(lines[0].indexOf(name) + name.length)).match(KANA)?.[1];
  if (kana === undefined) throw new Error(`SrchID ${srchId} (${name}): ふりがな（かな）が読めない: ${JSON.stringify(lines[0])}`);
  const fields = new Map(
    lines.slice(1).flatMap((line) => {
      const f = line.match(FIELD);
      return f ? [[f[1], cleanText(f[2])] as const] : [];
    }),
  );
  const group = fields.get("所属会派") ?? "";
  const district = fields.get("選挙区") ?? "";
  if (name === "" || group === "" || district === "") throw new Error(`SrchID ${srchId}: 名簿の行が欠けている ${JSON.stringify({ name, group, district })}`);

  return {
    id: `${ID_PREFIX}${srchId}`,
    assemblyId: SHIGA_ASSEMBLY.id,
    name,
    kana: cleanText(kana),
    group,
    district,
    profileUrl: resolveShigaUrl(a.getAttribute("href")!, SHIGA_ROSTER_URL),
    current: true,
    asOf,
    sourceUrl: SHIGA_ROSTER_URL,
    counts: { rollcalls: 0 },
  };
}
