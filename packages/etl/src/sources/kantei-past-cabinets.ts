import { parse, type HTMLElement } from "node-html-parser";
import type { CabinetRoleEntry } from "@seiji-kiroku/shared";
import { fetchText } from "../fetch.ts";
import type { CabinetPostKind } from "./kantei-cabinet.ts";

/**
 * 首相官邸「歴代内閣」の閣僚等名簿（#1141）。第1代〜第105代で 1 代 1 ページ。
 *
 * 現職の名簿（`kantei-cabinet.ts`）と違い、所属院の欄が無く、ふりがなは第96代からしか無い。
 * 改造があると 1 ページに内閣が複数並ぶ。副大臣・大臣政務官の名簿も第96代からで、それより前は
 * 「0 人」ではなく「載っていない」。`lists` に在る名簿だけを数え、この 2 つを区別する。
 */
export const FIRST_CABINET = 1;
const BASE = "https://www.kantei.go.jp/jp/rekidainaikaku";
export const pastCabinetPageUrl = (cabinet: number): string => `${BASE}/${String(cabinet).padStart(3, "0")}.html`;
export const PAST_CABINET_INDEX_URL = `${BASE}/index.html`;

/** 補佐官は議員ページの「役職」に出さない（現職の名簿と同じ範囲）。件数だけ数える。 */
export type PastListKind = CabinetPostKind | "内閣総理大臣補佐官";
const LIST_KINDS: readonly [suffix: string, kind: PastListKind][] = [
  ["内閣総理大臣補佐官名簿", "内閣総理大臣補佐官"],
  ["大臣政務官名簿", "大臣政務官"],
  ["副大臣名簿", "副大臣"],
  ["閣僚名簿", "閣僚等"],
];

export interface PastPost {
  /** 役職名の原文。期間だけの行は `periodText` に分ける。 */
  roles: string[];
  /** 本人の在任期間の原文（例「令和４年８月１０日～令和４年１１月１１日」）。書かれている行だけ。 */
  periodText?: string;
  /** 氏名の原文。氏名が画像で漢字が取れない行には無い。 */
  name?: string;
  /** 第96代からの名簿に在る。 */
  kana?: string;
}

export interface PastList { kind: PastListKind; posts: PastPost[] }

export interface PastCabinetTerm {
  cabinet: number;
  /** 見出しの原文（例「第2次岸田内閣 改造内閣」）。 */
  name: string;
  /** 例「令和4年8月10日発足」「平成13年4月26日成立」。 */
  startText: string;
  /** 例「令和5年8月4日現在」。名簿がいつの断面か。書かれていない内閣もある。 */
  asOfText?: string;
  sourceUrl: string;
  lists: PastList[];
}

export class PastCabinetParseError extends Error {
  override name = "PastCabinetParseError";
}

const ERA_BASE: Readonly<Record<string, number>> = { 明治: 1867, 大正: 1911, 昭和: 1925, 平成: 1988, 令和: 2018 };
const DATE = String.raw`(明治|大正|昭和|平成|令和)(元|\d+)年(\d{1,2})月(\d{1,2})日`;
const PERIOD = new RegExp(`^(?:${DATE})?~(?:${DATE})?$`);

/** 最初に現れる和暦の日付を ISO に。無ければ undefined。 */
export function japaneseDate(text: string): string | undefined {
  const m = new RegExp(DATE).exec(squash(text));
  if (!m) return undefined;
  const year = ERA_BASE[m[1]] + (m[2] === "元" ? 1 : Number(m[2]));
  return `${year}-${m[3].padStart(2, "0")}-${m[4].padStart(2, "0")}`;
}

/**
 * その役職に在ったと名簿から言える日。timeline の日付と在職の確認に使う。
 *
 * 本人の期間が書いてあればその日付、無ければ名簿の「現在」の日、それも無ければ内閣の発足日。
 * 発足日を先に使わないのは、途中で交代した人が日付なしで載るため
 * （平成24年12月26日発足・平成26年8月18日現在の名簿の副大臣は、多くが平成25年9月の交代後の人）。
 */
export function pastRoleDate(e: { startText: string; asOfText?: string; periodText?: string }): string | undefined {
  return [e.periodText, e.asOfText, e.startText].map((t) => (t === undefined ? undefined : japaneseDate(t))).find((d) => d !== undefined);
}

const PAST_SOURCE = /^https:\/\/www\.kantei\.go\.jp\/jp\/rekidainaikaku\/(\d{3})\.html$/;
/** いまの内閣の名簿。退任した人の行だけが `past` を持ち、必ず在任期間が書いてある。 */
const CURRENT_SOURCE = /^https:\/\/www\.kantei\.go\.jp\/jp\/(\d+)\/meibo\/(?:index|fukudaijin|seimukan)\.html$/;

/** 終わった内閣の行（`past` を持つ行）の不変条件。現職の行には何も言わない。`validateDataset` が使う。 */
export function pastRoleViolations(e: CabinetRoleEntry): string[] {
  if (e.past === undefined) return [];
  const v: string[] = [];
  const source = PAST_SOURCE.exec(e.sourceUrl) ?? (e.past.periodText ? CURRENT_SOURCE.exec(e.sourceUrl) : null);
  if (Number(source?.[1]) !== e.cabinet) v.push(`past cabinetRole sourceUrl must be rekidainaikaku/{代}.html (or meibo/ with periodText) of cabinet ${e.cabinet}, got ${e.sourceUrl}`);
  if (e.past.cabinetName === "") v.push("past cabinetRole cabinetName must not be empty");
  // 日付は原文のどれかから出ていなければならない（作った日付を混ぜない）。
  const date = pastRoleDate({ startText: e.effectiveDateText, ...e.past });
  if (date !== e.date) v.push(`past cabinetRole date ${e.date} is not the date written in the 名簿 (${date})`);
  return v;
}

