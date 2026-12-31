import { parse } from "node-html-parser";
import type { DietSession } from "@seiji-kiroku/shared";
import { fetchText } from "../fetch.ts";
import { warekiToIso } from "./sangiin-members.ts";

/** 衆議院「国会会期一覧」（Shift_JIS）。召集された回次が新しい順に載る。 */
export const DIET_SESSIONS_URL = "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/shiryo/kaiki.htm";

/** `closes` は会期終了日（解散なら解散の日）。延長されると変わる。まだ書かれていなければ省く。 */
export interface ListedSession extends DietSession { closes?: string }

export function parseDietSessions(html: string): ListedSession[] {
  const out: ListedSession[] = [];
  for (const tr of parse(html).querySelectorAll("tr")) {
    const cells = tr.querySelectorAll("td").map((td) => td.text.trim());
    const session = /^第(\d+)回/.exec(cells[0] ?? "")?.[1];
    if (session === undefined) continue;
    const convened = warekiToIso(cells[1] ?? "");
    if (!convened) throw new Error(`召集日が読めません（第${session}回: ${cells[1]}）: ${DIET_SESSIONS_URL}`);
    const closes = warekiToIso(cells[2] ?? "");
    out.push({ session: Number(session), convened, ...(closes ? { closes } : {}) });
  }
  if (out.length === 0) throw new Error(`国会会期一覧から回次を 1 つも読めません: ${DIET_SESSIONS_URL}`);
  return out;
}

export async function fetchDietSessions(): Promise<ListedSession[]> {
  return parseDietSessions(await fetchText(DIET_SESSIONS_URL, "shift_jis", { noCache: true }));
}
