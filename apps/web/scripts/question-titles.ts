/**
 * Post-build step (cwd: apps/web): writes build/client/data/questions/titles.json, the written questions
 * of every Diet member, which the search on /rollcalls fetches. No data/members/ → an empty list.
 * Usage: tsx scripts/question-titles.ts   (BUILD_DIR / SEIJI_DATA_DIR override the defaults)
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { defaultDataDir, readQuestioners } from "../app/lib/data-files";
import { QUESTION_TITLES_PATH, questionTitles } from "../app/lib/question-titles";

const dst = path.join(process.env.BUILD_DIR ?? path.resolve(process.cwd(), "build/client"), QUESTION_TITLES_PATH);
const titles = questionTitles(await readQuestioners(defaultDataDir()));
await mkdir(path.dirname(dst), { recursive: true });
await writeFile(dst, JSON.stringify(titles));
console.log(`question titles: ${titles.length} -> ${dst}`);
