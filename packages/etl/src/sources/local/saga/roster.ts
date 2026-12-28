import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText, isoDate, SAGA_ASSEMBLY, SAGA_ROSTER_URL } from "./site.ts";

/**
 * 佐賀県議会の議員一覧（Issue #768）。1 ページに 37 人（実測 2026-09-13、45,179 B）。
 *
 * ```html
 * <div class="danraku" id="danraku1">
 *   <h3 class="title"><strong>（任期）令和5年4月30日～令和9年4月29日　…　令和7年4月1日現在</strong></h3>
 *   <h2 class="title">佐賀市　定数11人</h2>
 *   <table>…
 *     <tr><td><img alt="留守茂幸議員"></td>…</tr>                                   ← 写真の行
 *     <tr><td><p>るす しげゆき</p><p><big>留守 茂幸<br></big>(自由民主党)<br> (9期)</p></td>…</tr>  ← 氏名の行
 * ```
 *
 * - 氏名は `<big>` から採る。#765 は `<img alt>` を読んだが、alt にはふりがな・会派・期数が無い。
 *   alt は独立した 2 つ目の綴りとして突き合わせだけに使う。
 * - 中身の無い入れ子の `<big>` が 6 か所ある（編集の残骸）。`<big>` を数えると 43、中身で数えると 37。
 * - 会派名が 2 つの `<p>` にまたがる議員が 8 人いる（`(自由民主党</p><p>ネクストさが)`）。
 *   `(自由民主党` だけを採ると、別の会派 `自由民主党ネクストさが` の 8 人が `自由民主党` に分かれる。
 * - 見出しの `定数11人` は定数であって人数ではない。いまは 13 選挙区の定数の合計 37 が人数と合うが、
 *   「定数 = 人数」と決め打ちはしない（大分 #617・秋田 #759 が踏んだ罠）。選挙区ごとに比べて合わなければ例外。
 * - 議員ごとのページへのリンクが本文に 1 本も無いので、青森 #529・秋田 #759 のように URL を鍵にできない。
 *   id は写真の添付ファイル番号（`3_66725_280907_up_m6js0i6b.png` の `280907`）から作る。37 人すべて写真を
 *   持ち、番号は 37 通り（実測 2026-09-13）。氏名から作らないのは、`LOCAL_MEMBER_ID` が ASCII しか許さないうえ、
 *   この議会は一次資料どうしで氏名が食い違う（`猪村利恵子`/`猪村理恵子`）ため。綴りが変わった日に別人の id ができる。
 *   `profileUrl` は名簿ページ自身（高知 #220 と同じ）。
 * - as-of は取得日ではなく `<h3>` の `令和7年4月1日現在`。`<time datetime>` の最終更新日とも一致する（実測）。
 *   食い違えばどちらが正しいかを決めずに例外（#569）。
 */
export interface Roster {
  members: LocalMember[];
  /** 名簿の基準日（`令和7年4月1日現在`） */
  asOf: string;
  /** 任期の原文（`（任期）令和5年4月30日～令和9年4月29日`。meta に残す） */
  termText: string;
}

/** 和暦。全角数字もありうる */
const AS_OF = /(令和|平成)([元０-９0-9]+)年([０-９0-9]{1,2})月([０-９0-9]{1,2})日現在/;
const UPDATED = /<time datetime="(\d{4}-\d{2}-\d{2})/;
const DISTRICT = /^(.+?)\s*定数([０-９0-9]+)人$/;
/** `(自由民主党ネクストさが)(2期)` */
const GROUP_TERM = /[（(]([^（()）]+)[）)]\s*[（(]([０-９0-9]+)期[）)]/;
const KANA = /^[ぁ-ゖー\s　]+$/;
const PHOTO_ID = /^3_\d+_(\d+)_up_[a-z0-9]+\.(png|jpg|jpeg|gif)$/i;

const nfkc = (s: string): number => Number(s.normalize("NFKC"));
const fail = (why: string): never => {
  throw new Error(`${SAGA_ROSTER_URL}: ${why}`);
};

/** 記事本文だけを読む（ヘッダ・サイドバー・フッタを読まない） */
function rosterBody(html: string): HTMLElement {
  return parse(html).querySelector("div#danraku1") ?? fail("記事本文（#danraku1）が見つからない");
}

function asOfOf(body: HTMLElement, html: string): { asOf: string; termText: string } {
  const text = cleanText(body.text);
  const m = AS_OF.exec(text) ?? fail("名簿の基準日（「令和N年M月D日現在」）が読めない");
  const y = m[2] === "元" ? 1 : nfkc(m[2]);
  const asOf = isoDate((m[1] === "令和" ? 2018 : 1988) + y, nfkc(m[3]), nfkc(m[4]));
  const updated = (UPDATED.exec(html) ?? fail("最終更新日（<time datetime>）が読めない"))[1];
  if (updated !== asOf) fail(`基準日 ${asOf} と最終更新日 ${updated} が食い違う`);
  return { asOf, termText: /（任期）[^　\s]+/.exec(text)?.[0] ?? "" };
}

