import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Bill, BillSummary, Member, MemberDetail, MemberSpeeches, MemberSummary, RollCall, RollCallSummary, TimelineEntry } from "@seiji-kiroku/shared";
import { sessionField, type CarriedEntry } from "./aggregate.ts";
import { isDietMemberRow, readMemberIndex } from "./local-assemblies.ts";
import { normalizeName, tenureVerified } from "./match-votes.ts";
import { settledResult } from "./sources/shugiin-bills.ts";

/**
 * 回次の扱い（#103）。targets は今回取得する回次（指定が無いときは defaultSessions が決める）、
 * carried は data/ に既にあって今回取得しない回次（前回出力から引き継ぐ）、all は meta.sessions に書く回次。
 */
export interface SessionPlan { targets: number[]; carried: number[]; all: number[] }

export function planSessions(sessions: readonly number[], onDisk: readonly number[]): SessionPlan {
  const targets = ascending(sessions);
  const carried = ascending(onDisk.filter((s) => !targets.includes(s)));
  return { targets, carried, all: [...targets, ...carried].sort(byNumber) };
}

/**
 * 衆院 議案の経過ページを読む回次（昇順）。指定した最小の回次から、`data/` に在る最新の回次まで（#1284）。
 * 継続審議の議案は回次ごとに別のページを持ち、`Bill` は「どの回次のページの値か」を持たない。指定した回次だけを
 * 前回出力に重ねると、古いページが新しいページに勝つ（第200〜216回の取り直しで 1,941 件中 18 件が古い値に戻った）。
 */
export function shugiinBillSessions({ targets, all }: SessionPlan): number[] {
  return all.filter((s) => s >= Math.min(...targets));
}

/** 前回出力から引き継ぐもの。 */
export interface Carried {
  /** carried の回次の採決。memberId は空に戻してある（cli が現行名簿で再突合する）。 */
  rollCalls: RollCall[];
  /** carried の回次の採決 id → 審議結果の語。 */
  decisions: Map<string, string>;
  /**
   * 全回次の採決 id → 前回出力の審議結果の語（#1206）。遡りでは対象の回次が targets に入り `decisions` が空になるが、
   * 案件名の突合に当たらない採決の語の復元元はここしか無いので、回次で絞らない。使う側は `restoreDecisions`。
   */
  previousDecisions: Map<string, string>;
  /** 採決 id → 前回出力で memberId が付いていた票の数（lostVoteMatches の基点）。 */
  matchedVotes: Map<string, number>;
  /** data/bills/ の全議案。継続審議の議案は今回の回次の一覧にも載るので、全部を先に入れて取得分で上書きする。 */
  bills: Bill[];
  /** 前回出力の国会議員の個票（回次で絞らない。lostMemberFields の基点）。 */
  members: MemberDetail[];
  /** carried の回次の timeline 行のうち、ファイルから作り直せないもの。 */
  entries: CarriedEntry[];
  /** 回次の引けない行（#103 以前の speech / attendance）の数。cli が警告して取り直しを促す。 */
  withoutSession: number;
}

/**
 * timeline の行の回次。`session` が無い #103 以前の行は、question / 参法 bill に限り id の先頭から引く（#235）。
 * speech / attendance の id は NDL の会議録 id、cabinetRole は回次を持たない（#1152）ので引かない。
 */
export function sessionOfEntry(entry: TimelineEntry): number | undefined {
  const field = sessionField(entry);
  if (field !== undefined) return field;
  const id = entry.kind === "question" ? entry.questionId : entry.kind === "bill" ? entry.billId : undefined;
  if (id === undefined) return undefined;
  const head = id.split("-")[0];
  return /^\d+$/.test(head) ? Number(head) : undefined;
}

/** `members/index.json` の1行。地方議員の行は counts に rollcalls しか持たないので、国会の種別は省略可として読む。 */
type CountedMemberRow = { assemblyId?: string; house?: string; counts?: Partial<MemberSummary["counts"]> };

/** 前回出力より減った timeline 行の議会・種別と件数。 */
export interface LostEntries {
  /** assemblyId の無い古い行は `diet-{house}` に寄せる。 */
  assemblyId: string;
  kind: "rollcalls" | "bills" | "speeches" | "questions";
  before: number;
  after: number;
}

const TOTAL_KINDS = ["rollcalls", "bills", "speeches", "questions"] as const;

