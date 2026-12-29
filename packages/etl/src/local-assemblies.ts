import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type {
  Assembly, AssemblyId, AssemblySession, LocalAssemblyMeta, LocalMember, LocalMemberDetail, LocalRollCall, LocalRollCallSummary, LocalUnmatchedName, LocalVoteEntry, MemberAssemblyCount, MemberSummary,
} from "@seiji-kiroku/shared";
import { jsonKeyOrderViolations, stableJson } from "./json.ts";
import { conflictingRosterNames, isLossyName, nonNameCharacters, unmatchedReason } from "./sources/local/name-match.ts";
import { normalizeTitle } from "./sources/local/title-normalize.ts";
import { MIYAGI_ASSEMBLY } from "./sources/local/miyagi/site.ts";
import { runMiyagi } from "./sources/local/miyagi/index.ts";
import { TOKUSHIMA_ASSEMBLY } from "./sources/local/tokushima/site.ts";
import { runTokushima } from "./sources/local/tokushima/index.ts";
import { TOTTORI_ASSEMBLY } from "./sources/local/tottori/site.ts";
import { runTottori } from "./sources/local/tottori/index.ts";
import { MIE_ASSEMBLY } from "./sources/local/mie/site.ts";
import { runMie } from "./sources/local/mie/index.ts";
import { NARA_ASSEMBLY } from "./sources/local/nara/site.ts";
import { runNara } from "./sources/local/nara/index.ts";
import { SHIMANE_ASSEMBLY } from "./sources/local/shimane/site.ts";
import { runShimane } from "./sources/local/shimane/index.ts";
import { KOCHI_ASSEMBLY } from "./sources/local/kochi/site.ts";
import { runKochi } from "./sources/local/kochi/index.ts";
import { DITTO } from "./sources/local/kochi/rollcalls.ts";
import { SHIGA_ASSEMBLY } from "./sources/local/shiga/site.ts";
import { runShiga } from "./sources/local/shiga/index.ts";
import { AOMORI_ASSEMBLY } from "./sources/local/aomori/site.ts";
import { runAomori } from "./sources/local/aomori/index.ts";
import { AKITA_ASSEMBLY } from "./sources/local/akita/site.ts";
import { runAkita } from "./sources/local/akita/index.ts";
import { SAGA_ASSEMBLY } from "./sources/local/saga/site.ts";
import { runSaga } from "./sources/local/saga/index.ts";

export { MIYAGI_ASSEMBLY, TOKUSHIMA_ASSEMBLY, TOTTORI_ASSEMBLY, MIE_ASSEMBLY, NARA_ASSEMBLY, SHIMANE_ASSEMBLY, KOCHI_ASSEMBLY, SHIGA_ASSEMBLY, AOMORI_ASSEMBLY, AKITA_ASSEMBLY, SAGA_ASSEMBLY };

/** 議会ごとの取得部が返す形（buildLocalAssembly の入力になる部分）。 */
export interface LocalSourceRun {
  roster: { members: LocalMember[]; asOf: string };
  rollCalls: LocalRollCall[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  /** 取得部が付けた名寄せの候補（鳥取 #184。姓だけの表記で同姓が 2 人以上のとき）。無い議会は省略 */
  unmatched?: LocalUnmatchedName[];
  /** 読めなかった一次資料（滋賀の画像 PDF 3 本。#741）。無い議会は省略 */
  unreadableSources?: LocalAssemblyMeta["unreadableSources"];
}
export interface LocalSource {
  assembly: Assembly;
  run(opts: { sessions: number; fetchedAt: string; log?: (line: string) => void }): Promise<LocalSourceRun>;
}
/** `pnpm etl:local <name>` の name → 議会。議会を足すときはここに 1 行足す（local-cli.ts は触らない）。 */
export const LOCAL_SOURCES: Record<string, LocalSource> = {
  miyagi: { assembly: MIYAGI_ASSEMBLY, run: runMiyagi },
  tokushima: { assembly: TOKUSHIMA_ASSEMBLY, run: runTokushima },
  tottori: { assembly: TOTTORI_ASSEMBLY, run: runTottori },
  mie: { assembly: MIE_ASSEMBLY, run: runMie },
  nara: { assembly: NARA_ASSEMBLY, run: runNara },
  shimane: { assembly: SHIMANE_ASSEMBLY, run: runShimane },
  kochi: { assembly: KOCHI_ASSEMBLY, run: runKochi },
  shiga: { assembly: SHIGA_ASSEMBLY, run: runShiga },
  aomori: { assembly: AOMORI_ASSEMBLY, run: runAomori },
  akita: { assembly: AKITA_ASSEMBLY, run: runAkita },
  saga: { assembly: SAGA_ASSEMBLY, run: runSaga },
};

/** `defaultSessionsFor` が議会ごとの値を持たない議会に返す `--sessions` の既定（#901）。 */
export const DEFAULT_LOCAL_SESSIONS = 2;

/**
 * **議会ごとの `--sessions` の既定**（#901）。**一律に広げてはいけない。**
 *
 * 地方の名簿は「今の名簿」1 枚しか公表されず、`LocalMemberTerm` は任期を持たない。
 * 一般選挙をまたいだ採決にその名簿を当てると、引退した議員の票が今の別人に付きうる（#569 の重いほう）。
 * `rosterWindowOf` / `LOCAL_TERM_DAYS`（#928）はこれを捕まえない。日数は選挙がいつあったかを知らない（#961）。
 *
 * だから既定は「今の任期に収まる会期の数」と「読める会期の数」の小さいほうである。
 * 任期の境は選挙の日付を外から持ち込まず、会期ごとに PDF に出る氏名の集合の不連続（IN / OUT が 5 人以上）で測った。
 * 各値の実測は議会ごとのテスト（`test/<議会>-*.test.ts`。どの議会にも `<議会>-published-data.test.ts` がある）が固定している。
 *
 * 値を変えるには、その議会で次の 4 つを測る: (1) どこまで読めるか (2) 採決とセルがいくつ増えるか
 * (3) `unmatched` と `unknownCells` がいくつ増えるか (4) 増えた会期に x と y の錨が当たるか。測っていない議会の数を動かさない。
 */
const LOCAL_SESSIONS_DEFAULT: Readonly<Record<string, number>> = {
  // 5 会期目（令和5年第1回）は 2023年4月の一般選挙の前（9 人入れ替わり）。#982 で読めるようになった 12 本もすべて選挙の向こう
  mie: 4,
  // 7 会期目（令和7年6月）は凡例に無い `退` があり、8 会期目以降は凡例が読めない（#875）。選挙の境（2023-05、IN 13 / OUT 11）より先に読めるほうが尽きる
  tokushima: 6,
  // 16 会期目（令和5年5月臨時会）が任期で最初の会期。その前の令和5年2月は 2023-04 の選挙の前（IN 10 / OUT 9）。16 会期すべて読める
  kochi: 16,
  // 単位は定例会ではなく本会議日（賛否 PDF が 1 本会議日に 1 本。`akita/index.ts`）。30 本目（2023-03-10）は選挙の前（IN 7 / OUT 9）
  akita: 29,
  // 15 会期目（令和5年2月）は選挙の前（IN 11 / OUT 15）。#928 が鳴るのは 19 会期目で、境より 4 会期後ろ
  aomori: 14,
  // 14 会期目（令和5年6月）が任期で最初の会期。その前の令和5年2月は 2023-04 の選挙の前（IN 19 / OUT 17）。14 会期すべて読める（#1273）
  nara: 14,
  // 読めるのは先頭 13 会期。12・13 本目（第389・388回）は 2023-10 の選挙の前（IN 18 / OUT 19）
  miyagi: 11,
  // 読める会期の数。議員別 PDF を持つのは 2023-04 の選挙より後の 16 会期だけで、うち 4 会期は読めずに `unreadableSources` へ残る（#1273）
  shimane: 12,
  // 14 本目（令和5年2月定）は 2023-04 の選挙の前（IN 4 / OUT 5）。#928 は 753 日で鳴らない
  saga: 13,
  // 17 会期目（令和5年5月臨時会）が任期で最初の会期。その前の令和5年2月は 2023-04 の選挙の前。17 会期すべて読める（#1273）
  tottori: 17,
  // 20 会期目（2023-02）は選挙の前（IN 12 / OUT 11）。#928 は 1,315 日で鳴らない
  shiga: 19,
};

/** **その議会の `--sessions` の既定**。持っていない議会（と知らない名前）には `DEFAULT_LOCAL_SESSIONS`。 */
export function defaultSessionsFor(target: string): number {
  return LOCAL_SESSIONS_DEFAULT[target] ?? DEFAULT_LOCAL_SESSIONS;
}

/**
 * 地方議会の出力（Issue #157、docs/DATA_CONTRACT.md「地方議会の Web 表示が読む形」#158）。Web は何も変えずに読める形で書く。
 *   data/assemblies/index.json                        国会の 2 行 ＋ 地方議会の行（この ETL は自分の行だけ入れ替える）
 *   data/members/index.json                           国会の行の後に地方議員の行（LocalMember。自分の議会の行だけ入れ替える）
 *   data/members/{memberId}.json                      LocalMemberDetail（timeline は localVote の行、新しい順）
 *   data/assemblies/{assemblyId}/sessions.json        AssemblySession[]（新しい順）
 *   data/assemblies/{assemblyId}/meta.json            LocalAssemblyMeta
 *   data/assemblies/{assemblyId}/rollcalls/index.json LocalRollCallSummary[]（新しい順）、rollcalls/{sessionId}/{id}.json LocalRollCall（表決の原本）
 *   data/assemblies/{assemblyId}/unmatched.json       LocalUnmatchedName[]
 * 国会の日次 ETL（dataset.ts）とは assemblies/index.json と members/index.json を共有する（互いに相手の行を残す）。
 */
export interface LocalAssemblyInput {
  assembly: Assembly;
  members: LocalMember[];
  rollCalls: LocalRollCall[];
  fetchedAt: string;
  rosterAsOf: string;
  sources: LocalAssemblyMeta["sources"];
  sessions: LocalAssemblyMeta["sessions"];
  /** 取得部が付けた名寄せの候補（同姓が 2 人以上のとき。#184）。unmatched.json は rollCalls の memberId 空の票から作り直すので、候補だけここから写す */
  unmatched?: LocalUnmatchedName[];
  /** 読めなかった一次資料（滋賀の画像 PDF 3 本。#741）。無い議会は省略 */
  unreadableSources?: LocalAssemblyMeta["unreadableSources"];
}

export interface LocalAssemblyDataset {
  assembly: Assembly;
  index: LocalMember[];
  details: LocalMemberDetail[];
  sessions: AssemblySession[];
  rollCallIndex: LocalRollCallSummary[];
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  meta: LocalAssemblyMeta;
}

const byDateDesc = <T extends { date: string; id?: string; rollCallId?: string }>(a: T, b: T) =>
  (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) || cmp(a.id ?? a.rollCallId ?? "", b.id ?? b.rollCallId ?? "");
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** 未突合の氏名を束ねる鍵（同じ氏名でも会派が違えば別の行）。 */
const unmatchedKey = (u: { nameText: string; group: string }) => `${u.nameText}\t${u.group}`;

/** ディレクトリ以下の *.json を全部集める（無ければ []）。 */
async function walkJson(dir: string): Promise<string[]> {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out: string[] = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkJson(p)));
    else if (e.name.endsWith(".json")) out.push(p);
  }
  return out.sort(cmp);
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 国会の行か（`diet-` の assemblyId、または assemblyId の無い古い行）。地方議員は `diet-` 以外の assemblyId を持つ。 */
export const isDietMemberRow = (m: { assemblyId?: string }): boolean => m.assemblyId === undefined || m.assemblyId.startsWith("diet-");

