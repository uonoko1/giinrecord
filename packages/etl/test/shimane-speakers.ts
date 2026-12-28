import { readFileSync } from "node:fs";
import { readPages } from "../src/sources/local/pdf-table.ts";

/**
 * 「歴代議長・副議長一覧」PDF → [就任日(ISO), 氏名] の列。
 * **左に議長・右に副議長の 2 つの表が横に並んでおり、代の番号も氏名も違う**
 * （例: 令和8年6月9日に **議長 83代 山根成二** と **副議長 93代 吉田雅紀** が同時に就任している）。
 * **取り違えると錨そのものが嘘になるので、x で左右を分ける。**
 * 行の形は `{代} {氏名} {和暦の日付}` が左右に 1 組ずつ（副議長だけの行・議長だけの行もある）。
 */
function parseSpeakers(bytes: Buffer, pages: Awaited<ReturnType<typeof readPages>>): { speakers: [string, string][]; vices: [string, string][] } {
  const speakers: [string, string][] = [];
  const vices: [string, string][] = [];
  for (const page of pages) {
    // 行にまとめる
    const byY = new Map<number, typeof page.items>();
    for (const it of page.items) {
      const k = [...byY.keys()].find((v) => Math.abs(v - it.y) < 3) ?? it.y;
      if (!byY.has(k)) byY.set(k, []);
      byY.get(k)!.push(it);
    }
    // 「議長」「副議長」の見出しの x で左右を分ける
    const headSpk = page.items.find((i) => i.str.trim() === "議長");
    const headVic = page.items.find((i) => i.str.trim() === "副議長");
    if (!headSpk || !headVic) continue;
    const split = (headSpk.x + headSpk.w + headVic.x) / 2;
    for (const [, items] of byY) {
      for (const [side, list] of [["L", speakers], ["R", vices]] as const) {
        const inSide = items.filter((i) => (side === "L" ? i.x < split : i.x >= split)).sort((a, b) => a.x - b.x);
        const line = inSide.map((i) => i.str).join(" ").replace(/[\s　]+/g, " ").trim().normalize("NFKC");
        // **氏名に空白が入る行がある**（`82 池田 一 令和7年6月9日`）ので `\S+?` では取りこぼす。
        // 代の番号と和暦の日付に挟まれた部分を氏名とし、**中の空白は落とす**（表決 PDF の氏名も空白なしで繋ぐ）。
        const m = line.match(/^(\d+)\s+(.+?)\s+(昭和|平成|令和)(\d+|元)年(\d{1,2})月(\d{1,2})日$/);
        if (!m) continue;
        const y = m[3] === "令和" ? 2018 + (m[4] === "元" ? 1 : Number(m[4])) : m[3] === "平成" ? 1988 + (m[4] === "元" ? 1 : Number(m[4])) : 1925 + (m[4] === "元" ? 1 : Number(m[4]));
        const iso = `${y}-${String(Number(m[5])).padStart(2, "0")}-${String(Number(m[6])).padStart(2, "0")}`;
        const name = m[2].replace(/[\s　]+/g, "");
        if (name === "〃") continue; // 同じ人の再任（前の行と同じ氏名。錨に使わない）
        list.push([iso, name]);
      }
    }
  }
  speakers.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  vices.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return { speakers, vices };
}

const rekidaiBytes = readFileSync(new URL("./fixtures/shimane/rekidai-gicho.pdf", import.meta.url));
export const { speakers, vices } = parseSpeakers(rekidaiBytes, await readPages(rekidaiBytes));
/** その日に在職している人（就任日 <= iso の最後の行）。 */
export const on = (tbl: [string, string][], iso: string): string => { let s = ""; for (const [d, n] of tbl) if (d <= iso) s = n; return s; };
/** その日の**直前**に在職していた人（就任日 < iso の最後の行）。辞職の行の除斥に使う。 */
export const before = (tbl: [string, string][], iso: string): string => { let s = ""; for (const [d, n] of tbl) if (d < iso) s = n; return s; };
