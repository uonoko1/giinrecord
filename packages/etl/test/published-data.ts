import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LocalAssemblyMeta, LocalMember, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { countMismatchesOf, lossyNameMatchesOf, sessionRosterCoverageOf } from "../src/local-assemblies.ts";
import { rosterBehind } from "../src/local-term.ts";

/**
 * 本番 `data/` を読むテストの共有の入口。
 *
 * **固定した実測値は「測った範囲」（`MEASURED`）にだけ当てる。** 県議会が新しい会期を公表しても動かない。
 * 新しい会期にも効く検査は `published-invariants.test.ts` に置く。
 */
export const DATA = process.env.SEIJI_DATA_DIR ?? fileURLToPath(new URL("../../../data/", import.meta.url));

export type LocalPref = keyof typeof MEASURED;

/**
 * 実測値を固定したときの範囲と名簿。`from` は最初の議決日（測ったあとで古い会期を足した議会だけが持つ）。`through` は最終議決日（会期で切らないのは、同じ会期に採決が増える県があるため）。
 * `unmatched` はそのとき名簿に寄らなかった氏名（原文のまま）。**新しい `data/` に合わせて書き換えない。**
 * `unreadThen` は、範囲の中にあるが測ったときは読めず、後から足した会期（佐賀の、字が輪郭だけの 5 会期）。
 * `unreadRowsThen` は、同じく後から足した行の id（高知の、1 つの番号に採決が 2 行以上ある議案の、番号の字が無い行）。
 */
export const MEASURED = {
  "pref-02": { through: "2026-06-29", rosterAsOf: "2026-05-25", members: 46, unmatched: ["和 田 寛 司", "噰 引 ユキ子", "工 藤 貴 弘", "谷 川 政 人", "関 良", "阿 部 広 悦"] },
  "pref-04": { through: "2026-07-07", rosterAsOf: "2026-09-17", members: 56, unmatched: ["ゆさみゆき", "中島 源陽", "渡辺 勝幸", "渡辺 重益"] },
  "pref-05": { through: "2026-07-03", rosterAsOf: "2026-07-24", members: 41, unmatched: ["沼 谷 純", "鈴 木 健 太"] },
  "pref-19": { through: "2026-12-17", rosterAsOf: "2026-12-14", members: 35, unmatched: ["小沢栄一", "望月大輔", "杉山 肇", "飯島 修"] },
  "pref-24": { through: "2026-06-30", rosterAsOf: "2025-11-18", members: 47, unmatched: ["三谷 哲央", "下野 幸助", "下野 幸助 ※１", "小島 智子", "平畑 武", "稲森 稔尚"] },
  "pref-25": { through: "2026-08-10", rosterAsOf: "2026-09-23", members: 42, unmatched: ["□ 正 \u{F9DC}", "九 里 学", "大 野 和 三 郎", "大野和三郎", "岩 佐 弘 明", "河 井 昭 成", "白 井 幸 則", "角 田 航 也", "重 田 剛"] },
  "pref-29": { from: "2025-10-09", through: "2026-07-02", rosterAsOf: "2026-04-24", members: 40, unmatched: [] },
  "pref-31": { from: "2023-12-04", through: "2026-06-29", rosterAsOf: "2023-04-30", members: 35, unmatched: ["内田隆議員", "藤縄議員"] },
  "pref-32": { from: "2025-06-09", through: "2026-07-02", rosterAsOf: "2023-05-17", members: 35, unmatched: [] },
  "pref-36": { from: "2025-11-28", through: "2026-09-11", rosterAsOf: "2026-09-20", members: 36, unmatched: ["北島 一人", "古川 広志"] },
  "pref-39": { from: "2025-06-27", through: "2026-07-10", unreadRowsThen: /号-\d+$/, rosterAsOf: "2026-07-30", members: 36, unmatched: ["橋本敏男", "武石利彦", "田所裕介"] },
  "pref-41": { through: "2026-07-01", unreadThen: ["2024-06-teirei-list06322", "2024-09-teirei-list06357", "2024-11-teirei-list06376", "2025-06-teirei-list06485", "2025-11-teirei-list06546"], rosterAsOf: "2025-04-01", members: 37, unmatched: ["桃崎裕介", "猪村理恵子"] },
  "pref-10": { through: "2026-12-11", rosterAsOf: "2026-12-23", members: 45, unmatched: ["小川晶", "星名建市", "相沢崇文", "神田和生", "穂積昌信"] },
  "pref-43": { through: "2026-12-17", rosterAsOf: "2026-12-26", members: 46, unmatched: ["星野愛斗", "末松直洋", "鎌田聡"] },
  "pref-44": { through: "2026-12-11", rosterAsOf: "2026-04-07", members: 42, unmatched: ["井 上 明 夫"] },
  "pref-47": { through: "2026-12-21", rosterAsOf: "2026-03-26", members: 46, unmatched: ["座波一", "照屋大河", "花城大輔", "高屋優"] },
} as const satisfies Record<string, { from?: string; through: string; unreadThen?: readonly string[]; unreadRowsThen?: RegExp; rosterAsOf: string; members: number; unmatched: readonly string[] }>;