export function parseAsOf(html: string): { asOf: string; termText: string } {
  return asOfOf(rosterBody(html), html);
}

/** 議員 1 人ぶんの `<td>`。写真だけの `<td>` は undefined */
export function parseCell(td: HTMLElement): { name: string; kana: string; group: string; terms: number } | undefined {
  const name = td.querySelectorAll("big").map((b) => cleanText(b.text)).find((t) => t !== "");
  if (name === undefined) return undefined;
  const whole = cleanText(td.text);
  const gt = GROUP_TERM.exec(whole.replace(/[\s　]+/g, "")) ?? fail(`${name} の会派と期数が読めない（${JSON.stringify(whole)}）`);
  // `<p>` に限らない。`下田 寛` 1 人だけふりがなが `<div>` に入っていて（実測 2026-09-13）、
  // そこで kana が空になると #632 の検算（かな長 / 氏名長）がその 1 人を素通りする。
  const kana = td.querySelectorAll("*").map((n) => cleanText(n.text)).find((t) => t !== "" && KANA.test(t)) ?? "";
  return { name, kana, group: gt[1], terms: nfkc(gt[2]) };
}

/** 写真の行と氏名の行は別の `<tr>` なので、ページ全体の `<img>` から 氏名（空白なし）→ 写真番号 の表を先に作る */
function photoIds(body: HTMLElement): Map<string, string> {
  const byName = new Map<string, string>();
  for (const img of body.querySelectorAll("img")) {
    const alt = cleanText(img.getAttribute("alt") ?? "").replace(/議員$/, "").replace(/[\s　]/g, "");
    const m = PHOTO_ID.exec((img.getAttribute("src") ?? "").split("/").pop() ?? "");
    if (alt === "" || !m) continue;
    const prev = byName.get(alt);
    if (prev !== undefined && prev !== m[1]) fail(`${alt} の写真が 2 枚ある（${prev} / ${m[1]}）`);
    byName.set(alt, m[1]);
  }
  return byName;
}

export function parseRoster(html: string): Roster {
  const body = rosterBody(html);
  const { asOf, termText } = asOfOf(body, html);
  const photoIdOf = photoIds(body);
  const members: LocalMember[] = [];
  const ids = new Set<string>();
  const seats = new Map<string, { declared: number; read: number }>();
  let district = "";
  for (const node of body.querySelectorAll("h2.title, td")) {
    if (node.tagName === "H2") {
      const m = DISTRICT.exec(cleanText(node.text).replace(/[\s　]+/g, "")) ?? fail(`選挙区の見出しが読めない（${JSON.stringify(cleanText(node.text))}）`);
      district = m[1];
      if (seats.has(district)) fail(`選挙区 ${district} の見出しが 2 回出た`);
      seats.set(district, { declared: nfkc(m[2]), read: 0 });
      continue;
    }
    const cell = parseCell(node);
    if (!cell) continue;
    const seat = seats.get(district) ?? fail(`選挙区の見出しより前に議員 ${cell.name} が居る`);
    // 写真が無いときに氏名から id を作って代用しない（docblock）
    const photoId = photoIdOf.get(cell.name.replace(/[\s　]/g, "")) ?? fail(`${cell.name} の写真が見つからない（id を作れない）`);
    const id = `p_${SAGA_ASSEMBLY.prefCode}_${photoId}`;
    if (ids.has(id)) fail(`同じ写真番号の議員が 2 人居る（${id} / ${cell.name}）`);
    ids.add(id);
    seat.read++;
    members.push({
      id,
      assemblyId: SAGA_ASSEMBLY.id,
      name: cell.name,
      kana: cell.kana,
      group: cell.group,
      district,
      profileUrl: SAGA_ROSTER_URL,
      current: true,
      asOf,
      sourceUrl: SAGA_ROSTER_URL,
      counts: { rollcalls: 0 },
    });
  }
  if (members.length === 0) fail("議員が 1 人も読めない");
  // 欠員が出たらここで落ちる。そのときは欠員として扱うよう書き直す（#617 / #759）
  for (const [d, { declared, read }] of seats) {
    if (read !== declared) fail(`選挙区 ${d} は定数 ${declared} 人だが ${read} 人しか読めない（欠員なら実装を直すこと）`);
  }
  // 氏名 → alt の向きは photoIdOf.get で既に確かめた。ここは逆向き: alt にしか居ない議員（氏名の側の読み落とし）
  if (photoIdOf.size !== members.length) fail(`氏名 ${members.length} 人 / 写真の alt ${photoIdOf.size} 人 で数が合わない`);
  return { members, asOf, termText };
}
