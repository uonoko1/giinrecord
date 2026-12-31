import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DietSession, MisfiledRollCall, RollCall, RollCallSummary } from "@seiji-kiroku/shared";
import { latestConvened } from "./default-sessions.ts";
import { DIET_SESSIONS_URL, fetchDietSessions, type ListedSession } from "./sources/diet-sessions.ts";

/**
 * 採決の日付が、掲載された回次の会期に在るかの照合。
 * 参議院のサイトは、第219回（2025-11-28）の採決 10 件を第209回のページにも「第209回国会」として載せている
 * （2026-12-30 確認。https://www.sangiin.go.jp/japanese/touhyoulist/209/vote_ind.htm ）。
 */
export const DIET_SESSIONS_FILE = "diet-sessions.json";
export const MISFILED_FILE = "misfiled-rollcalls.json";

/** 国会会期一覧。読めない日は前回の一覧を使う。どちらも無ければ照合できないので止める。 */
export async function currentDietSessions(dir: string): Promise<ListedSession[]> {
  try {
    return await fetchDietSessions();
  } catch (err) {
    const previous = await readRows<DietSession>(dir, DIET_SESSIONS_FILE);
    if (previous.length === 0) throw err;
    console.warn(`::warning::国会会期一覧が読めないので、採決の日付は前回の一覧と照合する（${DIET_SESSIONS_URL}）`);
    return previous;
  }
}

/** 今回取り直さない回次の記録。取り直す回次の分は、取り直した結果で作り直す。 */
export async function carriedMisfiled(dir: string, carried: readonly number[]): Promise<MisfiledRollCall[]> {
  return (await readRows<MisfiledRollCall>(dir, MISFILED_FILE)).filter((r) => carried.includes(r.session));
}

/** 会期に合わない採決なら、載せない理由の記録。その日の回次は「その日までに召集された最新の回次」。会期は延長されるので終了日では見ない。 */
export function misfiledRollCall(rc: Pick<RollCall, "id" | "session" | "date" | "title" | "sourceUrl">, sessions: readonly DietSession[]): MisfiledRollCall | undefined {
  const heldInSession = latestConvened(sessions, rc.date)?.session;
  if (heldInSession === rc.session) return undefined;
  return { id: rc.id, session: rc.session, date: rc.date, title: rc.title, sourceUrl: rc.sourceUrl, heldInSession };
}

export function sessionDateViolations(rollCalls: readonly RollCallSummary[], sessions: readonly DietSession[]): string[] {
  return rollCalls.flatMap((rc) => {
    const held = latestConvened(sessions, rc.date)?.session;
    return held === rc.session ? [] : [`rollcalls/index.json ${rc.id}: ${rc.date} is in session ${held ?? "(unknown)"}, not ${rc.session}`];
  });
}

async function readRows<T>(dir: string, file: string): Promise<T[]> {
  try {
    return JSON.parse(await readFile(join(dir, file), "utf8")) as T[];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}
