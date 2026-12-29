import { parse } from "node-html-parser";
import { fetchText } from "../fetch.ts";
import { warekiToIso } from "./sangiin-members.ts";

/** 衆議院「国会会期一覧」（Shift_JIS）。召集された回次が新しい順に載る。 */
export const DIET_SESSIONS_URL = "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/shiryo/kaiki.htm";

export interface DietSession {
  session: number;
  /** 召集日（ISO） */
  convened: string;
}

export function parseDietSessions(html: string): DietSession[] {
  const out: DietSession[] = [];
  for (const tr of parse(html).querySelectorAll("tr")) {
    const cells = tr.querySelectorAll("td").map((td) => td.text.trim());
    const session = /^第(\d+)回/.exec(cells[0] ?? "")?.[1];
    if (session === undefined) continue;
    const convened = warekiToIso(cells[1] ?? "");
    if (!convened) throw new Error(`召集日が読めません（第${session}回: ${cells[1]}）: ${DIET_SESSIONS_URL}`);
    out.push({ session: Number(session), convened });
  }
  if (out.length === 0) throw new Error(`国会会期一覧から回次を 1 つも読めません: ${DIET_SESSIONS_URL}`);
  return out;
}

export async function fetchDietSessions(): Promise<DietSession[]> {
  return parseDietSessions(await fetchText(DIET_SESSIONS_URL, "shift_jis", { noCache: true }));
}
