import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText, isoDate, resolveYamanashiUrl, warekiYear, YAMANASHI_ASSEMBLY, YAMANASHI_DISTRICT_URL, YAMANASHI_ROSTER_URL } from "./site.ts";

/**
 * 会派別名簿（氏名・ふりがな・会派）と選挙区別議員一覧（選挙区）を合わせて 1 人ぶんにする。
 * 突き合わせはプロフィールの URL。選挙区別の表には住所と写真もあるが読まない。
 *
 * 名簿は「空のセルだけの行」を残したまま議員を落としていたことがある（#782 の望月大輔さん。2026-09-13）。
 * 読めた人数を、会派の見出しの人数と、選挙区別の「議員定数37人　欠員2名」の両方に合わせ、違えば止める。
 */
export interface Roster {
  members: LocalMember[];
  /** 会派別名簿の見出しの日付 */
  asOf: string;
}

const AS_OF = /会派別名簿（(令和)(元|\d+)年(\d+)月(\d+)日）/;
const GROUP_CELL = /^(.+?)（(\d+)）$/;
const SEATS = /議員定数(\d+)人(?: ?欠員(\d+)名)?/;
const PROFILE_PATH = /\/gikaisom\/([A-Za-z0-9_/-]+)\.html$/;

/** 改選の年のディレクトリに `r5/giinmeibo.html` のような連番の名前が在る。次の改選で別人の `r9/giinmeibo.html` と重ならないよう、path ごと使う */
function memberId(profileUrl: string): string {
  const path = profileUrl.match(PROFILE_PATH);
  if (!path) throw new Error(`プロフィールの URL が読めない: ${profileUrl}`);
  return `p_${YAMANASHI_ASSEMBLY.prefCode}_${path[1].replaceAll("/", "_")}`;
}

function tableRows(html: string, url: string): { main: HTMLElement; rows: HTMLElement[][] } {
  const main = parse(html).querySelector("#tmp_contents");
  if (!main) throw new Error(`${url}: 本文（#tmp_contents）が無い`);
  return { main, rows: main.querySelectorAll("tr").map((tr) => tr.querySelectorAll("td")).filter((tds) => tds.length > 0) };
}

/** プロフィールの URL → 選挙区。選挙区のセルは縦に結合されていて、そのセルを持つ行だけ 1 列多い */
export function parseDistricts(html: string): { districts: Map<string, string>; seated: number } {
  const { main, rows } = tableRows(html, YAMANASHI_DISTRICT_URL);
  const seats = cleanText(main.text).normalize("NFKC").match(SEATS);
  if (!seats) throw new Error("選挙区別議員一覧に議員定数が無い");
  const columns = Math.max(...rows.map((tds) => tds.length));
  const districts = new Map<string, string>();
  let district = "";
  for (const tds of rows) {
    if (tds.length === columns) district = cleanText(tds[0].text);
    const href = tds[tds.length - columns + 2]?.querySelector("a")?.getAttribute("href");
    if (href) districts.set(resolveYamanashiUrl(href, YAMANASHI_DISTRICT_URL), district);
  }
  return { districts, seated: Number(seats[1]) - Number(seats[2] ?? 0) };
}

export function parseRoster(kaihaHtml: string, senkyokuHtml: string): Roster {
  const { main, rows } = tableRows(kaihaHtml, YAMANASHI_ROSTER_URL);
  const d = cleanText(main.querySelector("h1")?.text ?? "").match(AS_OF);
  if (!d) throw new Error("会派別名簿の見出しに日付が無い");
  const asOf = isoDate(warekiYear(d[1], d[2]), Number(d[3]), Number(d[4]));
  const { districts, seated } = parseDistricts(senkyokuHtml);
  const columns = Math.max(...rows.map((tds) => tds.length));
  const declared = new Map<string, number>();
  const members: LocalMember[] = [];
  let group = "";
  for (const tds of rows) {
    if (tds.length === columns) {
      const m = cleanText(tds[0].text).match(GROUP_CELL);
      if (!m) throw new Error(`会派別名簿: 会派のセルが読めない「${cleanText(tds[0].text)}」`);
      group = m[1];
      declared.set(group, Number(m[2]));
    }
    const [nameCell, kanaCell] = tds.slice(tds.length - columns + 1);
    const href = nameCell?.querySelector("a")?.getAttribute("href");
    if (!href) continue;
    const profileUrl = resolveYamanashiUrl(href, YAMANASHI_ROSTER_URL);
    const id = memberId(profileUrl);
    const name = cleanText(nameCell.text);
    const kana = cleanText(kanaCell.text);
    const district = districts.get(profileUrl);
    if (name === "" || kana === "" || !district) throw new Error(`会派別名簿: ${profileUrl} の氏名・ふりがな・選挙区がそろわない`);
    if (members.some((m) => m.id === id)) throw new Error(`${id} が名簿に 2 回出た`);
    members.push({ id, assemblyId: YAMANASHI_ASSEMBLY.id, name, kana, group, district, profileUrl, current: true, asOf, sourceUrl: YAMANASHI_ROSTER_URL, counts: { rollcalls: 0 } });
  }
  for (const [name, count] of declared) {
    const n = members.filter((m) => m.group === name).length;
    if (n !== count) throw new Error(`会派 ${name}: 見出しは ${count} 人だが ${n} 人しか読めない`);
  }
  if (members.length !== seated || districts.size !== seated) throw new Error(`会派別 ${members.length} 人 / 選挙区別 ${districts.size} 人 / 定数 − 欠員 ${seated} 人 で数が合わない`);
  return { members, asOf };
}