/**
 * 前回出力の counts から timeline 行が減っていないか（#235）。writeDataset は members/ を消して書き直すので、
 * 引き継ぎが壊れると行が黙って消える。議会（院）ごとに比べるのは、片方の院の消失を反対側の増加が
 * 合計で覆い隠すため（2026-08-24 に衆院の質問 42 件がそうして消えた）。
 */
export function lostTimelineEntries(previous: readonly CountedMemberRow[], next: readonly CountedMemberRow[]): LostEntries[] {
  const totals = (rows: readonly CountedMemberRow[]) => {
    const out = new Map<string, Map<string, number>>();
    for (const m of rows.filter(isDietMemberRow)) {
      const assemblyId = dietAssemblyOf(m);
      const byKind = out.get(assemblyId) ?? new Map<string, number>();
      for (const kind of TOTAL_KINDS) increment(byKind, kind, m.counts?.[kind] ?? 0);
      out.set(assemblyId, byKind);
    }
    return out;
  };
  const before = totals(previous);
  const after = totals(next);
  const lost: LostEntries[] = [];
  for (const [assemblyId, byKind] of [...before].sort((x, y) => cmp(x[0], y[0]))) {
    for (const kind of TOTAL_KINDS) {
      const b = byKind.get(kind) ?? 0;
      const a = after.get(assemblyId)?.get(kind) ?? 0;
      if (a < b) lost.push({ assemblyId, kind, before: b, after: a });
    }
  }
  return lost;
}

/** 議会 × 回次 × 種別の件数。鍵は `{assemblyId}\t{session}\t{kind}`。 */
export type SessionCounts = Map<string, number>;

/** 前回出力より減った timeline 行の議会・回次・種別と件数。 */
export interface LostSessionEntries {
  assemblyId: string;
  session: number;
  /** `committeeRoles` は counts に無い種別（#244）で、消失はここでしか見えない。 */
  kind: "rollcalls" | "bills" | "speeches" | "questions" | "committeeRoles";
  before: number;
  after: number;
}

/**
 * 数える種別。stance / attendance は数えない。committeeRole は counts に無い（#244）ので、
 * ここから外すと消えても誰も気づかない種別に戻る（#235 と同型）。
 */
const COUNTED_KIND = { vote: "rollcalls", bill: "bills", speech: "speeches", question: "questions", committeeRole: "committeeRoles" } as const;

/** sessionCounts が数える1議員分。#242 以降、発言は timeline ではなく speeches に入る。 */
export interface CountedDetail { id?: string; assemblyId?: string; house?: string; timeline?: readonly TimelineEntry[]; speeches?: readonly TimelineEntry[] }

/**
 * timeline と発言を議会 × 回次 × 種別で数える（#256 / #242）。回次は `session` だけを見て id からは引かない。
 * 引ける行と引けない行が混ざると見かけの減少で偽陽性が出るため。回次の無い行は lostTimelineEntries が覆う。
 * 発言は timeline 側（#242 以前）と speeches 側を同じ種別に数え、移行の前後で同じ値を出す。
 */
export function sessionCounts(details: readonly CountedDetail[]): SessionCounts {
  const out: SessionCounts = new Map();
  for (const d of details.filter(isDietMemberRow)) {
    for (const e of [...(d.timeline ?? []), ...(d.speeches ?? [])]) {
      const kind = COUNTED_KIND[e.kind as keyof typeof COUNTED_KIND];
      const session = sessionField(e);
      if (kind && session !== undefined) increment(out, `${dietAssemblyOf(d)}\t${session}\t${kind}`, 1);
    }
  }
  return out;
}

/** 前回出力（`dir/members/`）を数える。members/ が無ければ空（初回実行）。 */
export async function readSessionCounts(dir: string): Promise<SessionCounts> {
  const details: CountedDetail[] = [];
  for (const row of (await readMemberIndex(dir)).filter(isDietMemberRow)) {
    const { detail, speechFile } = await readMemberFiles(dir, row.id);
    if (!detail) continue;
    details.push(speechFile ? { ...detail, timeline: withoutSpeeches(detail.timeline), speeches: speechFile.speeches ?? [] } : detail);
  }
  return sessionCounts(details);
}

/**
 * 議会 × 回次 × 種別の件数が前回より減っていないか（#256）。lostTimelineEntries は合計しか見ないので、
 * 同じ院・種別の中で回次が入れ替わる消失（第221回の 42 件が消え第200回の 42 件が入る）を塞ぐ。
 * 件数だけの検算なので、同じ回次・種別の中のすり替わりや行の中身の劣化は見えない。
 * 回次を減らす意図的な再構築は data/ を消してから実行する。
 */
