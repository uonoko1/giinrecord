import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { readSessionsOnDisk } from "./dataset.ts";
import { OVERDUE_DAYS, overdueSessions, recentSessions, todayInJapan } from "./default-sessions.ts";
import { staleKokkaiSince } from "./kokkai.ts";
import { DIET_SESSIONS_URL, fetchDietSessions } from "./sources/diet-sessions.ts";
import { fetchCommitteeRosters } from "./sources/kokkai-committee.ts";
import { fetchShugiinNominations } from "./sources/shugiin-nominations.ts";
import { fetchShugiinRollCalls } from "./sources/shugiin-votes.ts";
import { fetchOfficialGroupNames, groupsToRecord } from "./sources/shugiin-groups.ts";
import { unreadRollCalls } from "./unread-rollcalls.ts";

/**
 * 召集された国会と、参院の投票結果一覧に在る採決が `data/` に入っているかを、公式の一覧と照合し、衆院の記名投票の会議録と、衆参の委員会の出席委員欄が読めるか、会派名が正式名称になっているかも見る（#1643）。日次の最後に走る。
 * 第222回は、日次が毎日成功したまま 85 日間 1 件も取り込まれなかった。一覧が読めないときも、確かめられていないので失敗にする。
 */
const DATA = fileURLToPath(new URL("../../../data/", import.meta.url));
const onDisk = await readSessionsOnDisk(DATA);
if (onDisk.length === 0) throw new Error("data/meta.json から回次を読めない");
const latest = Math.max(...onDisk);
const sessions = await fetchDietSessions();
const overdue = overdueSessions(sessions, onDisk, todayInJapan());
if (overdue.length) {
  console.error(`::error::召集から ${OVERDUE_DAYS} 日を過ぎた国会が data/ に無い: ${overdue.map((s) => `第${s.session}回（${s.convened} 召集）`).join("・")}。${DIET_SESSIONS_URL}`);
  process.exitCode = 1;
}
const recent = recentSessions(latest).filter((s) => onDisk.includes(s));
const unread = await unreadRollCalls(DATA, recent);
for (const { title, dateJa, href } of unread) {
  console.error(`::error::参議院の投票結果一覧に在る採決が data/ に無い: ${dateJa} ${title} ${href}`);
  process.exitCode = 1;
}
const abbreviated = JSON.parse(await readFile(`${DATA}unmatched-groups.json`, "utf8")) as { group: string; sourceUrl: string }[];
for (const { group, sourceUrl } of abbreviated) {
  console.error(`::error::正式名称の分からない会派を、名簿の略称のまま公開した: ${group} ${sourceUrl}`);
  process.exitCode = 1;
}
try {
  const missing = groupsToRecord(await fetchOfficialGroupNames());
  if (missing.length) throw new Error(`対応表に無いか、名前が違う会派がある: ${missing.join("・")}。shugiin-groups.ts を直す`);
} catch (e) {
  console.error(`::error::衆院の会派の一覧と対応表の照合: ${(e as Error).message}`);
  process.exitCode = 1;
}
const stale = await staleKokkaiSince(DATA);
if (stale) {
  console.error(`::error::国会会議録検索システムが止まっていたので、発言・委員会・衆議院の記名投票と首相の指名は ${stale} に取得した分のまま公開した（ほかの記録は更新した）`);
  process.exitCode = 1;
}
for (const session of stale ? [] : recent) {
  for (const [what, fetchVotes] of [["記名投票", fetchShugiinRollCalls], ["首相の指名", fetchShugiinNominations]] as const) {
    await fetchVotes(session, (e) => {
      console.error(`::error::衆議院の${what}が読めず、載せていない: ${e.message}`);
      process.exitCode = 1;
    });
  }
  for (const house of ["shugiin", "sangiin"] as const) {
    await fetchCommitteeRosters(session, house, (u) => {
      console.error(`::error::会議録の出席委員欄を最後まで読めず、委員会の役職が欠けている: ${u.date} ${u.meeting} ${u.sourceUrl}`);
      process.exitCode = 1;
    });
  }
}
console.log(`国会会期一覧の ${sessions.length} 回次と照合: data/ の最新は第${latest}回、取り込めていない回次は ${overdue.length}、直近の回次で読めていない採決は ${unread.length}`);
