import { test } from "node:test";
import assert from "node:assert/strict";
import type { Member, Speech } from "@seiji-kiroku/shared";
import { runEtl } from "./shugiin-etl-run.ts";

/**
 * 新しい回次が始まっても、前の回次の衆院の記録が消えないこと（#1643）。
 *
 * 衆院の名簿は「現在」の 1 枚しか公開されない。最新回次が第221回から第222回に進むと名簿は第222回だけを覆い、
 * 第221回の衆院の発言 34,261 件・委員会 2,048 件が在職未確認で落ちるところだった。
 */
const SRC = "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm";

const shugiin = (id: string, name: string, group: string, session: number): Member => ({
  id, name, kana: "かな", house: "shugiin", sourceUrl: SRC,
  terms: [{ house: "shugiin", group, district: "岡山1", from: "", sessionFrom: session }],
});
/** 最新回次 → そのとき公開されている「現在」の名簿。第222回には乙が居らず、丙が居て、甲の会派は改称している。 */
const ROSTERS: Record<number, Member[]> = {
  221: [shugiin("h_kou", "甲", "中道改革連合・無所属", 221), shugiin("h_otsu", "乙", "日本維新の会", 221)],
  222: [shugiin("h_kou", "甲", "中道", 222), shugiin("h_hei", "丙", "日本維新の会", 222)],
};
const speech = (session: number, speakerText: string, speakerGroup: string): Speech => ({
  id: `1${session}05254X00120260301_${speakerText}`, session, memberId: "", speakerText, speakerGroup, house: "shugiin",
  meeting: "本会議 第1号", date: session === 221 ? "2026-03-01" : "2026-11-01", excerpt: "抜粋", chars: 10,
  sourceUrl: `https://kokkai.ndl.go.jp/txt/1${session}05254X00120260301/1`,
} as Speech);
/** 丙の第221回の発言は、当時の名簿に丙が居ないので紐づけない（#230）。 */
const SPEECHES: Record<number, Speech[]> = {
  221: [speech(221, "甲", "中道改革連合・無所属"), speech(221, "乙", "日本維新の会"), speech(221, "丙", "日本維新の会")],
  222: [speech(222, "甲", "中道"), speech(222, "丙", "日本維新の会")],
};
interface Kept { name: string; current: boolean | undefined; terms: [string, number, number | undefined][]; speeches: number[] }

/** 空の `data/` から `pnpm etl <回次…>` を順に走らせ、最後の衆院議員と最後の実行のログを返す。名簿は、その時点の最新回次のもの。 */
async function etl(...runs: number[][]): Promise<{ members: Record<string, Kept>; log: string }> {
  const latest = runs.map((_, i) => Math.max(...runs.slice(0, i + 1).flat()));
  const { members, log } = await runEtl(runs.map((sessions, i) => ({ sessions, roster: ROSTERS[latest[i]], asOf: "2026-12-28", speeches: Object.values(SPEECHES).flat() })));
  const kept = Object.values(members).filter((m) => m.house === "shugiin").map((m): [string, Kept] =>
    [m.name, { name: m.name, current: m.current, terms: m.terms.map((x) => [x.group, x.sessionFrom, x.sessionTo]), speeches: m.speeches.map((x) => x.session) }]);
  return { members: Object.fromEntries(kept), log };
}

const AFTER: Record<string, Kept> = {
  甲: { name: "甲", current: true, terms: [["中道", 222, 222], ["中道改革連合・無所属", 221, 221]], speeches: [222, 221] },
  乙: { name: "乙", current: false, terms: [["日本維新の会", 221, 221]], speeches: [221] },
  丙: { name: "丙", current: true, terms: [["日本維新の会", 222, 222]], speeches: [222] },
};

for (const [name, runs] of [
  ["第221回を取り直しながら第222回を足す（日次）", [[221], [221, 222]]],
  ["第222回だけを足す（第221回は引き継ぎ）", [[221], [222]]],
  ["第222回が始まった次の日も同じ", [[221], [221, 222], [221, 222]]],
] satisfies [string, number[][]][]) {
  test(`#1643 ${name}: 第221回の衆院の発言は、当時の名簿に居た人に紐づいたまま残る`, async () => {
    assert.deepEqual((await etl(...runs)).members, AFTER);
  });
}

test("#236 過去の回次だけの実行でも、最新回次の衆院の発言を取得する。名簿の無い第216回は取らない", async () => {
  const { members, log } = await etl([221], [222], [216]);
  assert.deepEqual(members, AFTER);
  assert.deepEqual([...log.matchAll(/^session (\d+): \d+ shugiin speeches/gm)].map((m) => Number(m[1])), [222]);
});