/**
 * かな長 / 氏名長（空白を除く）がこれを超えたら、氏名が壊れている疑い（#632）。
 *
 * **見ているのは名簿の行（`members/index.json` の氏名とかな）だけである。**
 * 呼び出しは `local-assemblies.ts` と `dataset.ts` の 2 か所で、どちらも引数は `m.name, m.kana`。
 * 氏名もかなも同じ HTML の同じ行から来るので、「独立した 2 つの値による検算」ではない（#763 / #771）。
 * PDF 側の欠落（#617 / #529）は守らない。それを守るのは `meta.lossyNameMatches`（#778）と `unmatched.json` の `sourceConflict`（#711）である。
 *
 * 鳴るのは氏名が 2 文字前後で 1 文字が消えたときだけである（2026-09-13 実測: 1 文字欠落 4,554 通り中 19 通り = 0.42%）。
 * 閾値を下げても PDF 側の欠落は捕まらず、偽陽性だけが増える（1.7 にすると壊れていない 1,225 名のうち 739 名が鳴る）。
 *
 * 3.5 の根拠（2026-09-08 実測、1,057 名）: 実データの比の最大は 3.0（「東 徹」「東 豊」）。
 * 4.0 では 2 文字氏名 5 名の 1 文字欠落のうち 3 件しか拾えず、3.5 なら 5 件とも拾う。
 */
export const KANA_NAME_RATIO_THRESHOLD = 3.5;

/** 空白を除いた文字数（コードポイント単位。サロゲートペアも1文字と数える）。 */
const strippedLength = (s: string): number => [...s.replace(/[\s　]/g, "")].length;

/**
 * name / kana の組が #632 の検算に違反するか（かなが空なら常に false。比較できないため）。
 * name が空文字列になる壊れ方（全消失）は kanaLen > 0 なので Infinity 相当になり、必ず超過する。
 */
export function kanaNameRatioExceeds(name: string, kana: string, threshold = KANA_NAME_RATIO_THRESHOLD): boolean {
  if (kana === "") return false;
  const nameLen = strippedLength(name);
  const kanaLen = strippedLength(kana);
  if (nameLen === 0) return kanaLen > 0;
  return kanaLen / nameLen > threshold;
}

/** timeline の 1 行。公表の原文（会期・方法・結果）をそのまま添える。可否は判定しない。 */
function toVoteEntry(rc: LocalRollCall, vote: LocalRollCall["votes"][number]): LocalVoteEntry {
  return { kind: "localVote", date: rc.date, rollCallId: rc.id, title: rc.title, vote: vote.value, sessionLabel: rc.sessionLabel, method: rc.method?.raw, result: rc.result, sourceUrl: rc.sourceUrl };
}

/**
 * `unmatched.json` の 1 行を、運用者が次に何をすればよいかが分かる 1 行にする（#680／#711）。
 * 理由なし → 名簿を直す。`brokenGlyph` → PDF の文字層を疑う（元の字は推定しない）。
 * `sourceConflict` → どちらの表記が正しいかを議会に確かめる（1 文字違いは同一人物の根拠にならないので、どちらにも寄せない）。
 * `local-cli.ts` は import できないスクリプトなので、テストが読めるようここに置く。
 */
export function describeUnmatched(u: LocalUnmatchedName, roster: readonly { id: string; name: string }[]): string {
  const parts = [`${u.nameText}（${u.group}）: ${u.rollCallIds.length} roll calls`];
  if (u.candidates?.length) parts.push(`candidates (not chosen): ${u.candidates.map((c) => c.name).join(" / ")}`);
  if (u.reason === "brokenGlyph") {
    const chars = nonNameCharacters(u.nameText).map((c) => `${JSON.stringify(c)} U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`).join(" ");
    parts.push(`the PDF's own text layer is broken here: ${chars} cannot be part of a name (not guessed back. #680)`);
  }
  if (u.reason === "sourceConflict") {
    const near = conflictingRosterNames(u.nameText, roster).map((c) => `${c.name} (${c.id})`).join(" / ");
    parts.push(`primary sources disagree on this name: the roster has ${near}, one character apart. ask the assembly which spelling is right; do NOT pick one (#711/#569)`);
  }
  return parts.join("; ");
}

/**
 * **字が落ちたまま名簿に寄った氏名**を、採決の票から数える（#778。#749 の機序 ②）。
 * 11 県すべてが通る 1 か所に置く。県ごとに書くと足し忘れが黙って落ちる（奈良の 2 件が公表されていなかった）。
 * `rollCalls` はその氏名が出た採決の数（同じ採決に同じ氏名は 2 度出ない）。
 */