export function lostSessionEntries(previous: SessionCounts, next: readonly CountedDetail[]): LostSessionEntries[] {
  const after = sessionCounts(next);
  const lost: LostSessionEntries[] = [];
  for (const [key, before] of previous) {
    const a = after.get(key) ?? 0;
    if (a >= before) continue;
    const [assemblyId, session, kind] = key.split("\t");
    lost.push({ assemblyId, session: Number(session), kind: kind as LostSessionEntries["kind"], before, after: a });
  }
  return lost.sort((x, y) => cmp(x.assemblyId, y.assemblyId) || x.session - y.session || cmp(x.kind, y.kind));
}

/** summarizeRollCall の逆: 「可決（賛成 N・反対 N）」→「可決」。得票だけの result からは何も戻さない。 */
export function decisionOfResult(result: string): string | undefined {
  return result.match(/^(.+?)（賛成 \d+・反対 \d+）$/)?.[1];
}

/**
 * 今回の突合に前回出力の審議結果の語を足す（#1206）。語は案件名の完全一致でしか付かないので、
 * 前回当たった採決が今回外れると語が消える。今回の語は訂正を反映するので常に勝ち、
 * 今回の出力に居ない採決の語は持ち込まない。restored と stillMissing は cli のログで「戻した」と「元から無い」を分けるため。
 */
export function restoreDecisions(
  fresh: ReadonlyMap<string, string>,
  previous: ReadonlyMap<string, string>,
  rollCalls: readonly { id: string }[],
): { decisions: Map<string, string>; restored: string[]; stillMissing: string[] } {
  const decisions = new Map<string, string>();
  const restored: string[] = [];
  const stillMissing: string[] = [];
  for (const { id } of rollCalls) {
    const now = fresh.get(id);
    const before = previous.get(id);
    if (now) decisions.set(id, now);
    else if (before) { decisions.set(id, before); restored.push(id); }
    else stillMissing.push(id);
  }
  return { decisions, restored, stillMissing };
}

/** 前回出力の `rollcalls/index.json`（lostDecisions の基点）。無ければ空（初回実行）。 */
export async function readRollCallIndex(dir: string): Promise<RollCallSummary[]> {
  return readJson<RollCallSummary[]>(join(dir, "rollcalls", "index.json"), []);
}

type LostDecision = { id: string; session: number; before: string; after: string | undefined };

/**
 * 審議結果の語を持っていた採決が今回の出力で語を失っていないか（#1206）。遡りは CI で流せない（#1209）ので、
 * 遡りでだけ出る壊れ方を日次の経路で止める。語が別の語に変わる・増える・採決ごと消える（lostSessionEntries の担当）は落とさない。
 */
export function lostDecisions(previous: readonly RollCallSummary[], next: readonly RollCallSummary[]): LostDecision[] {
  const after = new Map(next.map((s) => [s.id, s]));
  const lost: LostDecision[] = [];
  for (const p of previous) {
    const before = decisionOfResult(p.result);
    const now = after.get(p.id);
    if (!before || !now) continue;
    const a = decisionOfResult(now.result);
    if (a === undefined) lost.push({ id: p.id, session: p.session, before, after: a });
  }
  return lost.sort((x, y) => x.session - y.session || cmp(x.id, y.id));
}

