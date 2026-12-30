/**
 * 明朝700 のサブセットに無い字が、公開した `data/` に在るかを数える。日次の ETL の最後に走る。
 *
 *   pnpm --filter web font-subset-check
 *
 * 無い字は端末の書体で出るので、読めなくはならない。だから公開は止めず、1 字でも在れば赤にして知らせる。
 * 直し方は docs/ops/fonts.md の手順 B。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { missingFromSubset, parseSubsetChars, SUBSET_CHARS_FILE } from "../app/lib/font-subset";
import { dataHeadChars } from "../app/lib/head-font-data-chars";
import { readHeadFontDataSource } from "../app/lib/head-font-data-source";

const dataDir = process.env.SEIJI_DATA_DIR ?? fileURLToPath(new URL("../../../data", import.meta.url));
const source = readHeadFontDataSource(dataDir);
if (!source.members?.length) throw new Error(`${dataDir} から議員を読めない`);
const needed = dataHeadChars(source);
const subset = parseSubsetChars(readFileSync(new URL(`../public/fonts/${SUBSET_CHARS_FILE}`, import.meta.url), "utf8"));
const { fallback, unreadable } = missingFromSubset(needed, subset);
const missing = [...fallback, ...unreadable];
if (missing.length) {
  const names = source.members.flatMap(({ name = "" }) => (missing.some((c) => name.includes(c)) ? [name] : []));
  const shown = missing.map((c) => `${c} U+${c.codePointAt(0)!.toString(16).toUpperCase()}`).join("・");
  console.error(`::error::見出しのフォントに ${missing.length} 字足りない（端末の書体で出ている）: ${shown}。氏名は ${names.length} 人: ${names.slice(0, 20).join("、")}。docs/ops/fonts.md の手順 B で作り直す`);
  process.exit(1);
}
console.log(`見出しのフォントは、data/ の ${needed.size} 字をすべて持っている`);
