import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Bill } from "@seiji-kiroku/shared";
import { unknownReferrals } from "./bill-referral-check.ts";

/**
 * 付託先が許可リストに無い議案を `data/` から数える。日次の最後に走る。
 * 第222回の 4 件は、議員ページに「委員会名として未確認の記載」と出たまま誰にも知らされなかった。
 */
const dir = fileURLToPath(new URL("../../../data/bills/", import.meta.url));
const files = (await readdir(dir, { recursive: true })).filter((f) => /^\d+\/.+\.json$/.test(f)).sort();
if (files.length === 0) throw new Error("data/bills から議案を読めない");
const unknown: string[] = [];
for (const f of files) unknown.push(...unknownReferrals(JSON.parse(await readFile(dir + f, "utf-8")) as Bill));
if (unknown.length) {
  console.error(`::error::委員会名として未確認の付託先が ${unknown.length} 件ある: ${unknown.join("・")}。数え直して bill-referral-committees.ts に足す（docs/research/bill-referral.md の 9 節）`);
  process.exit(1);
}
console.log(`議案 ${files.length} 件の付託先を確認: 未確認の委員会名は 0`);
