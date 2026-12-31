import { afterEach, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { defaultSessions, overdueSessions, todayInJapan } from "../src/default-sessions.ts";
import { resetOutageWaitsForTest } from "../src/sources/kokkai-fetch.ts";
import { speechPageUrl } from "../src/sources/kokkai-speeches.ts";
import { setCacheDirForTest, setFetchDepsForTest } from "../src/fetch.ts";
import { DIET_SESSIONS_URL, parseDietSessions } from "../src/sources/diet-sessions.ts";
import { billListUrl } from "../src/sources/sangiin-bills.ts";
import { memberListUrl } from "../src/sources/sangiin-members.ts";
import { sangiinQuestionListUrl } from "../src/sources/sangiin-questions.ts";
import { shugiinBillListUrl } from "../src/sources/shugiin-bills.ts";
import { shugiinQuestionListUrl } from "../src/sources/shugiin-questions.ts";

/** 日次が取り込む回次を、国会会期一覧から決める（#1643）。会期一覧は 2026-12-29 に取った Shift_JIS の生バイト。 */
const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/${name}.htm`, import.meta.url));
const KAIKI = fixture("shugiin-kaiki-20261229");
const sessions = parseDietSessions(iconv.decode(KAIKI, "Shift_JIS"));

describe("国会会期一覧", () => {
  test("第1回から第222回までの召集日を読む", () => {
    assert.deepEqual(sessions.map((s) => s.session), Array.from({ length: 222 }, (_, i) => 222 - i));
    assert.deepEqual(sessions.slice(0, 3), [
      { session: 222, convened: "2026-10-05", closes: "2026-12-23" }, { session: 221, convened: "2026-02-18", closes: "2026-07-25" }, { session: 220, convened: "2026-01-23", closes: "2026-01-23" },
    ]);
    assert.deepEqual(sessions.at(-1), { session: 1, convened: "1947-05-20", closes: "1947-12-09" });
    assert.deepEqual(parseDietSessions("<table><tr><td>第223回（常会）</td><td>令和9年1月10日</td><td></td></tr></table>"), [{ session: 223, convened: "2027-01-10" }]);
  });
  test("回次が 1 つも読めない・召集日が読めないページは例外にする", () => {
    assert.throws(() => parseDietSessions("<html><body>準備中</body></html>"), /1 つも読めません/);
    assert.throws(() => parseDietSessions("<table><tr><td>第223回（常会）</td><td>未定</td></tr></table>"), /召集日が読めません（第223回/);
  });
});

/** 第222回の取り込みに要る 5 つの一覧。中身は第221回の実ページで足りる（読めるかどうかだけを見る）。 */
const LISTS: Record<string, Buffer> = {
  [memberListUrl(222)]: fixture("sangiin-giin-221"),
  [billListUrl(222)]: fixture("gian-221"),
  [sangiinQuestionListUrl(222)]: fixture("sangiin-syuisyo-221"),
  [shugiinBillListUrl(222)]: fixture("shugiin-kaiji-221"),
  [shugiinQuestionListUrl(222)]: fixture("shugiin-shitsumon-kaiji221_l"),
};
const KOKKAI = speechPageUrl(222);
const EMPTY = Buffer.from("<html><body><table class='list_c'></table></body></html>");

describe("defaultSessions: 回次を指定しない実行で取り込む回次", () => {
  let pages: Record<string, Buffer | number>;
  const warnings: string[] = [];
  beforeEach(() => {
    pages = { [DIET_SESSIONS_URL]: KAIKI, ...LISTS, [KOKKAI]: Buffer.from('{"numberOfRecords":0}') };
    resetOutageWaitsForTest();
    warnings.length = 0;
    mock.method(console, "warn", (line: string) => { warnings.push(line); });
    setCacheDirForTest(mkdtempSync(join(tmpdir(), "giinrecord-sessions-")));
    setFetchDepsForTest({
      fetch: async (url: string | URL | Request) => {
        const page = pages[String(url)] ?? 404;
        return typeof page === "number" ? new Response("", { status: page }) : new Response(new Uint8Array(page));
      },
      sleep: async () => {},
    } as Parameters<typeof setFetchDepsForTest>[0]);
  });
  afterEach(() => { setFetchDepsForTest(undefined); setCacheDirForTest(undefined); mock.restoreAll(); });

  test("召集の日から、新しい回次とその前の 4 回次を取り込む。前の日は前のまま", async () => {
    assert.deepEqual(await defaultSessions([200, 220, 221], "2026-10-04"), [217, 218, 219, 220, 221]);
    assert.deepEqual(await defaultSessions([200, 220, 221], "2026-10-05"), [218, 219, 220, 221, 222]);
    assert.deepEqual(await defaultSessions([221, 222], "2026-12-29"), [218, 219, 220, 221, 222]);
    assert.deepEqual(warnings, []);
  });
  for (const url of Object.keys(LISTS)) {
    for (const [name, page] of [["まだ無い", 404], ["まだ空", EMPTY]] as const) {
      test(`新しい回次の一覧が${name}日は、警告して前の回次で続ける: ${url}`, async () => {
        pages[url] = page;
        assert.deepEqual(await defaultSessions([220, 221], "2026-10-06"), [217, 218, 219, 220, 221]);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /^::warning::第222回（2026-10-05 召集）はまだ取り込めない/);
        assert.ok(warnings[0].includes(url), warnings[0]);
      });
    }
  }
  test("会議録 API が止まっている日は、新しい回次を始めずに前の回次で続ける。戻った日に始める", async () => {
    const day = () => defaultSessions([220, 221], "2026-10-06");
    const healthy = pages[KOKKAI];
    pages[KOKKAI] = 500;
    assert.deepEqual(await day(), [217, 218, 219, 220, 221]);
    assert.match(warnings.at(-1)!, /^::warning::第222回.*国会会議録検索システムが止まっている/);
    pages[KOKKAI] = healthy;
    assert.deepEqual(await day(), [218, 219, 220, 221, 222]);
  });
  for (const [name, page] of [["取れない", 503], ["読めない", EMPTY]] as const) {
    test(`会期一覧が${name}日は、警告して data/ に在る最新の回次で続ける`, async () => {
      pages[DIET_SESSIONS_URL] = page;
      assert.deepEqual(await defaultSessions([221, 222], "2026-12-29"), [218, 219, 220, 221, 222]);
      assert.match(warnings.join("\n"), /^::warning::国会会期一覧が読めない/);
    });
  }
  test("data/ が空で会期一覧も読めなければ、取り込む回次が分からないので止める", async () => {
    pages[DIET_SESSIONS_URL] = 503;
    await assert.rejects(defaultSessions([], "2026-12-29"), /503/);
  });
});

describe("overdueSessions: 召集されたのに data/ に入っていない国会", () => {
  const numbers = (onDisk: number[], today: string) => overdueSessions(sessions, onDisk, today).map((s) => s.session);
  test("第222回が欠けたまま（2026-12-28 までの data/）なら名指しする。入っていれば空", () => {
    assert.deepEqual(numbers([219, 220, 221], "2026-12-28"), [222]);
    assert.deepEqual(numbers([219, 220, 221, 222], "2026-12-28"), []);
  });
  test("召集から 7 日は待つ", () => {
    assert.deepEqual(numbers([219, 220, 221], "2026-10-11"), []);
    assert.deepEqual(numbers([219, 220, 221], "2026-10-12"), [222]);
  });
  test("途中の回次の欠けも見る。対象にしていない古い回次は数えない", () => {
    assert.deepEqual(numbers([218, 220, 222], "2026-12-28"), [219, 221]);
  });
});

test("todayInJapan: 日次が始まる 21:00 UTC は、日本では翌日", () => {
  assert.equal(todayInJapan(new Date("2026-10-04T21:00:00Z")), "2026-10-05");
});
