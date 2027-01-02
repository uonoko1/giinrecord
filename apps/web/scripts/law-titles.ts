/**
 * Post-build step (cwd: apps/web): writes build/client/data/laws/by-title.json, the published names of the
 * laws in each Diet title, which the search on a member page fetches. No data/laws/ → an empty list.
 * Usage: tsx scripts/law-titles.ts   (BUILD_DIR / SEIJI_DATA_DIR override the defaults)
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { defaultDataDir, readBills, readLawAbbreviations, readRollCallIndex } from "../app/lib/data-files";
import { LAW_TITLES_PATH, lawTitlesFile } from "../app/lib/law-titles";

const dataDir = defaultDataDir();
const dst = path.join(process.env.BUILD_DIR ?? path.resolve(process.cwd(), "build/client"), LAW_TITLES_PATH);
const titled = [...(await readRollCallIndex(dataDir)), ...(await readBills(dataDir))];
const file = lawTitlesFile(titled.map((t) => t.title), await readLawAbbreviations(dataDir));
await mkdir(path.dirname(dst), { recursive: true });
await writeFile(dst, JSON.stringify(file));
console.log(`law titles: ${Object.keys(file.titles).length} -> ${dst}`);
