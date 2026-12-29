import { parse } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { compact } from "./sessions.ts";
import { cleanText, GUNMA_ASSEMBLY, GUNMA_ROSTER_URL, isoDate, resolveGunmaUrl, warekiYear } from "./site.ts";

/**
 * 選挙区別の議員一覧（1 ページ）→ 議員。
 * 選挙区ごとの定数と欠員（「前橋市（8）※欠員1」）、全体の現職の人数（「現職45人」）の両方に合わなければ止める。
 */
export interface Roster {
  members: LocalMember[];
  /** 「現職45人（定数50人）の各党（会）派別内訳（※令和8年12月23日現在）」の日付 */
  asOf: string;
  /** 「議員の任期は、令和5年4月30日から」の日付。これより前の採決に、この名簿を当ててはいけない */
  termStart: string;
}

const HEADERS = ["氏名", "ふりがな", "当選回数", "党(会)派"];
const DISTRICT = /^(.+)\((\d+)\)(?:※欠員(\d+))?$/;
const HEADCOUNT = /現職(\d+)人.*?※(令和\d+年\d+月\d+日)現在/;
const TERM = /議員の任期は、(令和\d+年\d+月\d+日)から/;
const PROFILE = /\/site\/gikai\/(\d+)\.html$/;

function dateOf(text: string): string {
  const [, year, month, day] = text.match(/令和(\d+)年(\d+)月(\d+)日/)!;
  return isoDate(warekiYear("令和", year), Number(month), Number(day));
}

export function parseRoster(html: string): Roster {
  const main = parse(html).querySelector("#main_body");
  const text = compact(main?.text ?? "");
  const headcount = text.match(HEADCOUNT);
  const term = text.match(TERM);
  if (!main || !headcount || !term) throw new Error("議員一覧に、現職の人数と日付、または任期が無い");
  const asOf = dateOf(headcount[2]);

  const table = main.querySelector("table");
  const headers = table?.querySelectorAll("th").map((th) => compact(th.text)).slice(1, 1 + HEADERS.length) ?? [];
  if (!table || headers.join("｜") !== HEADERS.join("｜")) throw new Error(`議員一覧: 表の見出しが違う（${headers.join("｜")}）`);

  const seats = new Map<string, { filled: number; rows: number }>();
  const members: LocalMember[] = [];
  let district = "";
  for (const tr of table.querySelectorAll("tr")) {
    const cells = tr.querySelectorAll("td");
    if (cells.length === 0) continue;
    // 選挙区のセルは縦に結合されていて、そのセルを持つのは選挙区の最初の行だけ
    const head = compact(cells[0].text).match(DISTRICT);
    if (head) {
      cells.shift();
      district = head[1];
      seats.set(district, { filled: Number(head[2]) - Number(head[3] ?? 0), rows: 0 });
    }
    const seat = seats.get(district);
    const [name, kana, , group] = cells.map((td) => cleanText(td.text.replace(/\u200b/g, "")));
    const profileUrl = resolveGunmaUrl(cells[0].querySelector("a")?.getAttribute("href") ?? "", GUNMA_ROSTER_URL);
    const profile = profileUrl.match(PROFILE);
    if (!seat || !profile || !name || !kana || !group) throw new Error(`議員一覧: 選挙区・氏名・ふりがな・会派・紹介ページがそろわない行「${cleanText(tr.text)}」`);
    seat.rows++;
    const id = `p_${GUNMA_ASSEMBLY.prefCode}_${profile[1]}`;
    if (members.some((m) => m.id === id)) throw new Error(`${id} が議員一覧に 2 回出た`);
    members.push({ id, assemblyId: GUNMA_ASSEMBLY.id, name, kana, group, district, profileUrl, current: true, asOf, sourceUrl: GUNMA_ROSTER_URL, counts: { rollcalls: 0 } });
  }
  for (const [name, { filled, rows }] of seats) {
    if (filled !== rows) throw new Error(`議員一覧: ${name} の議員は ${filled} 人のはずだが ${rows} 行しか読めない`);
  }
  if (members.length !== Number(headcount[1])) throw new Error(`議員一覧: 現職 ${headcount[1]} 人と書かれているが ${members.length} 人を読んだ`);
  return { members, asOf, termStart: dateOf(term[1]) };
}
