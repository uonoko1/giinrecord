/**
 * Post-build step (cwd: apps/web): writes build/client/data/bills/unrecorded.json, the bills without
 * per-member votes, which the search on /rollcalls fetches. No data/bills/ → an empty list.
 * Usage: tsx scripts/unrecorded-bills.ts   (BUILD_DIR / SEIJI_DATA_DIR override the defaults)
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { defaultDataDir, readBills, readLawAbbreviations, readRollCallIndex } from "../app/lib/data-files";
import { withLaws } from "../app/lib/law-names";
import { UNRECORDED_BILLS_PATH, unrecordedBills } from "../app/lib/unrecorded-bills";

const dataDir = defaultDataDir();
const dst = path.join(process.env.BUILD_DIR ?? path.resolve(process.cwd(), "build/client"), UNRECORDED_BILLS_PATH);
const bills = withLaws(unrecordedBills(await readBills(dataDir), await readRollCallIndex(dataDir)), await readLawAbbreviations(dataDir));
await mkdir(path.dirname(dst), { recursive: true });
await writeFile(dst, JSON.stringify(bills));
console.log(`unrecorded bills: ${bills.length} -> ${dst}`);