export function lossyNameMatchesOf(
  rollCalls: readonly LocalRollCall[],
  members: readonly { id: string; name: string }[],
): NonNullable<LocalAssemblyMeta["lossyNameMatches"]> {
  const nameOf = new Map(members.map((m) => [m.id, m.name]));
  const out = new Map<string, NonNullable<LocalAssemblyMeta["lossyNameMatches"]>[number]>();
  for (const rc of rollCalls) {
    const seen = new Set<string>();
    for (const v of rc.votes) {
      if (v.memberId === "") continue;
      const rosterName = nameOf.get(v.memberId);
      // **名簿に無い memberId はここでは黙る**——それは別の壊れ方で、`buildLocalAssembly` が例外にする
      if (rosterName === undefined || !isLossyName(v.nameText, rosterName)) continue;
      const k = `${v.nameText}\t${v.memberId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const cur = out.get(k) ?? { nameText: v.nameText, memberId: v.memberId, rosterName, rollCalls: 0 };
      cur.rollCalls++;
      out.set(k, cur);
    }
  }
  return [...out.values()];
}

/**
 * **記号の数と公表値（`counts`）を突き合わせる**（#826）。11 県すべてが通る 1 か所に置く。
 *
 * 例外にしない。数え方が県ごとに違い（山梨は議長の `〇` を賛成者数に入れない。#782／#811）、
 * 食い違いは壊れていることの証明にならないので、件数として残す。
 * 生の字ではなく `mapped` で数える（賛成は `○` と `〇`、反対は `×` と `●` に分かれている）。
 * `counts` の欄が無い行と、凡例の引けないセルがある行は母数から外し、外した数も返す（#757）。
 * 議長の行は外さない。`議` は `投票なし` なので自然に合い、壊れやすい行を検算の外に出さない（#811）。
 */
export function countMismatchesOf(rollCalls: readonly LocalRollCall[]): {
  mismatches: NonNullable<LocalAssemblyMeta["countMismatches"]>;
  checked: LocalAssemblyMeta["countChecked"];
} {
  const mismatches: NonNullable<LocalAssemblyMeta["countMismatches"]> = [];
  const checked = { rows: 0, checked: 0, noCounts: 0, unreadableCells: 0 };
  for (const rc of rollCalls) {
    checked.rows++;
    if (!rc.counts) { checked.noCounts++; continue; }
    if (rc.votes.some((v) => v.value.mapped === undefined)) { checked.unreadableCells++; continue; }
    checked.checked++;
    const yes = rc.votes.filter((v) => v.value.mapped === "賛成").length;
    const no = rc.votes.filter((v) => v.value.mapped === "反対").length;
    if (yes === rc.counts.yes && no === rc.counts.no) continue;
    mismatches.push({ rollCallId: rc.id, counted: { yes, no }, published: { yes: rc.counts.yes, no: rc.counts.no } });
  }
  return { mismatches: mismatches.sort((a, b) => cmp(a.rollCallId, b.rollCallId)), checked };
}

/**
 * **`seatsChanged` がこの数以上なら、`data/` の中で名指しする**（Issue #951）。
 *
 * **これは「ここから先は選挙だ」という線ではない**——**選挙かまとまった辞職かは、
 * 我々の一次資料（表決 PDF と名簿）からは区別できない**（`sessionRosterCoverage` の docblock）。
 *
 * **引いているのは「今まで実際に起きた幅の外」という線だけである。**
 * **実測 2026-09-24（本番 `data/` の 11 議会 / 119 会期 / 4,599 採決 / 198,221 票）:**
 *
 * | `seatsChanged` | 会期 |
 * |---:|---:|
 * | 0 | 48 |
 * | 1 | 17 |
 * | 2 | 29 |
 * | 3 | 9 |
 * | 4 | 8 |
 * | **5** | **8**（滋賀 2023-05 〜 2024-09。母数 42 人） |
 * | **6 以上** | **0** |
 *
 * **10 以上は 0 件**（**「数えていない」ではなく「11 議会 119 会期すべてを数えた上での 0」**。#757）。
 *
 * **`seatsChanged` の最大は 5 なので、10 は「任期の途中の辞職・補選では 1 度も出ていない幅の 2 倍」である。**
 * **⚠ この最大は #901 の進み方で動く**——**2026-09-21 の時点では 79 会期 / 最大 4 だったが、
 * #973 が滋賀を `--sessions 19` にして 119 会期 / 最大 5 になった。**
 * **「最大 4」と書いてある古い記述（Issue #986 の本文を含む）は、この日付より前のものである。**
 *
 * **境をまたいだ形を 3 県で測った**（**1 県だけで線を引いていない**。#961）:
 *
 * | 県 | 境 | 入れ替わり | **`seatsChanged`** | **#928**（1,461 日） | 名簿に黙って寄る票 |
 * |---|---|---|---:|---|---:|
 * | **奈良**（#950） | 2022-10-12 | 41 名中 17 名 | **17** | **鳴らない**（1,290 日） | **56.1%** |
 * | **宮城**（#953） | 2023-07-12 | 58 名中 18 名 | **16** | **鳴らない**（1,163 日） | **69.0%** |
 * | **青森**（#959） | 2023-03-08 | 44 名中 11 名が名簿に無い | **11** | **鳴らない**（1,174 日） | **75.0%** |
 *
 * **この線は 3 つとも捕まえ、今の 11 県では 1 件も鳴らない。**
 * **3 県とも本番は境のこちら側で止まっている**（#950 / #953 / #959 の担当者が手で止めた）ので、
 * **「鳴らなかった」ではなく「境をまたいでいないので鳴りようがない」である。**
 *
 * **⚠ この 3 県は「いちばん小さい境」ではなかった**（#986 が 11 県すべてを測り直した）——
 * **秋田の境は 9、佐賀の境は 4 で、どちらもこの線の下にある**（下の表。**線の下は 秋田 9・佐賀 4**）。
 * **「線を 12 以上にすると青森（11）を取りこぼす」は正しいが、
 * 線が 10 のままでも既に 2 県を取りこぼしている。**
 * **上側の余裕（今の 11 県の最大 5 との差 5）より、下側は余裕ではなく取りこぼしである。**
 *
 * **青森は #928 との関係でも重要である**（#959 の要点）: **境は 14 ↔ 15 会期だが、
 * `LOCAL_TERM_DAYS` が初めて超えるのは 19 会期目で、境より 4 会期も後ろである。**
 * **`--sessions 15`（境の向こう）ですら #928 は鳴らない。** **その隙間がこの欄の要る理由そのものである。**
 *
 * **鳴っても止めない**（#951 の PO の判断。止めると #901 が進まなくなる）。
 * **`meta.json` に `flagged: true` が残り、後から数えられる**——**それがこの PBI の成果物である。**
 *
 * ## ⚠ **今の「印 0 件」を「安全」と読まないこと**（#986 で測り直した）
 *
 * **11 県とも印が付いていないが、それは「境が無い」ではなく
 * 「担当者が境の手前で `--sessions` を止めている」という意味である。**
 * **この線が境を検出して止めた実績は 1 件も無い**（**止める道具ではないので当然である**）。
 *
 * ### **この線は、境の入れ替わりの総量の半分しか見ない**
 *
 * **`min(a, b) <= floor((a + b) / 2)` は恒等的に成り立ち、a = b のときですら等号である。**
 * **だから `seatsChanged` は `rosterAbsent + unmatchedNames` の半分を超えられない。**
 * **本番 11 議会 / 119 会期で、`seatsChanged` が総量と一致した会期は 0 件**
 * （**総量が 0 でない 77 会期の `seatsChanged / 総量` の最大は 0.50**。実測 2026-09-24）。
 *
 * **「名簿の定数が減っている県だけが縮む」ではない**（#986 が佐賀の担当者の見立てを追試した結果）。
 * **非対称（名簿 R ≠ 境の PDF の氏名の数 P）が決めるのは、`min` がどちらの側を採るかだけである。**
 *
 * ### **11 県の境を同じ式に通した結果**（#986。**母数 11 / 測れた境 8 / 測れない 3**）
 *
 * | 県 | `rosterAbsent` | `unmatchedNames` | 総量 | **`seatsChanged`** | この線 |
 * |---|---:|---:|---:|---:|---|
 * | 宮城 (04) | 19 | 23 | 42 | **19** | 鳴る |
 * | 滋賀 (25) | 17 | 18 | 35 | **17** | 鳴る |
 * | 奈良 (29) | 17 | 17 | 34 | **17** | 鳴る |
 * | 青森 (02) | 18 | 16 | 34 | **16** | 鳴る |
 * | 徳島 (36) | 13 | 13 | 26 | **13** | 鳴る |
 * | 高知 (39) | 13 | 12 | 25 | **12** | 鳴る |
 * | **秋田 (05)** | **9** | **11** | **20** | **9** | **鳴らない**（線の下 1） |
 * | **佐賀 (41)** | **5** | **4** | **9** | **4** | **鳴らない**（線の下 6） |
 *
 * **測れない 3 県**: **三重**（境は隣だが IN / OUT の内訳が記録されていない。総量「9 人」のみ）・
 * **鳥取**（12 会期目が読めず境まで届かない）・**島根**（境が一次資料に無い）。
 * **ただし三重は、総量 9 では上限が 4 なので、内訳を測らなくてもこの線には届かない**
 * （**線 10 に掛かるには総量 20 以上が要る**）。
 *
 * ### **それでも線を動かしていない**
 *
 * **秋田の境 9 と、今の 11 県の最大 5（滋賀）のあいだに 3 しか空きが無い。**
 * **佐賀（4）まで捕まえるには線を 4 にする必要があり、それは本番の最大と同じ値である**
 * ——**鳴りっぱなしになれば、鳴っていること自体を見なくなる**（#787 / #790）。
 * **`rosterAbsent` と `unmatchedNames` は `min` で潰す前の値が `meta.json` に既に在るので、
 * 取りこぼした境も、後から 2 つの数を直に見れば数えられる。**
 *
 * **実測は `test/local-seats-changed-boundaries.test.ts`。**
 */
export const SEATS_CHANGED_FLAG = 10;

/**
 * **会期ごとに「その名簿がその会期をどれだけ写しているか」を数える**（#951）。11 県すべてが通る 1 か所に置く。
 *
 * 一般選挙の境をまたいで今の名簿に寄った票は、`unmatched` にも `lossyNameMatches` にも #928 にも痕跡を残さない（#950: 奈良で 56.1%）。
 * 議会全体で数えると新しい会期に混ざって消えるので、一次資料が決めた単位である会期ごとに数える。
 *
 * `seatsChanged` は `min(rosterAbsent, unmatchedNames)` で、両方向が同時にある分だけを席の入れ替わりと言う。
 * `rosterAbsent` だけなら読めた会期が少ないだけ、`unmatchedNames` だけなら字が壊れただけかもしれない。
 * 誰が誰に替わったかは書かない（推定になる。#569）。
 * `rosterAbsent` は欠席ではない（欠席者にも `欠` の列がある）。母数（`rollcalls` / `votes`）を必ず持つ（#757）。
 */
export function sessionRosterCoverageOf(
  rollCalls: readonly LocalRollCall[],
  members: readonly { id: string }[],
): LocalAssemblyMeta["sessionRosterCoverage"] {
  const rosterSize = new Set(members.map((m) => m.id)).size;
  const bySession = new Map<string, { date: string; rollcalls: number; votes: number; seen: Set<string>; unmatched: Set<string>; unmatchedVotes: number }>();
  for (const rc of rollCalls) {
    const s = bySession.get(rc.sessionId) ?? { date: "", rollcalls: 0, votes: 0, seen: new Set<string>(), unmatched: new Set<string>(), unmatchedVotes: 0 };
    // 会期の日付は「その会期の最終議決日」（`buildLocalAssembly` の sessions.json と同じ決め方）
    if (rc.date > s.date) s.date = rc.date;
    s.rollcalls++;
    for (const v of rc.votes) {
      s.votes++;
      if (v.memberId === "") { s.unmatched.add(v.nameText); s.unmatchedVotes++; }
      else s.seen.add(v.memberId);
    }
    bySession.set(rc.sessionId, s);
  }
  return [...bySession]
    .map(([sessionId, s]) => ({
      sessionId,
      date: s.date,
      rollcalls: s.rollcalls,
      votes: s.votes,
      rosterSeen: s.seen.size,
      // **名簿に無い memberId はここでは数えない**——それは別の壊れ方で、`buildLocalAssembly` が例外にする
      rosterAbsent: Math.max(0, rosterSize - s.seen.size),
      unmatchedNames: s.unmatched.size,
      unmatchedVotes: s.unmatchedVotes,
      seatsChanged: Math.min(Math.max(0, rosterSize - s.seen.size), s.unmatched.size),
    }))
    .sort((a, b) => cmp(b.date, a.date) || cmp(b.sessionId, a.sessionId));
}

/** 2 つの ISO 日付の差（日数）。`to - from`。 */
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * **地方議会議員の任期 4 年（地方自治法 93 条 1 項）を日数にしたもの。うるう年を 1 回含めて 1,461 日**（#928）。
 *
 * `rosterAsOf` から 1,461 日より離れた採決は、間に必ず一般選挙を挟む。その名簿がその採決の議会を写している可能性は無い。
 * 一方向の上限であって、内側なら安全という意味ではない（任期中も辞職・補選で名簿は動く）。
 *
 * **⚠ この窓は一般選挙の境を止められない**（#961）。選挙は任期満了の前に行われるので、境は 1,461 日より手前に来る。
 * 青森では境が 14 ↔ 15 会期なのに、この窓が初めて鳴るのは 19 会期目だった。境を捕まえるのは `sessionRosterCoverageOf`（#951）である。
 */
export const LOCAL_TERM_DAYS = 1_461;

/**
 * **名簿の掲載日（`rosterAsOf`）と、その名簿を当てた採決の日付の離れ方**（#928）。事実だけを返し、判断は呼ぶ側に置く。
 *
 * 地方の名簿は掲載日時点の 1 枚で、`LocalMemberTerm` は任期を持たない。
 * だから「この議員はこの採決の日に在職していたか」は答えられない（#569）。
 * - `daysAfter` — 最新の採決が `rosterAsOf` より何日後か（負なら名簿のほうが新しい）
 * - `daysBefore` — 最古の採決が `rosterAsOf` より何日前か（負なら採決のほうが新しい）
 * - `votesAfter` / `votesBefore` — 窓の外に出ている採決の本数（母数は `rollcalls`。#757）
 *
 * 後ろに出ていること自体は違反にしない。2026-09-20 時点で 7 議会が `daysAfter > 0` だが、名簿に無い memberId は 0 件である。
 * 名簿は「今の名簿」1 枚しか公表されないので、赤くしても直す先が無い（直せない赤は誰も見なくなる。#785）。
 * 引退した議員の氏名が今の別人に当たる壊れ方は、当たった memberId が実在するので既存の守りを素通りする。
 * それは直接見張れないので、ここは窓がどれだけ開いているかだけを返す。
 */
export function rosterWindowOf(rosterAsOf: string, rollCalls: readonly { date: string }[]): {
  rosterAsOf: string;
  rollcalls: number;
  first?: string;
  last?: string;
  daysAfter: number;
  daysBefore: number;
  votesAfter: number;
  votesBefore: number;
} {
  const dates = rollCalls.map((rc) => rc.date).filter((d) => ISO_DATE.test(d)).sort(cmp);
  // **母数は採決の本数であって、日付が読めた本数ではない**（#757。読めない日付があれば下の件数と合わなくなる）
  const base = { rosterAsOf, rollcalls: rollCalls.length };
  if (dates.length === 0) return { ...base, daysAfter: 0, daysBefore: 0, votesAfter: 0, votesBefore: 0 };
  const first = dates[0];
  const last = dates[dates.length - 1];
  return {
    ...base, first, last,
    daysAfter: daysBetween(rosterAsOf, last),
    daysBefore: daysBetween(first, rosterAsOf),
    votesAfter: dates.filter((d) => d > rosterAsOf).length,
    votesBefore: dates.filter((d) => d < rosterAsOf).length,
  };
}

/**
 * **`rollcalls/index.json` の行を、採決の原本から `votes` を落として作る**（#851）。
 * 作る側（`buildLocalAssembly`）と検算する側（`validateLocalAssemblies`）が共有する。手で写すと #840 のように index だけ古いまま残る。
 * 並びは日付の降順 → id 順。
 */
export function rollCallIndexOf(rollCalls: readonly LocalRollCall[]): LocalRollCallSummary[] {
  return [...rollCalls].sort(byDateDesc).map(({ votes: _v, ...s }) => s);
}

export function buildLocalAssembly(input: LocalAssemblyInput): LocalAssemblyDataset {
  const ids = new Set<string>();
  for (const rc of input.rollCalls) {
    if (ids.has(rc.id)) throw new Error(`duplicate rollCall id ${rc.id}`);
    ids.add(rc.id);
    if (rc.assemblyId !== input.assembly.id) throw new Error(`${rc.id}: assemblyId ${rc.assemblyId} !== ${input.assembly.id}`);
  }
  // 件名の字だけ正規化する（#648）。ここは 7 議会すべての採決が通る 1 か所で、
  // rollcalls/{id}.json・rollcalls/index.json・members/{id}.json の timeline はすべてこの rollCalls から作る。
  // votes（氏名・vote.raw）はスプレッドでそのまま持ち越す＝原文のまま。
  const rollCalls = input.rollCalls.map((rc) => ({ ...rc, title: normalizeTitle(rc.title) })).sort(byDateDesc);
  const timelines = new Map<string, LocalVoteEntry[]>();
  const unmatched = new Map<string, LocalUnmatchedName>();
  let cells = 0;
  let unknownCells = 0;
  for (const rc of rollCalls) {
    for (const v of rc.votes) {
      cells++;
      if (v.value.raw === "不明") unknownCells++;
      if (v.memberId === "") {
        const key = unmatchedKey(v);
        const u = unmatched.get(key) ?? { nameText: v.nameText, group: v.group, rollCallIds: [] };
        u.rollCallIds.push(rc.id);
        unmatched.set(key, u);
        continue;
      }
      const list = timelines.get(v.memberId) ?? [];
      list.push(toVoteEntry(rc, v));
      timelines.set(v.memberId, list);
    }
  }
  const memberIds = new Set(input.members.map((m) => m.id));
  for (const id of timelines.keys()) if (!memberIds.has(id)) throw new Error(`vote memberId ${id} is not in the roster`);
  const details: LocalMemberDetail[] = input.members.map((m) => {
    const timeline = (timelines.get(m.id) ?? []).sort(byDateDesc);
    return { ...m, counts: { rollcalls: timeline.length }, terms: [{ group: m.group, district: m.district, asOf: m.asOf }], timeline };
  });
  const index: LocalMember[] = details.map(({ timeline: _t, terms: _terms, ...m }) => m);
  const candidates = new Map((input.unmatched ?? []).filter((u) => u.candidates?.length).map((u) => [unmatchedKey(u), u.candidates!]));
  const unmatchedList = [...unmatched.values()]
    .map((u) => {
      const c = candidates.get(unmatchedKey(u));
      // 「なぜ寄せられなかったか」は全県が通るここで付ける（県ごとに書くと足し忘れが黙って落ちる。#680）
      // 名簿を渡すのは #711（一次資料どうしの食い違い）を見るため。**寄せるためではない**——
      // 1 文字違いは同一人物の根拠にならない（本番名簿に現職どうしの組が 3 組ある）。
      const reason = unmatchedReason(u.nameText, input.members);
      return { ...u, rollCallIds: [...u.rollCallIds].sort(cmp), ...(c ? { candidates: c } : {}), ...(reason ? { reason } : {}) };
    })
    .sort((a, b) => cmp(a.nameText, b.nameText) || cmp(a.group, b.group));
  // 会期一覧（sessions.json）: date はその会期の最終議決日（rollcalls から）。表決の無い会期は書けない（date を推定しない）
  const sessions: AssemblySession[] = input.sessions
    .map((s) => {
      const dates = rollCalls.filter((rc) => rc.sessionId === s.sessionId).map((rc) => rc.date);
      if (dates.length === 0) throw new Error(`session ${s.sessionId} (${s.sessionLabel}) has no roll calls; cannot determine its last vote date`);
      return { id: s.sessionId, label: s.sessionLabel, date: dates.reduce((a, b) => (a > b ? a : b)), rollcalls: s.rollcalls, sourceUrl: s.sourceUrl, fetchedAt: input.fetchedAt };
    })
    .sort((a, b) => cmp(b.date, a.date) || cmp(b.id, a.id));
  // **字が落ちたまま寄った氏名は、11 県すべてが通るここで数える**（#778。県ごとに書かない）。
  // **`input.lossyNameMatches` は受け取らない**——受け取ると「県が渡さなければ出ない」に戻る。
  const lossyNameMatches = lossyNameMatchesOf(rollCalls, input.members);
  // **記号の数と公表値の突き合わせも同じ理由でここに置く**（#826）。
  // **`input.countMismatches` は受け取らない**——受け取ると「県が渡さなければ出ない」に戻る。
  const counted = countMismatchesOf(rollCalls);
  const meta: LocalAssemblyMeta = {
    assemblyId: input.assembly.id,
    fetchedAt: input.fetchedAt,
    sources: input.sources,
    rosterAsOf: input.rosterAsOf,
    sessions: input.sessions,
    counts: { members: index.length, rollcalls: rollCalls.length, cells, unknownCells, unmatchedNames: unmatchedList.length },
    ...(input.unreadableSources?.length ? { unreadableSources: [...input.unreadableSources].sort((a, b) => cmp(a.url, b.url)) } : {}),
    ...(lossyNameMatches.length ? { lossyNameMatches: lossyNameMatches.sort((a, b) => cmp(a.nameText, b.nameText) || cmp(a.memberId, b.memberId)) } : {}),
    // **母数はいつも出す**（食い違いが 0 でも。「0 件」は「見た上での 0」でなければ意味が無い。#757）
    countChecked: counted.checked,
    ...(counted.mismatches.length ? { countMismatches: counted.mismatches } : {}),
    // **一般選挙の境をまたいだ寄せの痕跡**（#951）。**会期が 1 つでも必ず出す**（母数。#757）。
    // **`input.sessionRosterCoverage` は受け取らない**——受け取ると「県が渡さなければ出ない」に戻る。
    sessionRosterCoverage: sessionRosterCoverageOf(rollCalls, input.members),
  };
  return { assembly: input.assembly, index, details, sessions, rollCallIndex: rollCallIndexOf(rollCalls), rollCalls, unmatched: unmatchedList, meta };
}

/** `assemblies/index.json` を読む（無ければ []）。 */
async function readAssemblies(dir: string): Promise<Assembly[]> {
  try { return JSON.parse(await readFile(join(dir, "assemblies", "index.json"), "utf8")) as Assembly[]; } catch { return []; }
}

/** `members/index.json` を読む（無ければ []）。国会の行と地方の行が混ざる。 */
export async function readMemberIndex(dir: string): Promise<(MemberSummary | LocalMember)[]> {
  try { return JSON.parse(await readFile(join(dir, "members", "index.json"), "utf8")) as (MemberSummary | LocalMember)[]; } catch { return []; }
}

/** 国会の 2 行の後に地方議会の行を id 順で並べる（国会の日次 ETL と地方 ETL のどちらが書いても同じ並び）。 */
export function mergeAssemblies(national: Assembly[], local: Assembly[]): Assembly[] {
  const locals = new Map<string, Assembly>();
  for (const a of local) if (a.kind !== "national") locals.set(a.id, a);
  return [...national.filter((a) => a.kind === "national"), ...[...locals.values()].sort((a, b) => cmp(a.id, b.id))];
}

/**
 * `members/index.json` の並び: 国会の行（日次 ETL の順のまま）→ 地方議員の行（assemblyId 順 → id 順）。
 * 地方の行が無ければ国会の行だけ（byte-identical）。
 */
export function mergeMemberIndex(national: readonly (MemberSummary | LocalMember)[], local: readonly (MemberSummary | LocalMember)[]): (MemberSummary | LocalMember)[] {
  const locals = new Map<string, MemberSummary | LocalMember>();
  for (const m of local) if (!isDietMemberRow(m)) locals.set(m.id, m);
  return [...national.filter(isDietMemberRow), ...[...locals.values()].sort((a, b) => cmp(a.assemblyId, b.assemblyId) || cmp(a.id, b.id))];
}

/**
 * `members/by-assembly.json`（#441）: `members/index.json` を議会ごとに数えた行。assemblyId 昇順（決定的な並び）。
 * 0 人の議会の行は作らない（行が無い＝0 人）。
 *
 * **`current` と `total` の 2 つを出す**のは、画面によって数えるものが違うから（どちらも事実）:
 * - `current`（`current !== false` の行数）は「今この議会にいる人数」。`/` と `/assemblies` が出す。
 *   元職を足すと参議院が 307 名になり**定数248を超える**（#351/#355）。
 * - `total`（全行数）は「何を収録しているか」。`/coverage` が出す（`buildCoverage` のコメント）。
 *
 * assemblyId が無い古い行は `diet-{house}` として数える（Web の `memberAssemblyId` と同じ規則）。
 */
export function membersByAssembly(members: readonly { house?: string; assemblyId?: string; current?: boolean }[]): MemberAssemblyCount[] {
  const rows = new Map<string, MemberAssemblyCount>();
  for (const m of members) {
    const assemblyId = (m.assemblyId ?? `diet-${String(m.house)}`) as AssemblyId;
    const row = rows.get(assemblyId) ?? { assemblyId, current: 0, total: 0 };
    row.total++;
    if (m.current !== false) row.current++;
    rows.set(assemblyId, row);
  }
  return [...rows.values()].sort((a, b) => cmp(a.assemblyId, b.assemblyId));
}

/**
 * 書き込み先は data/assemblies/{assemblyId}/ と、members/ のうち自分の議会の議員。assemblies/index.json・members/index.json は自分の行を入れ替える。
 * index.json にまだ国会の 2 行が無ければ（#156 以降の日次 ETL が一度も走っていない）`national` で補う（Web が国会の議員を引けなくならないように）。
 */
export async function writeLocalAssembly(dir: string, ds: LocalAssemblyDataset, opts: { national?: Assembly[] } = {}): Promise<void> {
  if (!/^(pref|city)-[0-9]+$/.test(ds.assembly.id)) throw new Error(`refusing to write assembly id ${ds.assembly.id}`);
  const base = join(dir, "assemblies", ds.assembly.id);
  await rm(base, { recursive: true, force: true });
  const put = async (file: string, value: unknown) => {
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, stableJson(value));
  };
  await put(join(base, "sessions.json"), ds.sessions);
  await put(join(base, "rollcalls", "index.json"), ds.rollCallIndex);
  for (const rc of ds.rollCalls) await put(join(base, "rollcalls", rc.sessionId, `${rc.id}.json`), rc);
  await put(join(base, "unmatched.json"), ds.unmatched);
  await put(join(base, "meta.json"), ds.meta);

  // members/: 自分の議会の古い行（名簿から消えた人の detail ファイル）を消し、国会と他の議会の行は触らない
  const existingMembers = await readMemberIndex(dir);
  const keep = new Set(ds.index.map((m) => m.id));
  for (const m of existingMembers) {
    if (m.assemblyId === ds.assembly.id && !keep.has(m.id)) await rm(join(dir, "members", `${m.id}.json`), { force: true });
  }
  const others = existingMembers.filter((m) => m.assemblyId !== ds.assembly.id);
  const memberIndex = mergeMemberIndex(others, [...others, ...ds.index]);
  await put(join(dir, "members", "index.json"), memberIndex);
  // #441: members/index.json を書いた側が集計も書く。片方だけ更新すると /・/assemblies・/coverage が
  // 古い人数を出す（validateDataset が食い違いで止めるが、そこまで行かせない）
  await put(join(dir, "members", "by-assembly.json"), membersByAssembly(memberIndex));
  for (const d of ds.details) await put(join(dir, "members", `${d.id}.json`), d);

  const existing = await readAssemblies(dir);
  const national = existing.some((a) => a.kind === "national") ? existing : [...(opts.national ?? []), ...existing];
  const merged = mergeAssemblies(national, [...existing.filter((a) => a.id !== ds.assembly.id), ds.assembly]);
  await put(join(dir, "assemblies", "index.json"), merged);
}

/* ---------- 不変条件 ---------- */

const VOTE_VALUES = new Set(["賛成", "反対", "投票なし"]);
const LOCAL_MEMBER_ID = /^p_(0[1-9]|[1-3]\d|4[0-7])_[A-Za-z0-9_-]+$/;

const safeHost = (url: string): string | undefined => { try { return new URL(url).host; } catch { return undefined; } };

/**
 * 地方議会のデータの不変条件（docs/DATA_CONTRACT.md「地方議会」）。assemblies/index.json の prefectural / municipal の行ごとに検査する。
 * data/assemblies/{id}/ が無い議会は、members/index.json にその議会の行が無ければ違反にしない（その議会の ETL がまだ走っていないだけ）。
 */
export async function validateLocalAssemblies(dir: string): Promise<string[]> {
  const v: string[] = [];
  const assemblies = await readAssemblies(dir);
  const allMembers = await readMemberIndex(dir);
  const localIds = new Set(assemblies.filter((a) => a.kind !== "national").map((a) => a.id));
  for (const m of allMembers) {
    if (!isDietMemberRow(m) && !localIds.has(m.assemblyId)) v.push(`members/index.json ${m.id}: assemblyId ${m.assemblyId} not in assemblies/index.json (地方議会の行が無い)`);
  }
  for (const a of assemblies) {
    if (a.kind === "national") continue;
    const base = join(dir, "assemblies", a.id);
    const index = allMembers.filter((m) => m.assemblyId === a.id) as LocalMember[];
    try { await readdir(base); } catch {
      if (index.length) v.push(`assemblies/${a.id}/: missing but members/index.json has ${index.length} rows of ${a.id}`);
      continue;
    }
    const host = safeHost(a.sourceUrl);
    if (!host) { v.push(`assemblies/index.json ${a.id}: sourceUrl invalid`); continue; }
    const read = async <T,>(rel: string): Promise<T | undefined> => {
      let text: string;
      try { text = await readFile(join(dir, rel), "utf-8"); } catch { v.push(`${rel}: missing`); return undefined; }
      let value: T;
      try { value = JSON.parse(text) as T; } catch { v.push(`${rel}: not JSON`); return undefined; }
      if (text !== stableJson(value)) v.push(`${rel}: not in stableJson form (sorted keys, indent 1, trailing newline)`);
      // #1226: キーの並びは**テキストから**も見る（上の行は両辺が同じ直列化を通るので、並びについては恒真になり得る）。
      for (const line of jsonKeyOrderViolations(text)) v.push(`${rel}: ${line}`);
      return value;
    };
    const checkSource = (label: string, rec: { sourceUrl?: unknown }) => {
      const h = typeof rec.sourceUrl === "string" ? safeHost(rec.sourceUrl) : undefined;
      if (!h || !/^https:\/\//.test(String(rec.sourceUrl))) v.push(`${label}: sourceUrl missing or not https (${String(rec.sourceUrl)})`);
      else if (h !== host) v.push(`${label}: sourceUrl host not allowed for ${a.id}: ${h} (expected ${host})`);
    };
    const meta = await read<LocalAssemblyMeta>(`assemblies/${a.id}/meta.json`);
    if (meta) {
      if (meta.assemblyId !== a.id) v.push(`assemblies/${a.id}/meta.json: assemblyId ${meta.assemblyId} !== ${a.id}`);
      if (typeof meta.fetchedAt !== "string" || typeof meta.rosterAsOf !== "string" || !Array.isArray(meta.sessions)) v.push(`assemblies/${a.id}/meta.json: fetchedAt / rosterAsOf / sessions required`);
    }
    const memberIds = new Set<string>();
    const voteCounts = new Map<string, number>();
    /** members/{id}.json の timeline の件名（採決の原本と突き合わせる。#866） */
    const timelineTitles: { label: string; rollCallId: string; title: string }[] = [];
    for (const m of index) {
      const label = `members/index.json ${m.id}`;
      if (memberIds.has(m.id)) v.push(`${label}: duplicate id`);
      memberIds.add(m.id);
      if (!LOCAL_MEMBER_ID.test(m.id) || (a.prefCode && !m.id.startsWith(`p_${a.prefCode}_`))) v.push(`${label}: id must be p_{prefCode}_…`);
      if ("house" in m) v.push(`${label}: local member row must not carry house (国会の院)`);
      if (typeof m.name !== "string" || m.name === "") v.push(`${label}: name required`);
      if (typeof m.kana !== "string" || typeof m.group !== "string" || typeof m.district !== "string") v.push(`${label}: kana / group / district required`);
      else if (typeof m.name === "string" && kanaNameRatioExceeds(m.name, m.kana)) v.push(`${label}: kana "${m.kana}" is disproportionate to name "${m.name}" (name may have lost a character. #632)`);
      if (typeof m.current !== "boolean") v.push(`${label}: current must be boolean`);
      if (typeof m.asOf !== "string" || !ISO_DATE.test(m.asOf)) v.push(`${label}: asOf must be ISO date`);
      checkSource(label, m);
      checkSource(`${label} profileUrl`, { sourceUrl: m.profileUrl });
      const rel = `members/${m.id}.json`;
      const d = await read<LocalMemberDetail>(rel);
      if (!d) continue;
      if (d.id !== m.id) v.push(`${rel}: id ${d.id} !== ${m.id}`);
      if (d.assemblyId !== a.id) v.push(`${rel}: assemblyId ${String(d.assemblyId)} !== ${a.id}`);
      if ("house" in d) v.push(`${rel}: local member must not carry house`);
      if (!Array.isArray(d.terms) || d.terms.length === 0 || d.terms.some((t) => typeof t.group !== "string" || typeof t.district !== "string" || !ISO_DATE.test(String(t.asOf)))) v.push(`${rel}: terms[] of { group, district, asOf } required`);
      if (!Array.isArray(d.timeline)) { v.push(`${rel}: timeline required`); continue; }
      let votes = 0;
      for (let i = 0; i < d.timeline.length; i++) {
        const e = d.timeline[i];
        if (e.kind !== "localVote") { v.push(`${rel} timeline[${i}]: kind must be localVote`); continue; }
        votes++;
        checkSource(`${rel} timeline[${i}]`, e);
        checkLocalVote(v, `${rel} timeline[${i}]`, e.vote);
        if (typeof e.sessionLabel !== "string" || e.sessionLabel === "") v.push(`${rel} timeline[${i}]: sessionLabel required`);
        if (typeof e.rollCallId !== "string" || typeof e.title !== "string" || !ISO_DATE.test(String(e.date))) v.push(`${rel} timeline[${i}]: rollCallId / title / date required`);
        // **件名は採決の原本から来る 1 つの事実で、timeline はその写しである**（#866）。
        // 原本を読んだあとで突き合わせるので、ここでは集めるだけ（原本はこのループの下で読む）。
        else timelineTitles.push({ label: `${rel} timeline[${i}]`, rollCallId: e.rollCallId, title: e.title });
        if (i > 0 && d.timeline[i - 1].date < e.date) v.push(`${rel}: timeline not in descending date order at [${i}]`);
      }
      voteCounts.set(m.id, votes);
      if (m.counts?.rollcalls !== votes) v.push(`${label}: counts.rollcalls ${String(m.counts?.rollcalls)} !== timeline votes ${votes}`);
      if (d.counts?.rollcalls !== votes) v.push(`${rel}: counts.rollcalls ${String(d.counts?.rollcalls)} !== timeline votes ${votes}`);
    }
    const unmatched = (await read<LocalUnmatchedName[]>(`assemblies/${a.id}/unmatched.json`)) ?? [];
    const unmatchedKeys = new Set<string>();
    for (const u of unmatched) {
      for (const id of u.rollCallIds) unmatchedKeys.add(`${id}\t${u.nameText}`);
      // 候補（同姓が 2 人以上）は名簿の id を指す。空の配列は書かない（無ければ省略）
      // reason は氏名と名簿から決まる（#680／#711）。人手で書き換えても、県の実装が誤って付けても、ここで食い違いが出る
      const expected = unmatchedReason(u.nameText, index);
      if (u.reason !== expected) v.push(`assemblies/${a.id}/unmatched.json ${u.nameText}: reason ${JSON.stringify(u.reason)} !== ${JSON.stringify(expected)} (氏名から決まる。#680)`);
      if ("candidates" in u) {
        if (!Array.isArray(u.candidates) || u.candidates.length === 0) v.push(`assemblies/${a.id}/unmatched.json ${u.nameText}: candidates must be a non-empty array when present`);
        else for (const c of u.candidates) if (!memberIds.has(c.id) || typeof c.name !== "string" || c.name === "") v.push(`assemblies/${a.id}/unmatched.json ${u.nameText}: candidate ${String(c.id)} not in members/index.json`);
      }
    }
    const summaries = (await read<LocalRollCallSummary[]>(`assemblies/${a.id}/rollcalls/index.json`)) ?? [];
    const seenVotes = new Map<string, number>();
    const perSession = new Map<string, { rollcalls: number; last: string }>();
    let cells = 0;
    let unknownCells = 0;
    // **記号の数と公表値の突き合わせを meta と照合するために、読んだ採決を集める**（#826）
    const rollCallsOnDisk: LocalRollCall[] = [];
    for (let i = 0; i < summaries.length; i++) {
      const s = summaries[i];
      const label = `assemblies/${a.id}/rollcalls/index.json[${i}]`;
      checkSource(label, s);
      if ("votes" in s) v.push(`${label}: index row must not carry votes`);
      if (i > 0 && summaries[i - 1].date < s.date) v.push(`assemblies/${a.id}/rollcalls/index.json: not in descending date order at [${i}]`);
      const ps = perSession.get(s.sessionId) ?? { rollcalls: 0, last: "" };
      ps.rollcalls++;
      if (s.date > ps.last) ps.last = s.date;
      perSession.set(s.sessionId, ps);
      const rel = `assemblies/${a.id}/rollcalls/${s.sessionId}/${s.id}.json`;
      const rc = await read<LocalRollCall>(rel);
      // **原本が無ければ黙って飛ばさない**（#851。飛ばすと下の突き合わせの母数から消える）
      if (!rc) { v.push(`${label}: ${rel} が無い（index にある採決の原本が読めない）`); continue; }
      rollCallsOnDisk.push(rc);
      if (rc.id !== s.id || rc.assemblyId !== a.id) v.push(`${rel}: id/assemblyId mismatch`);
      if (!ISO_DATE.test(rc.date)) v.push(`${rel}: date must be ISO`);
      if (typeof rc.kind !== "string" || rc.kind === "" || typeof rc.title !== "string" || rc.title === "") v.push(`${rel}: kind / title required`);
      // method は PDF に表決方法の欄がある議会（宮城）だけ。あれば raw と legend（空でない）を持つ
      if (rc.method !== undefined && (typeof rc.method.raw !== "string" || typeof rc.method.legend !== "string" || rc.method.legend === "")) v.push(`${rel}: method.raw / method.legend required when method is present`);
      if (rc.committeeResult !== undefined && typeof rc.committeeResult !== "string") v.push(`${rel}: committeeResult must be a string`);
      // **`result` は原文。空は `resultAbsent: true` を付けたときだけ通す**（#901）。
      // **一次資料のその欄が空だったことを「主張」として書いた採決だけが空でよく、
      //   黙って空になった採決（読み取りの壊れ）は今までどおり違反**
      // （11 議会 3,683 採決のうち空は滋賀の 3 件だけ。実測。この検査は実際に効いている）。
      if (typeof rc.result !== "string") v.push(`${rel}: result required`);
      else if (rc.result === "" && rc.resultAbsent !== true) v.push(`${rel}: result required`);
      else if (rc.result !== "" && "resultAbsent" in rc) v.push(`${rel}: resultAbsent is only for an empty result (result is ${JSON.stringify(rc.result)})`);
      // 「〃」だけでは読む人に分からない。継いだか、継げないと分かったうえで残したかを resultRaw が示す（#1609）
      if (DITTO.test(rc.result) ? rc.resultRaw !== rc.result : "resultRaw" in rc && !DITTO.test(String(rc.resultRaw))) v.push(`${rel}: resultRaw must hold the ditto mark of the source (result ${JSON.stringify(rc.result)}, resultRaw ${JSON.stringify(rc.resultRaw)})`);
      if ("resultAbsent" in rc && rc.resultAbsent !== true) v.push(`${rel}: resultAbsent must be true when present`);
      // counts はその欄がある PDF（宮城・鳥取・島根）だけ。あれば yes / no は数値、present（宮城）・voting（宮城・鳥取）は公表する議会だけ
      if (rc.counts !== undefined && ([rc.counts.yes, rc.counts.no].some((n) => typeof n !== "number") || ("present" in rc.counts && typeof rc.counts.present !== "number") || ("voting" in rc.counts && typeof rc.counts.voting !== "number"))) v.push(`${rel}: counts.yes / no must be numbers (counts, present and voting optional)`);
      if ("countsRaw" in rc && (typeof rc.countsRaw !== "string" || rc.countsRaw === "" || rc.counts !== undefined)) v.push(`${rel}: countsRaw must be a non-empty string and is only for a row without counts`);
      // referredCommittees は付託委員会の欄がある議会（島根）だけ。あれば空でない文字列の空でない配列
      if ("referredCommittees" in rc && (!Array.isArray(rc.referredCommittees) || rc.referredCommittees.length === 0 || rc.referredCommittees.some((c) => typeof c !== "string" || c === ""))) v.push(`${rel}: referredCommittees must be a non-empty array of non-empty strings when present`);
      if ("voteSubject" in rc && (typeof rc.voteSubject !== "string" || rc.voteSubject === "")) v.push(`${rel}: voteSubject must be a non-empty string when present`);
      if ("committeeReport" in rc && (typeof rc.committeeReport !== "string" || rc.committeeReport === "")) v.push(`${rel}: committeeReport must be a non-empty string when present`);
      checkSource(rel, rc);
      if (!Array.isArray(rc.votes)) { v.push(`${rel}: votes required`); continue; }
      for (const vote of rc.votes) {
        cells++;
        checkLocalVote(v, `${rel} (${vote.nameText})`, vote.value);
        if (vote.value?.raw === "不明") unknownCells++;
        if (vote.memberId === "") {
          if (!unmatchedKeys.has(`${rc.id}\t${vote.nameText}`)) v.push(`${rel}: "${vote.nameText}" has empty memberId but is not listed in unmatched.json`);
        } else if (!memberIds.has(vote.memberId)) v.push(`${rel}: memberId ${vote.memberId} not in members/index.json`);
        else seenVotes.set(vote.memberId, (seenVotes.get(vote.memberId) ?? 0) + 1);
      }
    }
    // **公表した `rollcalls/index.json` と timeline の件名が、公表した採決の原本と一致すること**（#851 / #866）。
    // 原本を正とし、行ごとに比べる（#840 は原本と meta.json だけを直し、index.json が古いまま本番に出た）。
    {
      // **原本は `rollcalls/` を歩いて集める**——**index を辿って集めると、
      // index に載っていない原本（載せ忘れ）が母数から消え、永久に見つからない。**
      const onDisk = [...rollCallsOnDisk];
      const seen = new Set(onDisk.map((rc) => rc.id));
      for (const f of await walkJson(join(base, "rollcalls"))) {
        if (f.endsWith(`${sep}index.json`)) continue;
        const rc = await read<LocalRollCall>(relative(dir, f).split(sep).join("/"));
        if (rc && !seen.has(rc.id)) { seen.add(rc.id); onDisk.push(rc); }
      }
      const expected = rollCallIndexOf(onDisk);
      const byId = new Map(expected.map((e) => [e.id, e]));
      for (let i = 0; i < summaries.length; i++) {
        const e = byId.get(summaries[i].id);
        if (!e) continue; // 原本が読めなかった行は上で違反にしている
        if (stableJson(summaries[i]) !== stableJson(e)) {
          v.push(`assemblies/${a.id}/rollcalls/index.json[${i}] (${summaries[i].id}): rollcalls/ の原本と食い違っている（原本が正）`);
        }
      }
      // **原本にあるのに index.json に無い採決**（載せ忘れは「記録が出ない」側）
      const inIndex = new Set(summaries.map((s2) => s2.id));
      for (const e of expected) if (!inIndex.has(e.id)) v.push(`assemblies/${a.id}/rollcalls/index.json: ${e.id} が原本にあるのに index に無い`);
      // **並びも原本から決まる**（日付の降順 → id 順）
      if (expected.length === summaries.length && stableJson(summaries.map((s2) => s2.id)) !== stableJson(expected.map((e) => e.id))) {
        v.push(`assemblies/${a.id}/rollcalls/index.json: 並びが rollcalls/ の原本から作った並びと違う`);
      }
      // timeline の件名も原本の写しである（#866。島根の壊れた件名は 35 人の timeline 175 か所に写っていた）。
      const titleById = new Map(onDisk.map((rc) => [rc.id, rc.title]));
      for (const t of timelineTitles) {
        const want = titleById.get(t.rollCallId);
        if (want === undefined) v.push(`${t.label}: rollCallId ${t.rollCallId} の原本が rollcalls/ に無い`);
        else if (want !== t.title) v.push(`${t.label}: title が採決の原本と食い違っている（原本が正）`);
      }
    }
    for (const [id, n] of voteCounts) if ((seenVotes.get(id) ?? 0) !== n) v.push(`assemblies/${a.id}: member ${id} has ${n} timeline votes but ${seenVotes.get(id) ?? 0} in rollcalls/`);
    // sessions.json（Web の会期一覧）: rollcalls/ と同じ会期・件数・最終議決日
    const sessions = (await read<AssemblySession[]>(`assemblies/${a.id}/sessions.json`)) ?? [];
    const sessionIds = new Set<string>();
    sessions.forEach((s, i) => {
      const label = `assemblies/${a.id}/sessions.json[${i}]`;
      if (typeof s.id !== "string" || s.id === "" || sessionIds.has(s.id)) v.push(`${label}: id must be non-empty and unique`);
      sessionIds.add(s.id);
      if (typeof s.label !== "string" || s.label === "") v.push(`${label}: label required`);
      if (!ISO_DATE.test(String(s.date))) v.push(`${label}: date must be ISO`);
      if (typeof s.fetchedAt !== "string" || Number.isNaN(Date.parse(s.fetchedAt))) v.push(`${label}: fetchedAt must be ISO datetime`);
      checkSource(label, s);
      if (i > 0 && sessions[i - 1].date < s.date) v.push(`assemblies/${a.id}/sessions.json: not in descending date order at [${i}]`);
      const ps = perSession.get(s.id);
      if (!ps) v.push(`${label}: session ${s.id} has no roll calls in rollcalls/index.json`);
      else {
        if (ps.rollcalls !== s.rollcalls) v.push(`${label}: rollcalls ${s.rollcalls} !== ${ps.rollcalls} in rollcalls/index.json`);
        if (ps.last !== s.date) v.push(`${label}: date ${s.date} !== last vote date ${ps.last}`);
      }
    });
    for (const id of perSession.keys()) if (!sessionIds.has(id)) v.push(`assemblies/${a.id}/sessions.json: session ${id} of rollcalls/ is missing`);
    if (meta) {
      // 議員数×議案数＝セル数（不明を含む）は PDF 単位の不変条件。meta の counts と実ファイルの数が一致することを検査する
      if (meta.counts.cells !== cells) v.push(`assemblies/${a.id}/meta.json: counts.cells ${meta.counts.cells} !== ${cells} cells in rollcalls/`);
      if (meta.counts.unknownCells !== unknownCells) v.push(`assemblies/${a.id}/meta.json: counts.unknownCells ${meta.counts.unknownCells} !== ${unknownCells}`);
      if (meta.counts.rollcalls !== summaries.length) v.push(`assemblies/${a.id}/meta.json: counts.rollcalls ${meta.counts.rollcalls} !== ${summaries.length}`);
      if (meta.counts.members !== index.length) v.push(`assemblies/${a.id}/meta.json: counts.members ${meta.counts.members} !== ${index.length}`);
      if (meta.counts.unmatchedNames !== unmatched.length) v.push(`assemblies/${a.id}/meta.json: counts.unmatchedNames ${meta.counts.unmatchedNames} !== ${unmatched.length}`);
      // **公表した meta が、公表した票と食い違っていないこと**（#826。**#778 と同じ理由**——
      // **`meta.json` は運用者が見る唯一の窓**なので、そこが票とずれたまま出ている状態にしない）。
      // **`rollcalls/` のほうを正とする**（票が一次資料に最も近い形だから）
      const counted = countMismatchesOf(rollCallsOnDisk);
      if (stableJson(meta.countChecked) !== stableJson(counted.checked)) v.push(`assemblies/${a.id}/meta.json: countChecked ${stableJson(meta.countChecked).trim()} !== ${stableJson(counted.checked).trim()} from rollcalls/`);
      if (stableJson(meta.countMismatches ?? []) !== stableJson(counted.mismatches)) v.push(`assemblies/${a.id}/meta.json: countMismatches (${(meta.countMismatches ?? []).length} rows) !== ${counted.mismatches.length} rows from rollcalls/`);
      // **名簿の掲載日から 1 任期より遠い採決に、その名簿を当てていないこと**（#928。理由は `rosterWindowOf`）。
      // **`rollcalls/` のほうを正とする**（採決の日付が一次資料に最も近い形だから）。
      const w = rosterWindowOf(meta.rosterAsOf, rollCallsOnDisk);
      if (w.daysAfter > LOCAL_TERM_DAYS) v.push(`assemblies/${a.id}/meta.json: 最新の採決 ${String(w.last)} が rosterAsOf ${meta.rosterAsOf} の ${w.daysAfter} 日後で、1 任期（${LOCAL_TERM_DAYS} 日）を超えている（間に必ず選挙がある。#928）`);
      if (w.daysBefore > LOCAL_TERM_DAYS) v.push(`assemblies/${a.id}/meta.json: 最古の採決 ${String(w.first)} が rosterAsOf ${meta.rosterAsOf} の ${w.daysBefore} 日前で、1 任期（${LOCAL_TERM_DAYS} 日）を超えている（間に必ず選挙がある。#928）`);
      // **会期ごとの名簿の写り方が、公表した票と食い違っていないこと**（#951。`countChecked` と同じ理由）。
      // **`rollcalls/` と `members/index.json` のほうを正とする**（どちらも一次資料に近い側）。
      const cov = sessionRosterCoverageOf(rollCallsOnDisk, index);
      if (stableJson(meta.sessionRosterCoverage ?? []) !== stableJson(cov)) {
        v.push(`assemblies/${a.id}/meta.json: sessionRosterCoverage (${(meta.sessionRosterCoverage ?? []).length} rows) !== ${cov.length} rows from rollcalls/ + members/index.json（#951）`);
      }
    }
  }
  return v;
}

/** LocalVote の形: raw は空でなく、legend は空でない原文、mapped は国会の 3 値だけ（凡例から読めたときだけ）。 */
function checkLocalVote(v: string[], label: string, value: { raw?: unknown; legend?: unknown; mapped?: unknown } | undefined): void {
  if (!value || typeof value.raw !== "string" || value.raw === "") { v.push(`${label}: vote raw required`); return; }
  if (typeof value.legend !== "string" || value.legend === "") v.push(`${label}: vote legend required (raw ${value.raw})`);
  if (value.mapped !== undefined && !VOTE_VALUES.has(value.mapped as string)) v.push(`${label}: vote mapped must be 賛成/反対/投票なし, got ${String(value.mapped)}`);
  if (value.raw === "不明" && value.mapped !== undefined) v.push(`${label}: vote mapped must be omitted for 不明`);
}