/**
 * **前回出力の議案が持っていた項目が、今回の出力で消えていないか**（#1266）。
 *
 * ## なぜこれが必要か（実測で分かったこと）
 *
 * **#1218 / #1232 が直した「同じ id の後勝ち」で消えたのは、`data/bills/index.json` に
 * 出る `referredCommittees` だけではなかった。** 実測（PR #1222 の出力 ↔ `origin/main`、
 * `data/bills/` 1,941 件の全数照合）:
 *
 * ```
 * 母数 1,941 件 / ファイル数は 1,941 → 1,941（**1 件も増減していない**）
 *   result   が消えた議案  18 件
 *   received が消えた議案  16 件
 *   referral が消えた議案   4 件   ← **index.json に出るのでこれだけが見えた**
 * ```
 *
 * **`referral` の 4 件は `bills-optional-field-session-reach.test.ts` が見ている
 * `bills/index.json` に出るので数えられた。`result` の 18 件と `received` の 16 件は
 * 個票（`bills/{session}/{id}.json`）にしか無く、どの計器も数えていなかった。**
 *
 * **そして `validateDataset` は通った**——個票の `result` / `received` は省略可能な項目で、
 * **「無い」は契約違反ではない**（閣法に提出者名が無いのと同じ形）。
 * **契約は「在るときの形」を縛るが、「前回在ったものが在り続けること」は縛らない。**
 *
 * ## 何を保証して、何を保証しないか
 *
 * **保証する**: 前回出力のある議案が持っていた項目が、同じ議案から**消えていないこと**。
 * `lostDecisions`（#1206）と同じ型の検査で、**前回出力を基点に取る**。
 *
 * **保証しない**（どれも「消えた」ではないので、この検査の担当ではない）:
 * - **値が別の値に化けた。** 実測（`215-衆法-2`、PR #1222）: `submitterText` が
 *   `"階 猛君外六名"` → `"階 猛君外五名"`、`submitterNames` から `堤かなめ` が落ち、
 *   `status` が `"衆議院で閉会中審査"` → `"未了"` に動いた。**項目は在るので、ここは鳴らない。**
 *   **一次資料が訂正される／再提出で提出者が変わることは実際に在る**ので、
 *   **「値が変わったら止める」にはしない**（毎日止まる）。
 * - **議案ごと消えた**（`lostSessionEntries` / `bills/by-session.json` の突き合わせの担当）。
 * - **新しく増えた議案に最初から項目が無い**（前回の基点が無いので、消えたとは言えない）。
 *
 * ## 偽陽性の扱い
 *
 * **`data/` を消してからの再構築は前回出力が無いので引っかからない**
 * （`lostTimelineEntries` / `lostSessionEntries` と同じ）。
 * **一次資料が項目を取り下げる**ことは起こり得るが、**その場合も止めるのが正しい**——
 * **「出なくなった」を人が見て判断する**ための停止であり、黙って消すより軽い。
 */
type LostBillFields = { id: string; session: number; fields: string[] };

export function lostBillFields(previous: readonly Bill[], next: readonly Bill[]): LostBillFields[] {
  const after = new Map(next.map((b) => [b.id, b]));
  const lost: LostBillFields[] = [];
  for (const p of previous) {
    const now = after.get(p.id);
    if (!now) continue; // 議案ごと消えた分はここの担当ではない（lostSessionEntries / by-session.json）
    const fields: string[] = [];
    for (const key of Object.keys(p) as (keyof Bill)[]) {
      if (!fieldPresent(p[key])) continue;      // 前回も「無い」なら消えていない
      if (fieldPresent(now[key])) continue;     // 今回も「在る」なら消えていない
      if (key === "result" && pendingEnded(p, now)) continue;
      fields.push(key);
    }
    if (fields.length) lost.push({ id: p.id, session: p.session, fields: fields.sort() });
  }
  return lost.sort((x, y) => x.session - y.session || cmp(x.id, y.id));
}

/** 結果が「閉会中審査」だけだった議案が、審議状況のうえでもう閉会中審査でない。この結果は消えるのが正しい（#1284）。 */
function pendingEnded(previous: Bill, now: Bill): boolean {
  return !fieldPresent(settledResult(previous.result)) && now.status !== undefined && !now.status.includes("閉会中審査");
}

/**
 * 議案・議員の項目が「在る」か。**`undefined` / 空文字 / 空配列 / 空オブジェクトは「無い」。**
 *
 * **`supporterNames: []` は「欄はあるが賛成者が居ない」という事実**で、
 * `shugiin-bills.ts` の `EMPTY_IS_RECORDED` はそれを事実として採る。
 * **だがここは「消えたか」を見るので、`[]` → 欄ごと無し を「消えた」と鳴らさない**
 * （どちらも利用者には「賛成者の記録が無い」と出るので、区別して止める意味が無い）。
 * **逆向き（欄ごと無し → `[]`）も鳴らない。** 対称にしてある。
 */