/** 1 ページを内閣（改造ごと）に分けて読む純粋関数。知らない形は黙って飛ばさず例外にする。 */
export function parsePastCabinetPage(html: string, cabinet: number): PastCabinetTerm[] {
  const sourceUrl = pastCabinetPageUrl(cabinet);
  const fail = (why: string): never => { throw new PastCabinetParseError(`${sourceUrl}: ${why}`); };
  const root = parse(html);
  if (tidy(root.querySelector("p.generation")?.text ?? "") !== `第${cabinet}代`) fail("ページの「第N代」が URL と違います");

  const terms: PastCabinetTerm[] = [];
  for (const h2 of root.querySelectorAll('h2[id^="link"]')) {
    const name = tidy(h2.text);
    const section = h2.closest("section") ?? fail(`${name}: section がありません`);
    const [startText, asOfText] = tidy(section.querySelector("p.module-text--note")?.text ?? "").split(" ");
    if (!startText || japaneseDate(startText) === undefined) fail(`${name}: 発足日がありません`);
    if (asOfText !== undefined && !/現在$/.test(asOfText)) fail(`${name}: 日付の欄が読めません（${asOfText}）`);
    const lists = section.querySelectorAll(".module-accordion__item").map((item): PastList => {
      const title = tidy(item.querySelector("button")?.childNodes[0]?.text ?? "");
      const kind = LIST_KINDS.find(([suffix]) => title.endsWith(suffix))?.[1] ?? fail(`知らない名簿です（${title}）`);
      const rows = item.querySelectorAll("tbody tr").filter((tr) => tr.querySelector('th[scope="row"]') !== null);
      return { kind, posts: rows.map((tr) => parseRow(tr, fail)) };
    });
    if (!lists.some((l) => l.kind === "閣僚等" && l.posts.length > 0)) fail(`${name}: 閣僚名簿が空です`);
    terms.push({ cabinet, name, startText, ...(asOfText ? { asOfText } : {}), sourceUrl, lists });
  }
  if (terms.length === 0) fail("内閣の見出しが 1 つもありません");
  return terms;
}

function parseRow(tr: HTMLElement, fail: (why: string) => never): PastPost {
  const th = tr.querySelector('th[scope="row"]')!;
  const td = tr.querySelector("td") ?? fail("氏名の欄が無い行があります");
  const items = th.querySelectorAll("li");
  const cells = joinBrokenParens((items.length > 0 ? items : [th]).map((el) => tidy(el.text)).filter((s) => s !== ""));
  const periodText = cells.find(isPeriod);
  // 役職名と括弧の間の改行は紙面の都合なので詰める。括弧の中の区切りは残す。
  const roles = cells.filter((c) => !isPeriod(c)).map((c) => c.replace(/ (?=[（〔［])/g, ""));
  if (roles.length === 0) fail("役職名が空の行があります");
  if (cells.length - roles.length > 1) fail(`期間が 2 つ以上ある行があります（${roles[0]}）`);

  // 氏名の前後の「※」「＊」「(兼)」などは備考の記号。ふりがなだけが「（ひらがな）」で入る。
  const raw = tidy(td.text);
  const kana = /[（(]([ぁ-ゖー\s]+)[）)]/.exec(raw)?.[1].trim();
  // 外字は画像で、alt は漢字のことも、かなだけのこともある。画像が在れば残りの文字は氏名の一部かもしれないので使わない。
  const alt = td.querySelector("img")?.getAttribute("alt");
  const name = alt === undefined ? raw.replace(/^[※▲\s]+/, "").replace(/[（(＊*※▲].*$/, "").trim()
    : /\p{Script=Han}/u.test(alt) ? tidy(alt) : "";
  if (name === "" && kana === undefined) fail(`氏名もふりがなも読めない行があります（${roles[0]}）`);
  return { roles, ...(periodText ? { periodText } : {}), ...(name ? { name } : {}), ...(kana ? { kana } : {}) };
}

/** 「内閣府特命担当大臣」「（少子化対策」「宇宙政策）」のように括弧の途中で割れた項目を 1 つに戻す。 */
function joinBrokenParens(items: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (last === undefined) out.push(item);
    else if (openParens(last) > 0) out[out.length - 1] = `${last} ${item}`;
    else if (/^[（(]/.test(item) && !isPeriod(item)) out[out.length - 1] = last + item;
    else out.push(item);
  }
  return out;
}
const openParens = (s: string): number => (s.match(/[（(〔]/g)?.length ?? 0) - (s.match(/[）)〕]/g)?.length ?? 0);

export const isPeriod = (s: string): boolean => PERIOD.test(squash(s));
/** 数字の全角・空白・波線の字形を寄せた、照合用の形。 */
const squash = (s: string): string => s.normalize("NFKC").replace(/\s+/g, "").replace(/[〜～]/g, "~");
const tidy = (s: string): string => s.replace(/[\s　]+/g, " ").trim();

/**
 * 全代を 1 回ずつ取る。日次の ETL からは呼ばない（`cabinet-history-cli.ts`）。
 * 終わった内閣のページはディスクキャッシュから読む。最後の代だけは改造で書き換わるので毎回取る。
 */
export async function fetchPastCabinets(last: number): Promise<PastCabinetTerm[]> {
  const terms: PastCabinetTerm[] = [];
  for (let n = FIRST_CABINET; n <= last; n++) {
    const html = await fetchText(pastCabinetPageUrl(n), "utf-8", { noCache: n === last });
    terms.push(...parsePastCabinetPage(html, n));
  }
  return terms;
}
