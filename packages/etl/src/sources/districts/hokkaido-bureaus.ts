import { parse } from "node-html-parser";
import { fetchText } from "../../fetch.ts";

/**
 * 公職選挙法 別表第一の北海道は市を名指しし、町村は「北海道後志総合振興局管内」のように振興局でまとめる。
 * 振興局ごとの所管市町村（35 市 129 町 15 村）はこのページから取る。構造（2026-08-23 確認）:
 *   <h2 id="sorachi"><a href="…">空知総合振興局</a></h2> … <p>夕張市 ／岩見沢市 ／… ／沼田町</p>
 */
export const HOKKAIDO_BUREAUS_URL = "https://www.pref.hokkaido.lg.jp/gyosei/shicho/index.html";

const BUREAU_COUNT = 14;

export function parseHokkaidoBureaus(html: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  // DOM の入れ子では切らない。所管市町村の <p> は <div> の内側にも外側にもある
  const blocks = html.split(/(?=<h2\b)/i).filter((b) => /^<h2 id=/i.test(b));
  for (const block of blocks) {
    const root = parse(block);
    const name = root.querySelector("h2")?.text.replace(/\s/g, "") ?? "";
    if (!name.endsWith("振興局")) continue;
    const list = root.querySelectorAll("p").find((el) => el.text.includes("／"));
    if (!list) throw new Error(`hokkaido: municipality list (「市 ／町 ／…」) not found after ${name}`);
    out.set(name, list.text.split("／").map((s) => s.replace(/\s/g, "")).filter(Boolean));
  }
  if (out.size !== BUREAU_COUNT) {
    throw new Error(`hokkaido: expected ${BUREAU_COUNT} bureaus, got ${out.size} (${[...out.keys()].join(", ")}) — page layout changed?`);
  }
  return out;
}

export async function fetchHokkaidoBureaus(): Promise<Map<string, string[]>> {
  return parseHokkaidoBureaus(await fetchText(HOKKAIDO_BUREAUS_URL, "utf-8", { noCache: true }));
}