export const LOCAL_PREFS = Object.keys(MEASURED).sort() as LocalPref[];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const readJson = <T>(...path: string[]): T => JSON.parse(readFileSync(join(DATA, ...path), "utf-8")) as T;

/** 氏名の突き合わせ用に空白と異体字セレクタを落とす */
export const flatName = (s: string): string => s.normalize("NFC").replace(/[\s　\u{E0100}-\u{E01EF}\u{FE00}-\u{FE0F}]/gu, "");

const cache = new Map<string, LocalRollCall[]>();
/** 公表した全部の採決 */
export const publishedRollCalls = (pref: LocalPref): LocalRollCall[] => {
  const hit = cache.get(pref);
  if (hit) return [...hit];
  const base = join(DATA, "assemblies", pref, "rollcalls");
  const out = readdirSync(base, { recursive: true, encoding: "utf-8" })
    .filter((f) => f.endsWith(".json") && !/(^|[\\/])index\.json$/.test(f)).sort(cmp)
    .map((f) => JSON.parse(readFileSync(join(base, f), "utf-8")) as LocalRollCall);
  cache.set(pref, out);
  return [...out];
};
export const publishedMeta = (pref: LocalPref): LocalAssemblyMeta => readJson("assemblies", pref, "meta.json");
export const publishedUnmatched = (pref: LocalPref): LocalUnmatchedName[] => readJson("assemblies", pref, "unmatched.json");
/** ページのある議員（元職を含む） */
export const publishedMembers = (pref: LocalPref): LocalMember[] =>
  readJson<LocalMember[]>("members", "index.json").filter((m) => m.assemblyId === pref);
/** いまの名簿に載っている議員 */
export const publishedRoster = (pref: LocalPref): LocalMember[] => publishedMembers(pref).filter((m) => m.current);

/**
 * 名簿で読んだ採決。改選のあと県が名簿を直すまでは、新しい任期の採決を誰にも付けないので（`rosterBehind`）、そのあいだだけ全部の採決より少ない。
 * 誰にも付いていないことは `published-invariants.test.ts` が見る。
 */
export const rosterRollCalls = (pref: LocalPref): LocalRollCall[] => {
  const all = publishedRollCalls(pref);
  const behind = rosterBehind(publishedRoster(pref), all);
  return behind ? all.filter((rc) => rc.date < behind.firstDay) : all;
};
/** 名簿で読んだ採決に、名簿に寄らなかった票がある氏名 */
export const rosterUnmatched = (pref: LocalPref): LocalUnmatchedName[] => {
  const read = new Set(rosterRollCalls(pref).map((rc) => rc.id));
  return publishedUnmatched(pref).filter((u) => u.rollCallIds.some((id) => read.has(id)));
};

/** 議員の行に出してよい欄。名簿に載っていても、住所・電話・写真は出さない */
const MEMBER_FIELDS: readonly string[] = ["asOf", "assemblyId", "counts", "current", "district", "group", "id", "kana", "lastListedOn", "name", "notListedOn", "profileUrl", "rosterId", "sourceUrl", "unlistedOn"];
export const extraMemberFields = (pref: LocalPref): string[] =>
  [...new Set(publishedMembers(pref).flatMap((m) => Object.keys(m)))].filter((k) => !MEMBER_FIELDS.includes(k));

