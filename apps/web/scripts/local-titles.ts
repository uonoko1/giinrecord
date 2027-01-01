/**
 * Post-build step (cwd: apps/web): writes build/client/data/assemblies/rollcall-titles.json, the titles
 * of every local-assembly roll call, which the search on /rollcalls fetches. No data/assemblies/ → an empty list.
 * Usage: tsx scripts/local-titles.ts   (BUILD_DIR / SEIJI_DATA_DIR override the defaults)
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { defaultDataDir, readAssemblies, readLocalRollCallSummaries } from "../app/lib/data-files";
import { LOCAL_TITLES_PATH, localTitlesFile } from "../app/lib/local-titles";

const dataDir = defaultDataDir();
const dst = path.join(process.env.BUILD_DIR ?? path.resolve(process.cwd(), "build/client"), LOCAL_TITLES_PATH);
const assemblies = await Promise.all(
  ((await readAssemblies(dataDir)) ?? []).map(async (assembly) => ({ assembly, rollCalls: (await readLocalRollCallSummaries(dataDir, assembly.id)) ?? [] })),
);
const file = localTitlesFile(assemblies.filter((a) => a.rollCalls.length > 0));
await mkdir(path.dirname(dst), { recursive: true });
await writeFile(dst, JSON.stringify(file));
console.log(`local titles: ${file.reduce((n, [, , rows]) => n + rows.length, 0)} in ${file.length} assemblies -> ${dst}`);
