import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { FETCH_MAX_ATTEMPTS, POLITENESS_FLOOR_MS, setFetchDepsForTest, sleep } from "../src/fetch.ts";
import { isAllowedByRobots, parseRobots, PoliteFetcher } from "../src/sources/local/polite-fetch.ts";

// 地方議会サイト向けの丁寧な取得（Issue #157）: 許可ホストだけ・robots.txt 遵守。

test("parseRobots: User-agent: * と giinrecord-etl の Disallow を集める（他の UA のブロックは無視）", () => {
  const rules = parseRobots(["User-agent: GPTBot", "Disallow: /", "", "User-agent: *", "Disallow: /secure/", "Disallow:", "# comment", "User-agent: giinrecord-etl", "Disallow: /private/*"].join("\n"));
  assert.deepEqual(rules.disallow, ["/secure/", "/private/*"]);
  assert.equal(isAllowedByRobots(rules, "https://www.pref.miyagi.jp/site/kengikai/x.html"), true);
  assert.equal(isAllowedByRobots(rules, "https://www.pref.miyagi.jp/secure/1/x.pdf"), false);
  assert.equal(isAllowedByRobots(rules, "https://www.pref.miyagi.jp/private/x"), false);
});

test("parseRobots: 連続する User-agent 行は同じブロック", () => {
  const rules = parseRobots(["User-agent: a", "User-agent: *", "Disallow: /x/"].join("\n"));
  assert.deepEqual(rules.disallow, ["/x/"]);
  assert.deepEqual(parseRobots(""), { disallow: [] });
});

test("PoliteFetcher: 許可ホスト以外・http は取得しない（ネットワークに出る前に例外）", async () => {
  const f = new PoliteFetcher("www.pref.miyagi.jp");
  await assert.rejects(() => f.text("https://example.com/x.html"), /host not allowed/);
  await assert.rejects(() => f.text("http://www.pref.miyagi.jp/x.html"), /host not allowed/);
  await assert.rejects(() => f.bytes("https://evil.example/x.pdf"), /host not allowed/);
});

// #1343: 2026-10-04 と 11-05 の月次 run が `SocketError: other side closed` の 1 回で落ちた。
// 再試行の方針そのもの（何を・何回・何秒）は fetch-retry.test.ts が持つ。ここは地方議会側がその経路を通ることを見る。
describe("PoliteFetcher: 一時的な失敗を再試行する（#1343）", () => {
  const HOST = "www.pref.miyagi.jp";
  const ROBOTS = `https://${HOST}/robots.txt`;
  const PAGE = `https://${HOST}/a.html`;
  const socketClosed = () => new TypeError("fetch failed", { cause: new Error("other side closed") });
  const ok = (body: string) => new Response(body, { status: 200 });

  /** URL ごとの台本で fetch を差し替え、呼ばれた URL と時刻を返す。 */
  const play = (steps: Record<string, (Response | Error)[]>, retrySleep: (ms: number) => Promise<unknown> = async () => {}) => {
    const calls: { url: string; at: number }[] = [];
    setFetchDepsForTest({
      fetch: (async (input: string | URL | Request) => {
        const url = String(input);
        calls.push({ url, at: Date.now() });
        const step = steps[url]?.shift();
        if (step === undefined) throw new Error(`台本に無い fetch: ${url}`);
        if (step instanceof Error) throw step;
        return step;
      }) as typeof fetch,
      sleep: retrySleep,
    });
    return calls;
  };
  const countOf = (calls: { url: string }[], url: string) => calls.filter((c) => c.url === url).length;

  afterEach(() => setFetchDepsForTest(undefined));

  test("ページの接続が 1 回切れても、2 回目の本文が返る", async () => {
    const calls = play({ [ROBOTS]: [new Response("", { status: 404 })], [PAGE]: [socketClosed(), ok("本文")] });
    assert.equal(await new PoliteFetcher(HOST).text(PAGE), "本文");
    assert.equal(countOf(calls, PAGE), 2);
  });

  test("robots.txt の接続が 1 回切れても、取り直した規則に従う（読めなかったことを「制限なし」にしない）", async () => {
    const calls = play({ [ROBOTS]: [socketClosed(), ok("User-agent: *\nDisallow: /a.html")] });
    await assert.rejects(() => new PoliteFetcher(HOST).text(PAGE), /refused by robots\.txt/);
    assert.equal(countOf(calls, ROBOTS), 2);
    assert.equal(countOf(calls, PAGE), 0);
  });

  test("切れ続けたら上限で諦め、URL の入った例外になる", async () => {
    const calls = play({ [ROBOTS]: [new Response("", { status: 404 })], [PAGE]: Array.from({ length: 9 }, socketClosed) });
    await assert.rejects(() => new PoliteFetcher(HOST).text(PAGE), (e: Error) => e.message.includes(PAGE) && e.message.includes("other side closed"));
    assert.equal(countOf(calls, PAGE), FETCH_MAX_ATTEMPTS);
  });

  test("404 は再試行しない", async () => {
    const calls = play({ [ROBOTS]: [new Response("", { status: 404 })], [PAGE]: [new Response("", { status: 404 })] });
    await assert.rejects(() => new PoliteFetcher(HOST).text(PAGE), /HTTP 404/);
    assert.equal(countOf(calls, PAGE), 1);
  });

  test("再試行した直後の次の取得も、最後の試行から 1 秒空ける", async () => {
    const next = `https://${HOST}/b.html`;
    const calls = play(
      { [ROBOTS]: [new Response("", { status: 404 })], [PAGE]: [socketClosed(), ok("a")], [next]: [ok("b")] },
      () => sleep(400),
    );
    const f = new PoliteFetcher(HOST);
    await f.text(PAGE);
    await f.text(next);
    const [, , lastTry, nextGet] = calls;
    const gap = nextGet!.at - lastTry!.at;
    // setTimeout は 1ms 早く起きることがある
    assert.ok(gap >= POLITENESS_FLOOR_MS - 5, `間隔 ${gap}ms`);
  });

  test("間隔は議会ごとに延ばせるが、下限より短くはならない（群馬。#769）", async () => {
    const gapOf = async (intervalMs: number) => {
      const calls = play({ [ROBOTS]: [new Response("", { status: 404 })], [PAGE]: [ok("a")] });
      await new PoliteFetcher(HOST, intervalMs).text(PAGE);
      return calls[1]!.at - calls[0]!.at;
    };
    assert.ok(await gapOf(1_500) >= 1_500 - 5);
    assert.ok(await gapOf(0) >= POLITENESS_FLOOR_MS - 5);
  });
});
