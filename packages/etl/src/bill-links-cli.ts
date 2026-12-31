import { fileURLToPath } from "node:url";
import { linkBillPages } from "./bill-links.ts";

/**
 * 日次の ETL が取り直さない回次の採決に、参院の議案ページの URL を付ける（docs/ops/etl.md）。
 * Usage: pnpm etl:bill-links <session>...
 */
const DATA = fileURLToPath(new URL("../../../data/", import.meta.url));
const sessions = process.argv.slice(2).map(Number);
if (sessions.length === 0 || !sessions.every(Number.isInteger)) throw new Error("usage: pnpm etl:bill-links <session>...");

for (const session of sessions) {
  const { rollCalls, linked } = await linkBillPages(DATA, session);
  console.log(`session ${session}: ${linked} of ${rollCalls} roll calls linked to a bill page`);
}
