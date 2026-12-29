import { fileURLToPath } from "node:url";
import { readSessionsOnDisk } from "./dataset.ts";
import { OVERDUE_DAYS, overdueSessions, todayInJapan } from "./default-sessions.ts";
import { DIET_SESSIONS_URL, fetchDietSessions } from "./sources/diet-sessions.ts";

/**
 * 召集された国会が `data/` に入っているかを公式の会期一覧と照合する（#1643）。日次の最後に走る。
 * 第222回は、日次が毎日成功したまま 85 日間 1 件も取り込まれなかった。会期一覧が読めないときも、確かめられていないので失敗にする。
 */
const onDisk = await readSessionsOnDisk(fileURLToPath(new URL("../../../data/", import.meta.url)));
if (onDisk.length === 0) throw new Error("data/meta.json から回次を読めない");
const sessions = await fetchDietSessions();
const overdue = overdueSessions(sessions, onDisk, todayInJapan());
if (overdue.length) {
  console.error(`::error::召集から ${OVERDUE_DAYS} 日を過ぎた国会が data/ に無い: ${overdue.map((s) => `第${s.session}回（${s.convened} 召集）`).join("・")}。${DIET_SESSIONS_URL}`);
  process.exit(1);
}
console.log(`国会会期一覧の ${sessions.length} 回次と照合: data/ の最新は第${Math.max(...onDisk)}回、取り込めていない回次は 0`);
