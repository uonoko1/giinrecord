import { parse, type HTMLElement } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText, NARA_ASSEMBLY, NARA_ROSTER_URL, resolveNaraUrl, warekiYear } from "./site.ts";

/**
 * 奈良県議会 議員名簿（五十音順）。1 ページに全議員が載る。
 * id はプロフィールページ（/n161/{番号}.html）の番号から作る（氏名からは作らない）。
 */
export { NARA_ROSTER_URL };

export interface Roster {
  members: LocalMember[];
  /** 名簿の「（令和N年M月D日現在）」（ISO） */
  asOf: string;
}

const CAPTION = "議員名簿（五十音順）";
const HEADER = ["議員名", "ふりがな", "選挙区", "当選回数", "所属会派"];
const PROFILE = /\/n161\/(\d+)\.html$/;
const AS_OF = /（(令和|平成)(\d+|元)年(\d{1,2})月(\d{1,2})日現在）/;

export function parseRoster(html: string): Roster {
  const root = parse(html);
  const contents = root.querySelector("#tmp_contents") ?? root;
  const table = contents.querySelectorAll("table").find((t) => cleanText(t.querySelector("caption")?.text ?? "").startsWith(CAPTION));
  if (!table) throw new Error(`${CAPTION} table not found`);
  const [headerRow, ...rows] = table.querySelectorAll("tr");
  const header = headerRow?.querySelectorAll("th").map((th) => cleanText(th.text)).filter((t) => t !== "");
  if (!header || HEADER.some((h, i) => header[i] !== h)) throw new Error(`roster table header is not ${HEADER.join("/")}: ${JSON.stringify(header)}`);
  // 掲載日は table の外（表の直後）にあるので、本文全体から探す
  const asOf = parseAsOf(cleanText(contents.text));
  const seen = new Set<string>();
  const members = rows.map((tr) => {
    const { profileNo, member } = parseRow(tr, asOf);
    if (seen.has(profileNo)) throw new Error(`${member.name} (${profileNo}) listed twice`);
    seen.add(profileNo);
    return member;
  });
  if (members.length === 0) throw new Error("no members found in roster page");
  return { members, asOf };
}

/** 掲載日が無ければ例外（取得日で代用しない） */
function parseAsOf(text: string): string {
  const m = text.match(AS_OF);
  if (!m) throw new Error("名簿の掲載日（（令和N年M月D日現在））not found");
  return `${warekiYear(m[1], m[2])}-${m[3].padStart(2, "0")}-${m[4].padStart(2, "0")}`;
}

function parseRow(tr: HTMLElement, asOf: string): { profileNo: string; member: LocalMember } {
  const cells = tr.querySelectorAll("td");
  if (cells.length !== HEADER.length) throw new Error(`roster row has ${cells.length} cells (expected ${HEADER.length}): ${cleanText(tr.text)}`);
  const a = cells[0].querySelector("a");
  if (!a) throw new Error(`roster row has no profile link: ${cleanText(tr.text)}`);
  const profileUrl = resolveNaraUrl(a.getAttribute("href") ?? "", NARA_ROSTER_URL);
  const profileNo = profileUrl.match(PROFILE)?.[1];
  if (!profileNo) throw new Error(`profile link is not /n161/{番号}.html: ${profileUrl}`);
  const name = cleanText(a.text);
  const kana = cleanText(cells[1].text);
  // 選挙区は改行で割られている（「奈良市・」「山辺郡」）ので詰める
  const district = cleanText(cells[2].text).replace(/\s+/g, "");
  const times = cleanText(cells[3].text);
  const group = cleanText(cells[4].text);
  if (name === "" || kana === "" || district === "" || group === "") throw new Error(`roster row incomplete: ${JSON.stringify({ name, kana, district, group })}`);
  if (!/^\d+回$/.test(times.normalize("NFKC"))) throw new Error(`${name}: 当選回数 "${times}" is not N回`);
  const member: LocalMember = {
    id: `p_${NARA_ASSEMBLY.prefCode}_${profileNo}`,
    assemblyId: NARA_ASSEMBLY.id,
    name,
    kana,
    group,
    district,
    profileUrl,
    current: true,
    asOf,
    sourceUrl: NARA_ROSTER_URL,
    counts: { rollcalls: 0 },
  };
  return { profileNo, member };
}
