/**
 * Post-build step (Issue #112, runs after `react-router build`, cwd: apps/web):
 * splits data/districts/by-zip.json (~10 MB, 120k zips) into build/client/data/districts/zip/{first3}.json
 * (at most 1,000 small files) and copies data/districts/meta.json next to them, so the Home 郵便番号 input
 * can fetch just the shard for the typed zip. members.json holds the current Diet members per district, whose names it shows (nginx serves /data/ with a 1h cache, same as /data/members/).
 * places.json maps municipality names to districts for the /members search; place-readings.json holds their kana readings.
 * No data/districts/ → no-op (the widget then reports 「該当する郵便番号が見つかりません」).
 * Usage: tsx scripts/shard-districts.ts   (BUILD_DIR / SEIJI_DATA_DIR override the defaults)
 */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ZipDistricts } from "@seiji-kiroku/shared";
import { defaultDataDir } from "../app/lib/data-files";
import type { MemberSummary } from "../app/lib/data-contract";
import { DISTRICTS_DATA_PATH, seatMembers, shardByZip } from "../app/lib/districts";
import { type ReadingRow, readingsFile, readingsInNames } from "../app/lib/place-readings";
import { type MunicipalityRow, placesFile } from "../app/lib/places";

const buildDir = process.env.BUILD_DIR ?? path.resolve(process.cwd(), "build/client");
const src = path.join(defaultDataDir(), "districts");
const dst = path.join(buildDir, ...DISTRICTS_DATA_PATH.split("/"));

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return null;
  }
}

const byZip = await readJson<Record<string, ZipDistricts>>(path.join(src, "by-zip.json"));
const municipalities = await readJson<(MunicipalityRow & ReadingRow)[]>(path.join(src, "municipalities.json"));
const members = await readJson<MemberSummary[]>(path.join(defaultDataDir(), "members", "index.json"));

if (byZip === null) {
  console.log("districts: data/districts/by-zip.json absent, nothing to shard");
} else {
  const shards = shardByZip(byZip);
  await mkdir(path.join(dst, "zip"), { recursive: true });
  for (const [prefix, shard] of shards) await writeFile(path.join(dst, "zip", `${prefix}.json`), JSON.stringify(shard));
  await copyFile(path.join(src, "meta.json"), path.join(dst, "meta.json"));
  if (members) await writeFile(path.join(dst, "members.json"), JSON.stringify(seatMembers(members)));
  if (municipalities) {
    const places = placesFile(byZip, municipalities);
    const readings = readingsFile(municipalities);
    await writeFile(path.join(dst, "places.json"), JSON.stringify({ ...places, alsoNames: readingsInNames(places, readings, members ?? []) }));
    await writeFile(path.join(dst, "place-readings.json"), JSON.stringify(readings));
  }
  console.log(`districts: ${Object.keys(byZip).length} zips -> ${shards.size} shards in ${dst}/zip + meta.json + members.json + places.json + place-readings.json`);
}
