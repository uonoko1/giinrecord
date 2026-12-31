import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FETCH_MAX_ATTEMPTS, setCacheDirForTest, setFetchDepsForTest } from "../src/fetch.ts";
import { fetchCommitteeAttendance } from "../src/sources/kokkai-attendance.ts";
import { fetchCommitteeRosters } from "../src/sources/kokkai-committee.ts";
import { KokkaiOutageError, OUTAGE_WAITS_MS, resetOutageWaitsForTest } from "../src/sources/kokkai-fetch.ts";
import { fetchSpeeches } from "../src/sources/kokkai-speeches.ts";
import { fetchShugiinNominations } from "../src/sources/shugiin-nominations.ts";
import { fetchShugiinRollCalls } from "../src/sources/shugiin-votes.ts";

/** 会議録 API が止まったときの、呼び出し箇所ごとの動き。実ネットワークに出ず、実時間も待たない。 */
const MEETING = readFileSync(new URL("./fixtures/kokkai-meeting-shugiin-20260313.json", import.meta.url), "utf8");
const NOMINATION = readFileSync(new URL("./fixtures/kokkai-meeting-shugiin-20260218.json", import.meta.url), "utf8");
const HEADERS: Record<string, string> = {
  参議院: `　　　出席者は左のとおり。
　　　　委員長　　　　　　　　　甲　　一郎君
　　　　　　　発議者　　　　　　乙　　二郎君
　　　本日の会議に付した案件
○法律案（参第一号）`,
  衆議院: `　出席委員
　　委員長　甲　　一郎君
　　………………………………`,
};

/** 2 ページ（記名投票は、検索と会議録 1 件）で答える会議録 API。 */
function answer(url: URL): string {
  const q = url.searchParams;
  if (url.pathname === "/api/meeting") return q.get("issueID") === "N" ? NOMINATION : MEETING;
  if (q.get("any") === "記名投票をもって") return JSON.stringify({ numberOfRecords: 1, speechRecord: [{ issueID: "X" }] });
  if (q.get("any") === "内閣総理大臣の指名を行います") return JSON.stringify({ numberOfRecords: 1, speechRecord: [{ issueID: "N" }] });
  const first = q.get("startRecord") === "1";
  const header = q.get("speaker") === "会議録情報";
  const n = first ? 1 : 2;
  return JSON.stringify({
    numberOfRecords: 101, nextRecordPosition: first ? 101 : null,
    speechRecord: [{
      speechID: `S${n}`, session: 221, speechOrder: header ? 0 : 1, speaker: "甲", nameOfMeeting: "予算委員会", issue: `第${n}号`, date: "2026-03-13",
      speech: header ? HEADERS[q.get("nameOfHouse")!]! : "○甲君　発言。", speechURL: `https://kokkai.ndl.go.jp/txt/S/${n}`,
    }],
  });
}

const SITES: Record<string, () => Promise<unknown[]>> = {
  "発言（参院）": () => fetchSpeeches(221, "sangiin", "all"),
  "発言（衆院）": () => fetchSpeeches(221, "shugiin", "all"),
  委員会の発議者: () => fetchCommitteeAttendance(221),
  "委員会の役職（参院）": () => fetchCommitteeRosters(221, "sangiin", () => undefined),
  "委員会の役職（衆院）": () => fetchCommitteeRosters(221, "shugiin", () => undefined),
  衆院の首相の指名: () => fetchShugiinNominations(221, () => undefined),
  衆院の記名投票: () => fetchShugiinRollCalls(221, () => undefined),
};

type Fail = () => Response;
const http = (status: number): Fail => () => new Response("", { status });
const closed: Fail = () => { throw new TypeError("fetch failed", { cause: new Error("other side closed") }); };
const cutOff: Fail = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError("terminated")) }));

let dir: string;
let requests: string[];
let sleeps: number[];
/** `down(n)` は、n 回目（1 から）のリクエストへの失敗。undefined なら答える。 */
function serve(down: (n: number) => Fail | undefined): void {
  requests = [];
  sleeps = [];
  resetOutageWaitsForTest();
  setFetchDepsForTest({
    fetch: (async (url: string) => { requests.push(url); return (down(requests.length) ?? (() => new Response(answer(new URL(url)))))(); }) as typeof fetch,
    sleep: async (ms) => { sleeps.push(ms); },
  });
}
const longWaits = () => sleeps.filter((ms) => OUTAGE_WAITS_MS.includes(ms));

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "etl-kokkai-")); setCacheDirForTest(dir); });
afterEach(async () => { setFetchDepsForTest(undefined); setCacheDirForTest(undefined); resetOutageWaitsForTest(); await rm(dir, { recursive: true }); });

for (const [name, get] of Object.entries(SITES)) {
  describe(`会議録 API が止まる: ${name}`, () => {
    test("1 回だけ 500、数分続く 500 のあとは、止まらなかった日と同じ記録になる", async () => {
      serve(() => undefined);
      const healthy = await get();
      assert.ok(healthy.length > 0 && requests.length === 2);
      serve((n) => (n === 2 ? http(500) : undefined));
      assert.deepEqual([await get(), longWaits()], [healthy, []]);
      serve((n) => (n >= 2 && n < 2 + 2 * FETCH_MAX_ATTEMPTS ? http(500) : undefined));
      assert.deepEqual([await get(), longWaits()], [healthy, OUTAGE_WAITS_MS.slice(0, 2)]);
    });
    test("ずっと続く、または途中のページから続くと、取れた分を返さず、停止の例外になる", async () => {
      for (const answered of [0, 1]) {
        serve((n) => (n > answered ? http(500) : undefined));
        await assert.rejects(get(), KokkaiOutageError);
        assert.deepEqual([longWaits(), requests.length], [OUTAGE_WAITS_MS, answered + FETCH_MAX_ATTEMPTS * (OUTAGE_WAITS_MS.length + 1)]);
      }
    });
    test("4xx と、読めない応答は停止とみなさず、待たずに止める", async () => {
      for (const [fail, message] of [[http(400), /^HTTP 400 /], [http(404), /^HTTP 404 /], [() => new Response("<html>"), /JSON/]] as const) {
        serve(() => fail);
        await assert.rejects(get(), (e: Error) => !(e instanceof KokkaiOutageError) && message.test(e.message));
        assert.deepEqual([longWaits(), requests.length], [[], 1]);
      }
    });
  });
}

test("接続の切断と、本文の途中で切れた応答も停止とみなす", async () => {
  for (const fail of [closed, cutOff, http(503)]) {
    serve(() => fail);
    await assert.rejects(SITES["発言（参院）"]!(), KokkaiOutageError);
  }
});

test("待つ時間は 1 回の実行の合計で決まる。戻ってからまた止まっても、初めからは待ち直さない", async () => {
  serve((n) => (n <= FETCH_MAX_ATTEMPTS ? http(500) : undefined));
  await SITES["発言（参院）"]!();
  const answered = requests.length;
  setFetchDepsForTest({ fetch: (async () => new Response("", { status: 500 })) as typeof fetch, sleep: async (ms) => { sleeps.push(ms); } });
  await assert.rejects(SITES["発言（参院）"]!(), KokkaiOutageError);
  assert.ok(answered > 0);
  assert.deepEqual(longWaits(), OUTAGE_WAITS_MS);
});
