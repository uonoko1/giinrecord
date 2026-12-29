import { parse } from "node-html-parser";
import type { LocalMember } from "@seiji-kiroku/shared";
import { cleanText, isoDate, OITA_ASSEMBLY, OITA_ROSTER_URL, resolveOitaUrl } from "./site.ts";

/**
 * 選挙区別名簿（1 ページ）→ 議員。欠員の席は「―」の行で残る。
 * 読めた行の数を、選挙区ごとに書いてある定数（「日田市（３人）」）に合わせ、違えば止める。
 */
export interface Roster {
  members: LocalMember[];
  /** ページの更新日 */
  asOf: string;
}

const UPDATED = /更新日：(\d+)年(\d+)月(\d+)日更新/;
const DISTRICT = /^(.+)\((\d+)人\)$/;
const VACANT = "―";
/** 紹介は選挙区のページの中に並び、`#yoshimura` は大分市と中津市の両方に在る。だから id には選挙区も入れる */
const PROFILE = /\/giin-([a-z]+)\.html#([A-Za-z0-9_-]+)$/;

export function parseRoster(html: string): Roster {
  const main = parse(html).querySelector("#main_body");
  const updated = cleanText(main?.text ?? "").match(UPDATED);
  if (!main || !updated) throw new Error("選挙区別名簿に更新日が無い");
  const asOf = isoDate(Number(updated[1]), Number(updated[2]), Number(updated[3]));

  const seats = new Map<string, { declared: number; rows: number }>();
  const members: LocalMember[] = [];
  let district = "";
  for (const tr of main.querySelectorAll("tr")) {
    const cells = tr.querySelectorAll("td");
    if (cells.length === 0) continue;
    // 選挙区のセルは縦に結合されていて、そのセルを持つ行だけ 1 列多い
    const head = cells.length === 5 ? cleanText(cells.shift()!.text).normalize("NFKC").match(DISTRICT) : undefined;
    if (head) {
      district = head[1];
      seats.set(district, { declared: Number(head[2]), rows: 0 });
    }
    const seat = seats.get(district);
    if (cells.length !== 4 || !seat) throw new Error(`選挙区別名簿: 読めない行「${cleanText(tr.text)}」`);
    seat.rows++;
    const [name, kana, group] = cells.map((td) => cleanText(td.text));
    if (name === VACANT) continue;
    const profileUrl = resolveOitaUrl(cells[0].querySelector("a")?.getAttribute("href") ?? "", OITA_ROSTER_URL);
    const profile = profileUrl.match(PROFILE);
    if (!profile || name === "" || kana === "" || group === "") throw new Error(`選挙区別名簿: 氏名・ふりがな・会派・紹介ページがそろわない行「${cleanText(tr.text)}」`);
    const id = `p_${OITA_ASSEMBLY.prefCode}_${profile[1]}_${profile[2]}`;
    if (members.some((m) => m.id === id)) throw new Error(`${id} が名簿に 2 回出た`);
    members.push({ id, assemblyId: OITA_ASSEMBLY.id, name, kana, group, district, profileUrl, current: true, asOf, sourceUrl: OITA_ROSTER_URL, counts: { rollcalls: 0 } });
  }
  for (const [name, { declared, rows }] of seats) {
    if (declared !== rows) throw new Error(`選挙区別名簿: ${name} の定数は ${declared} 人だが ${rows} 行しか読めない`);
  }
  if (members.length === 0) throw new Error("選挙区別名簿に議員が 1 人も居ない");
  return { members, asOf };
}
