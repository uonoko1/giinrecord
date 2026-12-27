import { parse } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { AOMORI_ASSEMBLY, AOMORI_DISTRICT_URL, AOMORI_ROSTER_URL, cleanText, isoDate, resolveAomoriUrl } from "./site.ts";

/**
 * 青森県議会の議員名簿（#750）。会派別ページ（`giin-kaiha.html`）と選挙区別ページ
 * （`giin-senkyoku.html`）を合わせて 1 人ぶんにする。
 *
 * **2 ページの突き合わせはプロフィールの絶対 URL で行い、氏名では行わない**（#529）。
 * 同じ議員の氏名が 2 ページで別字になる: 会派別 `和田　寬司`（U+5BEC）/ 選挙区別 `和田 寛司`（U+5BDB）
 * （実測 2026-09-13、どちらも取り直して確認）。NFC でも NFKC でも一致せず、`localNameKey` も
 * 畳んではいけない（#569）。氏名で結合すると、この議員だけ選挙区が空になる（悪くすると別人に付く）。
 * URL は 46/46 で一致する（実測）。href は `giin_x.html` / `x.html` / `/soshiki/gikai/giin_x.html` と
 * 3 通り揺れるので、絶対 URL に直してから比べる。
 *
 * **`kana` は空にする。** ふりがなは議員ごとの個別ページにしか無く、取ると毎月 46 リクエスト増える
 * （一覧 1 本から取れる 8 県とは事情が違う）。
 * ローマ字のファイル名（`kushibiki-yukiko`）からかなを起こすのは推定なのでしない（#569）。
 * 空は「比較できない」であって「壊れている」ではないので、#632 の検算（`kanaNameRatioExceeds`）は
 * この議会では効かない。代わりに、会派見出しの人数と、独立した一次資料である選挙区別ページの人数の
 * 2 つで読み落としを止める（`parseRoster`）。
 *
 * `asOf` は名簿ページの更新日付。取得日で代用してよいのは、ページに日付が無い議会（滋賀・徳島）だけ。
 * `id` はプロフィールのファイル名から作る（`p_02_giin_tanaka-junzo`）。氏名は字がぶれるので使わない。
 */
export interface Roster {
  members: LocalMember[];
  asOf: string;
}

/**
 * 会派の見出し「自由民主党（27人）」。人数は半角と全角が混在する（実測 2026-09-13: 6 会派が半角、
 * `立憲民主・憲法をいかす県民の会（２人）` と `無所属（２人）` が全角）。半角だけを見るとその 4 人が
 * 例外も無く落ち、「42 人の名簿」が黙って出る（実装中に踏み、人数の突き合わせが止めた）。
 */
const GROUP_HEADING = /^(.+?)[（(]([\d０-９]+)人[）)]$/;
const LAST_UPDATE = /更新日付：\s*(\d{4})年(\d{1,2})月(\d{1,2})日/;
const PROFILE_FILE = /\/([A-Za-z0-9_-]+)\.html$/;
/** 選挙区名の前の番号「（7）」。番号は選挙区の名前ではない */
const DISTRICT_NUMBER = /^[（(]\d+[）)]\s*/;

/** 無ければ例外（取得日で代用しない） */
export function parseLastUpdate(html: string, label: string): string {
  const m = parse(html).querySelector("p.lastUpdate")?.text.match(LAST_UPDATE);
  if (!m) throw new Error(`${label}: 更新日付が読めない`);
  return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** プロフィール URL → 選挙区名。1 つの `td` に複数の議員が並ぶ */
export function parseDistricts(html: string, baseUrl: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const tr of parse(html).querySelectorAll("tr")) {
    const tds = tr.querySelectorAll("td");
    if (tds.length < 4) continue;
    const district = cleanText(tds[0].text).replace(DISTRICT_NUMBER, "");
    if (district === "") continue;
    for (const a of tds[3].querySelectorAll("a")) {
      const href = a.getAttribute("href");
      if (href) out.set(resolveAomoriUrl(href, baseUrl), district);
    }
  }
  if (out.size === 0) throw new Error("選挙区別ページに議員のリンクが 1 つも無い");
  return out;
}

export function parseRoster(kaihaHtml: string, senkyokuHtml: string): Roster {
  const asOf = parseLastUpdate(kaihaHtml, AOMORI_ROSTER_URL);
  const districts = parseDistricts(senkyokuHtml, AOMORI_DISTRICT_URL);
  const members: LocalMember[] = [];
  const ids = new Set<string>();
  const declared: { group: string; count: number }[] = [];
  let group = "";
  // 会派の見出しと議員の一覧は文書順に交互に並ぶ
  for (const node of parse(kaihaHtml).querySelectorAll("h2.title03, ul.cc")) {
    if (node.tagName === "H2") {
      // 人数の括弧が無い h2（「関連分野」など）は会派ではなく、その下の ul も読まない
      const m = cleanText(node.text).match(GROUP_HEADING);
      group = m ? m[1] : "";
      if (m) declared.push({ group, count: Number(m[2].normalize("NFKC")) });
      continue;
    }
    if (group === "") continue;
    for (const a of node.querySelectorAll("a")) {
      const href = a.getAttribute("href");
      if (!href) continue;
      const profileUrl = resolveAomoriUrl(href, AOMORI_ROSTER_URL);
      const file = profileUrl.match(PROFILE_FILE);
      if (!file) throw new Error(`プロフィールの URL が読めない: ${profileUrl}`);
      const id = `p_${AOMORI_ASSEMBLY.prefCode}_${file[1]}`;
      if (ids.has(id)) throw new Error(`${profileUrl} が名簿に 2 回出た`);
      ids.add(id);
      const name = cleanText(a.text);
      const district = districts.get(profileUrl);
      if (district === undefined) throw new Error(`選挙区別ページに ${profileUrl} が無い（氏名 ${name}）`);
      if (name === "") throw new Error(`${profileUrl}: 氏名が空`);
      members.push({
        id,
        assemblyId: AOMORI_ASSEMBLY.id,
        name,
        kana: "",
        group,
        district,
        profileUrl,
        current: true,
        asOf,
        sourceUrl: AOMORI_ROSTER_URL,
        counts: { rollcalls: 0 },
      });
    }
  }
  if (members.length === 0) throw new Error("会派別ページに議員が 1 人も居ない");
  // 人数が合わなければ止める。読み落としたまま unmatched.json が膨らむより、止まるほうがよい
  for (const d of declared) {
    const n = members.filter((m) => m.group === d.group).length;
    if (n !== d.count) throw new Error(`会派 ${d.group}: 見出しは ${d.count} 人だが ${n} 人しか読めない`);
  }
  if (members.length !== districts.size) throw new Error(`会派別 ${members.length} 人 / 選挙区別 ${districts.size} 人 で数が合わない`);
  return { members, asOf };
}
