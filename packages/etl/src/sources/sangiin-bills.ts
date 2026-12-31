import { parse, type HTMLElement } from "node-html-parser";
import type { BillKind, RollCall } from "@seiji-kiroku/shared";
import { fetchText } from "../fetch.ts";
import { warekiToIso } from "./sangiin-members.ts";

const BASE = "https://www.sangiin.go.jp/japanese/joho1/kousei/gian";

export const billListUrl = (session: number) => `${BASE}/${session}/gian.htm`;

export interface BillListItem {
  /** 議案詳細ページの絶対 URL。 */
  href: string;
  title: string;
  /** 表の summary 属性から末尾の「一覧」を除いたもの（例「法律案（内閣提出）」「人事案件」）。 */
  category: string;
}

/** 議案詳細ページのうち、採決への紐づけ（plenary）と発議者の名寄せ（proposers）に使う部分。 */
export interface Bill {
  /** `{提出回次}-{種別}-{提出番号}`（例 "221-参法-16"）。shared の Bill.id と同じ形。 */
  id: string;
  session: number;
  kind: BillKind;
  number?: number;
  title: string;
  category: string;
  sourceUrl: string;
  /** 「提出日」の ISO。参法なら参議院が受理した日。 */
  submittedOn?: string;
  /** 「発議者」欄の原文（例「打越さく良君 外9名」）。内閣提出などは欄が無い。 */
  proposerText?: string;
  /** 発議者欄に氏名が載っている人。筆頭だけで、委員会発議なら空。 */
  proposers: string[];
  /** 委員会発議の参法の「提出者」欄の原文（例「厚生労働委員長」）。個人の氏名ではないので名寄せしない。 */
  submitterText?: string;
  /** 「提出者区分」欄の原文（「議員発議」「委員会発議」）。閣法などは欄が無い。 */
  submitterKind?: string;
  /** 日付が最新の経過ブロックの「段階名 議決の原文」（例「参議院本会議 可決」「参議院 ○○委員会 未了」「公布（法律第13号）」）。 */
  status?: string;
  /** 参議院本会議の議決（原文）と、採決方法欄がリンクする投票結果ページの id。未議決は含めない。 */
  plenary: { decision: string; rollCallId?: string }[];
}

/** 参議院本会議での議決 1 つ。matchBillResults の入力。 */
export interface BillDecision {
  title: string;
  /** 議決の原文（可決・否決・修正議決・同意・是認 など）。言い換えない。 */
  decision: string;
  /** 議案ページがリンクする投票結果ページの id（例 221-0331-v009）。 */
  rollCallId?: string;
  /** 議案詳細ページ。 */
  sourceUrl: string;
}

/** 審議結果と突合できなかった採決（`data/unmatched-bills.json`）。人事・決議など議案情報に載らない採決は正常にここへ来る。 */
export interface UnmatchedBill {
  rollCallId: string;
  title: string;
  sourceUrl: string;
}

export class BillParseError extends Error {
  constructor(message: string, readonly sourceUrl: string) {
    super(`${message} (${sourceUrl})`);
    this.name = "BillParseError";
  }
}

/** gian.htm（UTF-8）はカテゴリごとに table.list_c[summary="○○一覧"] が並び、件名が meisai/mNNN.htm にリンクする（2026-08-22 確認）。 */
export function parseBillList(html: string, sourceUrl: string): BillListItem[] {
  const out: BillListItem[] = [];
  for (const table of parse(html).querySelectorAll("table.list_c")) {
    const category = (table.getAttribute("summary") ?? "").replace(/一覧$/, "").trim();
    for (const a of table.querySelectorAll("td a[href]")) {
      const href = a.getAttribute("href") ?? "";
      if (!/meisai\/m\d+\.htm$/i.test(href)) continue;
      out.push({ href: new URL(href, sourceUrl).href, title: squash(a.text), category });
    }
  }
  if (out.length === 0) throw new BillParseError("議案の一覧（table.list_c 内の meisai/ へのリンク）が0件です", sourceUrl);
  return out;
}

/**
 * meisai/mNNN.htm は table[summary] ごとに th と td が並ぶ（2026-08-22 確認）。未議決の議決欄は &nbsp;。
 * 発議者欄は「筆頭者君 外N名」で、外N名の氏名はこのページにも提出法律案 PDF にも載らない。
 * 委員会発議の参法は発議者欄が無く、「提出者」欄に委員長名が載る（#64）。
 * plenary を参院の議決に限るのは、参院の採決に紐づけるため。人事案件は 1 つの議決を委員ごとに分けて採決することがあり、採決方法の行が並ぶ。
 */