/** 測った範囲の採決（中身は公表したまま） */
export const measuredRollCalls = (pref: LocalPref): LocalRollCall[] => {
  const { from = "", through, unreadThen = [], unreadRowsThen }: { from?: string; through: string; unreadThen?: readonly string[]; unreadRowsThen?: RegExp } = MEASURED[pref];
  return publishedRollCalls(pref).filter((rc) => from <= rc.date && rc.date <= through && !unreadThen.includes(rc.sessionId) && !unreadRowsThen?.test(rc.id));
};

/**
 * 測ったときに名簿へ寄っていなかった票か。名簿は選挙・辞職で動くので、いまの `memberId` では数えない
 * （いまの `memberId` が正しいことは `published-invariants.test.ts` が全会期で見る）。
 */
export const wasUnmatched = (pref: LocalPref, v: { nameText: string }): boolean =>
  (MEASURED[pref].unmatched as readonly string[]).includes(v.nameText);

/** 測ったときに誰の票だったか。寄らなかった票は `""`、その後に名簿から消えた人は `left:氏名` */
export const personOf = (pref: LocalPref, v: { nameText: string; memberId: string }): string =>
  wasUnmatched(pref, v) ? "" : v.memberId || `left:${flatName(v.nameText)}`;

/** 測った範囲で名簿に寄っていた人と、その範囲の採決数。氏名は名簿の表記（名簿から消えた人は票の表記） */
export const measuredPeople = (pref: LocalPref): { id: string; name: string; counts: { rollcalls: number } }[] => {
  const names = new Map<string, string>(publishedMembers(pref).map((m) => [m.id, m.name]));
  const people = new Map<string, { id: string; name: string; counts: { rollcalls: number } }>();
  for (const v of measuredRollCalls(pref).flatMap((r) => r.votes)) {
    const id = personOf(pref, v);
    if (id === "") continue;
    const p = people.get(id) ?? { id, name: names.get(id) ?? v.nameText, counts: { rollcalls: 0 } };
    p.counts.rollcalls++;
    people.set(id, p);
  }
  return [...people.values()].sort((a, b) => cmp(a.id, b.id));
};

/** 測った範囲の票のうち、測ったときに寄らなかった氏名の行。その後に本人の元職のページへ付いた票も含む */
export const measuredUnmatched = (pref: LocalPref): LocalUnmatchedName[] => {
  const key = (u: { nameText: string; group: string }): string => `${u.nameText}\t${u.group}`;
  const now = new Map(publishedUnmatched(pref).map((u) => [key(u), u]));
  const rows = new Map<string, LocalUnmatchedName>();
  for (const rc of measuredRollCalls(pref)) {
    for (const v of rc.votes.filter((v) => wasUnmatched(pref, v))) {
      const row = rows.get(key(v)) ?? { ...now.get(key(v)), nameText: v.nameText, group: v.group, rollCallIds: [] };
      row.rollCallIds.push(rc.id);
      rows.set(key(v), row);
    }
  }
  return [...rows.values()].map((u) => ({ ...u, rollCallIds: u.rollCallIds.sort(cmp) })).sort((a, b) => cmp(a.nameText, b.nameText) || cmp(a.group, b.group));
};

/** 測った範囲の採決と、測ったときの名簿の大きさから組み直した `sessionRosterCoverage` */
export const measuredCoverage = (pref: LocalPref): LocalAssemblyMeta["sessionRosterCoverage"] => {
  const then = measuredRollCalls(pref).map((rc) => ({
    ...rc,
    votes: rc.votes.map((v) => ({ ...v, memberId: personOf(pref, v) as typeof v.memberId })),
  }));
  return sessionRosterCoverageOf(then, Array.from({ length: MEASURED[pref].members }, (_, i) => ({ id: `m${i}` })));
};

