import { fileURLToPath } from "node:url";
import { buildLocalAssembly, defaultSessionsFor, describeUnmatched, LOCAL_SOURCES, validateLocalAssemblies, writeLocalAssembly } from "./local-assemblies.ts";
import { keepFormerMembers, publishedRoster } from "./local-former-members.ts";
import { rosterBehind } from "./local-term.ts";
import { publishedSessions, runKeepingPublished } from "./local-published-sessions.ts";
import { dietAssemblies, readSessionsOnDisk } from "./dataset.ts";

/**
 * 地方議会 ETL（月次。.github/workflows/local-assemblies.yml）。議会ごとの取得部は `LOCAL_SOURCES`、書き出す形は `local-assemblies.ts`。
 * Usage: pnpm etl:local <miyagi|tokushima|tottori|mie|nara|shimane|kochi|shiga|aomori|akita|saga|yamanashi|okinawa|oita|kumamoto|gunma> [--sessions N]
 *   N の既定は議会ごと（`defaultSessionsFor`。#901）。一律の数にしないのは、名簿が「今の 1 枚」しか無く、
 *   一般選挙をまたぐと引退した議員の票が今の別人に付きうるため（#569。任期の境は議会ごとに違う）。
 * 秋田の賛否 PDF 154 本の実測（#753。`akita/votes-pdf.ts` が設計に取り込んだ罠の規模）: `/Rotate 90` が 96 ページ / 70 本、
 *   議員の帯の外の stray な `議` が 5,298 個 / 154 本すべて、1 行の中で分割単位が揃わないのが 110 本 / 2,780 アイテム。
 */
const DATA = fileURLToPath(new URL("../../../data/", import.meta.url));
const args = process.argv.slice(2);
const target = args[0] ?? "";
const sessionsFlag = args.indexOf("--sessions");
const explicitSessions = sessionsFlag >= 0;
const sessions = explicitSessions ? Number(args[sessionsFlag + 1]) : defaultSessionsFor(target);
const source = Object.hasOwn(LOCAL_SOURCES, target) ? LOCAL_SOURCES[target] : undefined;
if (!source || !Number.isInteger(sessions) || sessions < 1) {
  console.error(`Usage: pnpm etl:local <${Object.keys(LOCAL_SOURCES).join("|")}> [--sessions N]`);
  process.exit(2);
}
const fetchedAt = new Date().toISOString();

// `--sessions` を明示した人は範囲を自分で決めているので、公開済みの会期を守るのは既定のときだけ
const published = explicitSessions ? [] : await publishedSessions(DATA, source.assembly.id);
const fetched = await runKeepingPublished(source, published, { sessions, fetchedAt, log: (line) => console.log(line) });
const run = keepFormerMembers(await publishedRoster(DATA, source.assembly.id), fetched, fetchedAt);
for (const m of run.roster.members) if (!m.current) console.log(`${m.id} ${m.name}: not in the roster since ${m.unlistedOn} (last listed on ${m.lastListedOn}); kept as a former member`);
const behind = rosterBehind(run.roster.members.filter((m) => m.current), run.rollCalls);
if (behind) console.warn(`the roster still lists the previous term; votes from ${behind.firstDay} on are left unmatched until the assembly updates it`);
const built = buildLocalAssembly({
  assembly: source.assembly,
  members: run.roster.members,
  rollCalls: run.rollCalls,
  fetchedAt,
  rosterAsOf: run.roster.asOf,
  sources: run.sources,
  sessions: run.sessions,
  unmatched: run.unmatched,
  ...(run.unreadableSources?.length ? { unreadableSources: run.unreadableSources } : {}),
});
console.log(`rollcalls: ${built.meta.counts.rollcalls}, cells: ${built.meta.counts.cells}, unknown cells (kept as 不明, not guessed): ${built.meta.counts.unknownCells}`);
if (built.unmatched.length) {
  console.warn(`names in the PDF not matched to the roster (memberId left empty; see data/assemblies/${source.assembly.id}/unmatched.json): ${built.unmatched.length}`);
  for (const u of built.unmatched) console.warn(`  ${describeUnmatched(u, built.index)}`);
}
// 日次 ETL がまだ #156 以降の形で走っていないと assemblies/index.json に国会の 2 行が無いので、ここで補う
const dietSessions = await readSessionsOnDisk(DATA);
await writeLocalAssembly(DATA, built, dietSessions.length ? { national: dietAssemblies(Math.max(...dietSessions)) } : {});

const violations = await validateLocalAssemblies(DATA);
if (violations.length) {
  console.error(`local assembly contract violations: ${violations.length}`);
  for (const line of violations) console.error(`  ${line}`);
  process.exit(1);
}
console.log("done");