export function parseBill(html: string, sourceUrl: string): Bill {
  const root = parse(html);
  const cell = (header: string) => squash(cellAfter(root, header) ?? "");
  const title = cell("件名");
  if (!title) throw new BillParseError("件名が取得できません", sourceUrl);
  const category = cell("種別");
  const session = Number(cell("提出回次").replace(/\D/g, ""));
  if (!session) throw new BillParseError("提出回次が取得できません", sourceUrl);
  const numberText = cell("提出番号");
  const number = /^\d+$/.test(numberText) ? Number(numberText) : undefined;
  const kind = billKind(category);
  const submittedOn = warekiToIso(cell("提出日"));
  const proposerText = cell("発議者") || undefined;
  const submitterText = cell("提出者") || undefined;
  const submitterKind = cell("提出者区分") || undefined;
  const status = statusOf(root, sourceUrl);
  const plenary: Bill["plenary"] = [];
  for (const table of root.querySelectorAll('table[summary="参議院本会議経過情報"]')) {
    const decision = resultCell(table, ["議決"], sourceUrl);
    if (!decision) continue;
    const rollCallIds = rowsOf(table, "採決方法").flatMap((tr) => tr.querySelector("a[href]")?.getAttribute("href")?.match(/\/(\d+-\d{4}-v\d+)\.htm$/i)?.[1] ?? []);
    plenary.push(...(rollCallIds.length > 0 ? rollCallIds.map((rollCallId) => ({ decision, rollCallId })) : [{ decision }]));
  }
  return {
    id: `${session}-${kind}-${number ?? numberText}`, session, kind, ...(number !== undefined ? { number } : {}),
    title, category, sourceUrl, ...(submittedOn ? { submittedOn } : {}), ...(proposerText ? { proposerText } : {}),
    proposers: parseProposers(proposerText ?? ""), ...(submitterText ? { submitterText } : {}), ...(submitterKind ? { submitterKind } : {}),
    ...(status ? { status } : {}), plenary,
  };
}

/** 発議者の氏名が無い参法（委員会発議）。timeline の bill 行にならないので、cli が件数をログに出す（黙って落とさない）。 */
export function committeeBills(bills: readonly Bill[]): Bill[] {
  return bills.filter((b) => b.kind === "参法" && b.proposers.length === 0);
}

/** 種別の原文（例「法律案（参法）」「人事案件」）。括弧の中、次に含まれる語で決め、どれでもなければ その他。 */
function billKind(category: string): BillKind {
  const inner = category.match(/（([^（）]+)）/)?.[1];
  if (inner === "内閣提出") return "閣法";
  if (inner === "衆法" || inner === "参法") return inner;
  for (const k of ["予算", "条約", "承認", "決議"] as const) if (category.includes(k)) return k;
  return "その他";
}

/** 「打越さく良君 外9名」→ ["打越さく良"]。外N名が誰かは公表されていないので推測しない。 */
export function parseProposers(text: string): string[] {
  return squash(text)
    .split(/\s+/)
    .filter((t) => t && !/^外\d+名$/.test(t))
    .map((t) => t.replace(/君$/, ""))
    .filter(Boolean);
}

/** 委員会の結果の欄の名前。第221回のページは 2026-09 から「議決」、第220回までは「議決・継続結果」（2026-12-31 確認）。 */
const COMMITTEE_RESULT = ["議決・継続結果", "議決"];

/** 欄はあって空なら ""（未議決）。欄そのものが無ければ、名前が変わって読めていないので止める。 */
function resultCell(table: HTMLElement, headers: readonly string[], sourceUrl: string): string {
  const text = headers.map((h) => cellAfter(table, h)).find((t) => t !== undefined);
  if (text === undefined) throw new BillParseError(`${table.getAttribute("summary")}に「${headers.join("」「")}」の欄がありません`, sourceUrl);
  return squash(text);
}

/** 同じ日付なら後に並ぶブロック（より後の段階）を採る。 */
function statusOf(root: HTMLElement, sourceUrl: string): string | undefined {
  const stages: { label: string; date: string; text: string }[] = [];
  const add = (label: string, date: string | undefined, text: string) => { if (date && text) stages.push({ label, date, text }); };
  for (const house of ["参議院", "衆議院"]) {
    for (const table of root.querySelectorAll(`table[summary="${house}委員会等経過情報"]`)) {
      const committee = squash(cellAfter(table, "付託委員会等") ?? "");
      const date = warekiToIso(cellAfter(table, "議決日") ?? "") ?? warekiToIso(cellAfter(table, "本付託日") ?? "");
      add(`${house} ${committee}`.trim(), date, resultCell(table, COMMITTEE_RESULT, sourceUrl));
    }
    for (const table of root.querySelectorAll(`table[summary="${house}本会議経過情報"]`)) {
      add(`${house}本会議`, warekiToIso(cellAfter(table, "議決日") ?? ""), resultCell(table, ["議決"], sourceUrl));
    }
  }
  for (const table of root.querySelectorAll('table[summary="その他の情報"]')) {
    const lawNumber = squash(cellAfter(table, "法律番号") ?? "");
    add("公布", warekiToIso(cellAfter(table, "公布年月日") ?? ""), lawNumber ? `（法律第${lawNumber}号）` : "");
  }
  if (!stages.length) return undefined;
  const latest = stages.reduce((a, b) => (b.date >= a.date ? b : a));
  return latest.label === "公布" ? `公布${latest.text}` : `${latest.label} ${latest.text}`;
}