/**
 * 名簿で読んだ全会期の `sessionRosterCoverage` を、元職も名簿に居る人として数え直したもの。元職の票は本人に付いているので、分からない氏名に数えない。
 * これで席が大きく入れ替わっていれば、選挙の前の会期をいまの名簿だけで読んでいる。元職を外して数えると、改選のたびに正しいデータが赤くなる。
 */
export const coverageWithFormer = (pref: LocalPref): LocalAssemblyMeta["sessionRosterCoverage"] =>
  sessionRosterCoverageOf(rosterRollCalls(pref), publishedMembers(pref).map(({ id }) => ({ id })));

/** 測った範囲の採決から数え直した `meta.json`。`meta.json` そのものの一致は `published-invariants.test.ts` が見る */
export const measuredMeta = (pref: LocalPref): LocalAssemblyMeta => {
  const meta = publishedMeta(pref);
  const rcs = measuredRollCalls(pref);
  const cells = rcs.flatMap((r) => r.votes);
  const { mismatches, checked } = countMismatchesOf(rcs);
  const lossy = lossyNameMatchesOf(rcs, publishedMembers(pref)).sort((a, b) => cmp(a.nameText, b.nameText) || cmp(a.memberId, b.memberId));
  // 測った範囲の外の採決だけが使う PDF と会期ページは、測ったときには無かった出典
  const used = new Set(rcs.map((r) => r.sourceUrl));
  const later = new Set(publishedRollCalls(pref).map((r) => r.sourceUrl).filter((u) => !used.has(u)));
  const inRange = new Set(rcs.map((r) => r.sessionId));
  const sessions = meta.sessions.filter((s) => inRange.has(s.sessionId)).map((s) => ({
    ...s,
    rollcalls: rcs.filter((r) => r.sessionId === s.sessionId).length,
    ...(s.pdfUrls ? { pdfUrls: s.pdfUrls.filter((u) => !later.has(u)) } : {}),
  }));
  const kept = new Set(sessions.map((s) => s.sourceUrl));
  const laterPages = new Set(meta.sessions.map((s) => s.sourceUrl).filter((u) => !kept.has(u)));
  // `sources` は会期ページの後にその会期の PDF が並ぶ。議員別でない PDF はこの並びでしか会期と結び付かない
  let inLater = false;
  const sources = meta.sources.filter((s) => {
    if (laterPages.has(s.url)) inLater = true; else if (kept.has(s.url)) inLater = false;
    return !inLater && !later.has(s.url);
  });
  const { lossyNameMatches: _l, countMismatches: _c, ...rest } = meta;
  return {
    ...rest,
    counts: {
      members: meta.counts.members, rollcalls: rcs.length, cells: cells.length,
      unknownCells: cells.filter((v) => v.value.raw === "不明").length, unmatchedNames: measuredUnmatched(pref).length,
    },
    sessions,
    sources,
    countChecked: checked,
    ...(mismatches.length ? { countMismatches: mismatches } : {}),
    ...(lossy.length ? { lossyNameMatches: lossy } : {}),
    sessionRosterCoverage: measuredCoverage(pref),
  };
};

/**
 * 名簿は選挙・辞職で正当に動く。1 割を超えて減ったら、名簿の読み落としか一般選挙なので見直す。
 * 増えるほうは 5 人まで通す。選挙で欠員が埋まる（群馬は定数 50 に、測ったとき 45 人）。
 */
export const rosterSizeIsPlausible = (now: number, measured: number): boolean => measured - now <= measured * 0.1 && now - measured <= Math.max(measured * 0.1, 5);

/** 会派欄が崩れていないこと。会派の異動・改称は正当なので、測ったときの会派に属す人が過半いればよい */
export const groupsArePlausible = (members: readonly { group: string }[], measured: readonly string[]): boolean =>
  members.filter((m) => measured.includes(m.group)).length * 2 > members.length;

/** 測った範囲で票があったのに、いまの採決数が 0 の議員（新しく就いた人は含めない） */
export const silencedMembers = (pref: LocalPref): string[] => {
  const seen = new Set(measuredPeople(pref).map((p) => flatName(p.name)));
  return publishedMembers(pref).filter((m) => m.counts.rollcalls === 0 && seen.has(flatName(m.name))).map((m) => m.name);
};
