import { fetchText, doSleep, TemporaryFetchError } from "../fetch.ts";

const MINUTE_MS = 60_000;
/**
 * 会議録 API が止まっているあいだ、次に試すまでの待ち。1 回の実行の全リクエストで分け合い（合計 15 分）、使い切ったら停止とみなす。
 * 停止は 1〜2 分で戻ることも、1 時間以上続くこともある（2026-12-31 実測）。長い停止は待たずに前回の記録で公開する（kokkai.ts）。
 */
export const OUTAGE_WAITS_MS: readonly number[] = [1 * MINUTE_MS, 2 * MINUTE_MS, 4 * MINUTE_MS, 8 * MINUTE_MS];
let waits = [...OUTAGE_WAITS_MS];
export function resetOutageWaitsForTest(): void { waits = [...OUTAGE_WAITS_MS]; }

/** 待っても会議録 API が戻らなかった。4xx と、読めない応答はこれにしない（待っても直らないので、実行を止める）。 */
export class KokkaiOutageError extends Error {}

export async function fetchKokkaiJson(url: string, session: number): Promise<unknown> {
  for (;;) {
    try {
      return JSON.parse(await fetchText(url, "utf-8", { noCache: true, session }));
    } catch (err) {
      if (!(err instanceof TemporaryFetchError)) throw err;
      const wait = waits.shift();
      if (wait === undefined) throw new KokkaiOutageError(`国会会議録検索システムが止まっている: ${err.message}`, { cause: err });
      console.warn(`kokkai: ${err.message}. Next attempt in ${wait / MINUTE_MS} min`);
      await doSleep(wait);
    }
  }
}