/** 議案ページは審議が進むと書き換わる（未議決→可決）ので、投票結果ページと違ってディスクキャッシュを読まない。 */
export async function fetchBills(session: number, pick: (items: BillListItem[]) => BillListItem[] = (items) => items): Promise<Bill[]> {
  const listUrl = billListUrl(session);
  const items = parseBillList(await fetchText(listUrl, "utf-8", { noCache: true, session }), listUrl);
  const out: Bill[] = [];
  for (const item of pick(items)) out.push(parseBill(await fetchText(item.href, "utf-8", { noCache: true, session }), item.href));
  return out;
}

export function toBillDecisions(bills: readonly Bill[]): BillDecision[] {
  return bills.flatMap((bill) => bill.plenary.map((p) => ({ title: bill.title, ...p, sourceUrl: bill.sourceUrl })));
}

/**
 * 投票結果ページの案件名から、先頭の「日程第９」と末尾の「（内閣提出、衆議院送付）」「（○○君外３名発議）」を除く。
 * 件名の一部の括弧（「（第１号）」「第五十条（ａ）」）は提出・送付・発議の語を含まないので残る。
 */
export function normalizeTitle(title: string): string {
  return squash(title)
    .replace(/^日程第[0-9０-９]+\s*/, "")
    .replace(/（[^（）]*(提出|送付|発議)[^（）]*）$/, "")
    .trim();
}

/** 議案ページが指す投票結果ページの id を先に使う。案件名の表記に依らないので、正規化した案件名の一致より確か。 */
export function matchBillResults(
  rollCalls: readonly RollCall[],
  decisions: readonly BillDecision[],
): { results: Map<string, { decision: string; billUrl?: string }>; unmatched: UnmatchedBill[] } {
  const byId = new Map<string, BillDecision[]>();
  const byTitle = new Map<string, BillDecision[]>();
  for (const d of decisions) {
    if (d.rollCallId) push(byId, d.rollCallId, d);
    push(byTitle, normalizeTitle(d.title), d);
  }
  const results = new Map<string, { decision: string; billUrl?: string }>();
  const unmatched: UnmatchedBill[] = [];
  for (const rc of rollCalls) {
    const found = [byId.get(rc.id), byTitle.get(normalizeTitle(rc.title))].find(unanimous);
    if (found) results.set(rc.id, { decision: found[0].decision, ...(samePage(found) ? { billUrl: found[0].sourceUrl } : {}) });
    else unmatched.push({ rollCallId: rc.id, title: rc.title, sourceUrl: rc.sourceUrl });
  }
  return { results, unmatched };
}

/** 候補の議決が割れていれば使わない。どれかを選ぶのは推測になる。 */
function unanimous(cands: BillDecision[] | undefined): cands is BillDecision[] {
  return cands !== undefined && cands.every((c) => c.decision === cands[0].decision);
}

/** 議決の語が同じでも、同じ件名の別の議案なら議案ページは決まらない。 */
function samePage(cands: BillDecision[]): boolean {
  return cands.every((c) => c.sourceUrl === cands[0].sourceUrl);
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function rowsOf(scope: HTMLElement, header: string): HTMLElement[] {
  return scope.querySelectorAll("tr").filter((tr) => squash(tr.querySelector("th")?.text ?? "") === header);
}

/** 「提出回次 / 提出番号」のように 1 行に th と td が 2 組並ぶので、行ではなく th の後ろの td を読む。 */
function cellAfter(scope: HTMLElement, header: string): string | undefined {
  const th = scope.querySelectorAll("th").find((el) => squash(el.text) === header);
  let next = th?.nextElementSibling;
  while (next && next.tagName !== "TD") next = next.nextElementSibling;
  return next?.text;
}

/** 空欄は &nbsp; で書かれている。 */
function squash(s: string): string {
  return s.replace(/[\s\u00a0　]+/g, " ").trim();
}