function fieldPresent(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

/**
 * 一次資料が記載をやめたと確認した「議員 id 項目」（#1283）。`lostMemberFields` はここに在る組だけ通す。
 * - `m_025019 legalName`: 参院の名簿は「[ ]内は、通称名使用議員の本名」。第218回まで [ ] が在り、第219〜222回の名簿と
 *   プロフィールには無い（2026-12-29 確認。https://www.sangiin.go.jp/japanese/joho1/kousei/giin/profile/7025019.htm ）。
 */
const CONFIRMED_WITHDRAWN: ReadonlySet<string> = new Set(["m_025019 legalName"]);

type LostMemberFields = { id: string; name: string; fields: string[] };

/**
 * 前回出力の国会議員が持っていた項目が、同じ id の今回の出力で消えていないか（#1283。lostBillFields の議員版）。
 * 会派・選挙区・任期満了・当選回数は最新の term（`terms[0]`）で見る。移籍や改選で値が変わるのは正しい変化なので落とさない。
 * 議員ごと消えた分と timeline（lostTimelineEntries）は対象外。
 */
export function lostMemberFields(
  previous: readonly Member[], next: readonly Member[], withdrawn: ReadonlySet<string> = CONFIRMED_WITHDRAWN,
): LostMemberFields[] {
  const after = new Map(next.map((m) => [m.id, m]));
  return previous.flatMap((p) => {
    const now = after.get(p.id);
    if (!now) return [];
    const present = presentMemberFields(now);
    // 本名で活動するようになった人は [本名] の記載が無くなるのが正しい
    if (p.legalName && normalizeName(now.name) === normalizeName(p.legalName)) present.add("legalName");
    // 元職だった人が名簿に戻ったら、元職の記載は無くなるのが正しい（#1045）
    if (now.current) for (const f of ["lastListedAsOf", "departure"]) present.add(f);
    const fields = [...presentMemberFields(p)].filter((f) => !present.has(f) && !withdrawn.has(`${p.id} ${f}`)).sort();
    return fields.length ? [{ id: p.id, name: p.name, fields }] : [];
  }).sort((x, y) => cmp(x.id, y.id));
}

/** `timesElectedText` は当選回数の欄が数値だけなら省くのが正しい（shared の MemberTerm）ので数えない。 */
function presentMemberFields(m: Member): Set<string> {
  const present = (o: object) => Object.entries(o).filter(([, v]) => fieldPresent(v)).map(([k]) => k);
  return new Set([
    ...present(m).filter((k) => k !== "timeline"),
    ...present(m.terms[0] ?? {}).filter((k) => k !== "timesElectedText").map((k) => `terms[0].${k}`),
  ]);
}

/** 参院 議案情報の議案ページ。衆院の bill 行（経過ページ）は bills/ から作り直すので引き継がない。 */const SANGIIN_BILL_SOURCE = /^https:\/\/www\.sangiin\.go\.jp\/japanese\/joho1\/kousei\/gian\/\d+\/meisai\//;

export async function readCarried(dir: string, carried: readonly number[]): Promise<Carried> {
  const set = new Set(carried);
  const rollCalls: RollCall[] = [];
  const matchedVotes = new Map<string, number>();
  for (const session of carried) {
    for (const file of await listJson(join(dir, "rollcalls", String(session)))) {
      const rc = JSON.parse(await readFile(file, "utf8")) as RollCall;
      matchedVotes.set(rc.id, matchedCount(rc));
      rollCalls.push({ ...rc, votes: rc.votes.map((v) => ({ ...v, memberId: "" })) });
    }
  }

  const decisions = new Map<string, string>();
  const previousDecisions = new Map<string, string>();
  for (const s of await readRollCallIndex(dir)) {
    // 語の無い result（得票のみ）からは何も戻さない（#1056）
    const decision = decisionOfResult(s.result);
    if (!decision) continue;
    previousDecisions.set(s.id, decision);
    if (set.has(s.session)) decisions.set(s.id, decision);
  }

  const bills: Bill[] = [];
  for (const s of await readJson<BillSummary[]>(join(dir, "bills", "index.json"), [])) {
    const bill = await readJson<Bill | undefined>(join(dir, "bills", String(s.session), `${s.id}.json`), undefined);
    if (!bill) throw new Error(`bills/index.json lists ${s.id} but bills/${s.session}/${s.id}.json is missing`);
    bills.push(bill);
  }

  const members: MemberDetail[] = [];
  const entries: CarriedEntry[] = [];
  let withoutSession = 0;
  for (const row of (await readMemberIndex(dir)).filter(isDietMemberRow)) {
    const { detail, speechFile } = await readMemberFiles(dir, row.id);
    if (detail) members.push(detail);
    const timeline = detail?.timeline ?? [];
    const rows = speechFile ? [...withoutSpeeches(timeline), ...(speechFile.speeches ?? [])] : timeline;
    for (const entry of rows.filter(isCarriable)) {
      const session = sessionOfEntry(entry);
      if (session === undefined) withoutSession++;
      else if (set.has(session)) entries.push({ memberId: row.id, entry: { ...entry, session } });
    }
  }
  return { rollCalls, decisions, previousDecisions, matchedVotes, bills, members, entries, withoutSession };
}

/**
 * 引き継いだ採決の再突合で memberId の付いた票が前回より減った採決（#103）。名簿は毎回取り直すので、
 * 減るのは名簿の取り漏れの兆候であり、cli は空でなければ出力せずに止まる。
 */
export function lostVoteMatches(previous: ReadonlyMap<string, number>, rollCalls: readonly RollCall[]): { id: string; before: number; after: number }[] {
  const lost: { id: string; before: number; after: number }[] = [];
  for (const rc of rollCalls) {
    const before = previous.get(rc.id);
    if (before === undefined) continue;
    const after = matchedCount(rc);
    if (after < before) lost.push({ id: rc.id, before, after });
  }
  return lost;
}

/**
 * 取得し直した発言と同じ speechId の引き継ぎ行を落とす（#236）。衆院の発言は名簿が覆う最新回次の分を毎回取るので、
 * その回次が carried になる実行では引き継ぎ行と重なる。取得を止めると引き継ぎが欠けた日に 0 から戻らないので、
 * 取得した側を残す。取得が空なら何も落とさない（取り漏れで既存の発言を消さない）。
 */
export function dropCarriedSpeeches(carried: readonly CarriedEntry[], fetched: readonly { id: string }[]): CarriedEntry[] {
  const ids = new Set(fetched.map((s) => s.id));
  if (ids.size === 0) return [...carried];
  return carried.filter((c) => !(c.entry.kind === "speech" && ids.has(c.entry.speechId)));
}

/**
 * 取得し直した委員会の役職と同じ行の引き継ぎを落とす（#1190）。dropCarriedSpeeches と同じ理由で、遡りでは
 * 取得分がまるごと二重になっていた（2026-10-04 に 9,417 行中 2,047 行）。同じ会議録に複数の委員会・委員が載るので、
 * 行の同一性は published-timeline-count.test.ts（#1175）と同じ (memberId, session, committee, meetingId)。
 * attendance は targets の回次しか取らないので carried とぶつからない。
 */
export function dropCarriedCommitteeRoles(
  carried: readonly CarriedEntry[],
  fetched: readonly { memberId: string; session: number; committee: string; firstMeetingId: string }[],
): CarriedEntry[] {
  const key = (memberId: string, session: number, committee: string, meetingId: string) =>
    [memberId, session, committee, meetingId].join("\u0000");
  const keys = new Set(fetched.map((f) => key(f.memberId, f.session, f.committee, f.firstMeetingId)));
  if (keys.size === 0) return [...carried];
  return carried.filter((c) =>
    c.entry.kind !== "committeeRole" || !keys.has(key(c.memberId, c.entry.session, c.entry.committee, c.entry.meetingId)));
}

/** 引き継げる行の型。readCarried は回次で絞るので、回次を持たない cabinetRole は入らない（#1152）。 */
type CarriableEntry = Exclude<TimelineEntry, { kind: "cabinetRole" }>;

/**
 * 前回出力から作り直せない行だけ引き継ぐ。vote は rollcalls/ の再突合、stance は bills/ の会派態度から組み直す。
 * cabinetRole は名簿を毎回取り直すので引き継がない。引き継ぐと辞任した大臣の役職が残り続ける（#1152）。
 * timeline に新しい種別を足したら、ここに足すかを必ず判断する。足し忘れると回次を絞った実行で黙って消える（#235）。
 */
function isCarriable(e: TimelineEntry): e is CarriableEntry {
  switch (e.kind) {
    case "speech": case "question": case "attendance": case "committeeRole": return true;
    case "bill": return SANGIIN_BILL_SOURCE.test(e.sourceUrl);
    default: return false;
  }
}

/**
 * 引き継いだ行のうち、今の名簿でその時点の在職を確認できる行だけを残す（#230）。引き継ぎ行は名寄せをやり直さないので、
 * #230 より前の在職未確認の紐づけが残らないようにする。落とした行はその回次を取り直せば作り直される。
 */
export function carriedTenureVerified(carried: readonly CarriedEntry[], members: readonly Member[]): CarriedEntry[] {
  const byId = new Map(members.map((m) => [m.id, m]));
  return carried.filter((c) => {
    const member = byId.get(c.memberId);
    const session = sessionField(c.entry);
    return member !== undefined && session !== undefined && tenureVerified(member, { session, date: c.entry.date });
  });
}

/** 衆院の元職の「会派の態度」。議員だった間に作った前回出力の行をそのまま使い、外れたあとの採決を足さない（#1045）。 */
export function formerStances(previous: readonly MemberDetail[], members: readonly Member[]): CarriedEntry[] {
  const former = new Set(members.filter((m) => m.current === false).map((m) => m.id));
  return previous.filter((m) => former.has(m.id))
    .flatMap((m) => m.timeline.filter((e) => e.kind === "stance").map((entry) => ({ memberId: m.id, entry })));
}

/**
 * 名簿がその回次の在職を確認できる回次（#1247）。sessionTo の無い term は「最後に取れた名簿の回次」なので
 * sessionFrom の 1 回次だけを覆うものとして数え、取っていない将来の回次を覆ったことにしない。
 */
export function rosterCoveredSessions(members: readonly Member[]): number[] {
  const covered = new Set<number>();
  for (const t of members.flatMap((m) => m.terms)) {
    for (let s = t.sessionFrom; s <= (t.sessionTo ?? t.sessionFrom); s++) covered.add(s);
  }
  return [...covered].sort(byNumber);
}

/**
 * 取りに行っても全件 unmatched になる targets の回次（#1247）。参院名簿は第216回以降しか公開されておらず、
 * それより前の回次の発言・委員会出席は tenureVerified が候補を残さない（#230）。それらは id から回次を引けないので
 * まるごと /coverage が読む unmatched.json に入り、数が 3 桁膨らむ。日次実行では常に空。
 * 名簿が空なら targets を全部返す（取れていない名簿で取りに行かせない。#1056）。採決には効かせない。
 */
export function sessionsWithoutRoster(targets: readonly number[], members: readonly Member[]): number[] {
  const covered = new Set(rosterCoveredSessions(members));
  return ascending(targets.filter((s) => !covered.has(s)));
}

/**
 * /coverage が読む unmatched.json の行数の上限（#1247）。発言・委員会出席を回次別に分けない判断は件数が小さい前提に立つので、
 * その前提が崩れた状態を公開しない。桁だけを見る値で、実測に合わせて動かさない（#1189）。
 */
export function unmatchedMagnitudeLimit(): number {
  return 10_000;
}

/** `unmatched.json` に書く行数が上限を超えたか。上限そのものは通す。 */
export function unmatchedMagnitudeExceeded(rows: number): boolean {
  return rows > unmatchedMagnitudeLimit();
}

const byNumber = (a: number, b: number) => a - b;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const ascending = (xs: readonly number[]) => [...new Set(xs)].sort(byNumber);

function increment(map: Map<string, number>, key: string, by: number): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

/** assemblyId の無い古い行は house から議会を決める（契約どおりの対応: diet-{house}）。 */
function dietAssemblyOf(row: { assemblyId?: string; house?: string }): string {
  return row.assemblyId ?? (row.house ? `diet-${row.house}` : "diet-unknown");
}

function matchedCount(rc: RollCall): number {
  return rc.votes.filter((v) => v.memberId).length;
}

/**
 * 1議員の detail と発言ファイル。発言は members/{id}/speeches.json（#242）にあり、無ければ #242 以前の
 * timeline の speech 行を使う。両方あれば speeches.json だけを使う（同じ speechId を 2 行にしない）。
 */
async function readMemberFiles(dir: string, id: string): Promise<{ detail?: MemberDetail; speechFile?: MemberSpeeches }> {
  const detail = await readJson<MemberDetail | undefined>(join(dir, "members", `${id}.json`), undefined);
  const speechFile = await readJson<MemberSpeeches | undefined>(join(dir, "members", id, "speeches.json"), undefined);
  return { detail, speechFile };
}

const withoutSpeeches = (timeline: readonly TimelineEntry[]) => timeline.filter((e) => e.kind !== "speech");

async function listJson(dir: string): Promise<string[]> {
  try { return (await readdir(dir)).filter((f) => f.endsWith(".json")).sort().map((f) => join(dir, f)); } catch { return []; }
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; } catch { return fallback; }
}
