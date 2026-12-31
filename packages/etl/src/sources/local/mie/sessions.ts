import { parse, type HTMLElement } from "node-html-parser";
import { cleanText, MIE_ORIGIN, resolveMieUrl, warekiYear } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

/**
 * 三重県議会「議案審議結果一覧」（#203）。1 ページに全会期が並ぶ:
 *   h2「令和８年定例会」→ 議決日ごとの審議結果ページの ul → h3「議員別の賛否等の状況」→ 月別の賛否 PDF の ul。
 * 通年議会で年 1 会期が基本だが、「第２回定例会」「第１回定例会」と分かれる年（令和5年）、臨時会のある年（平成21年）もある。
 * 賛否 PDF の無い会期（平成19年以前）は公表されていないので載せない（推定しない）。
 */
export const SESSION_INDEX_URL = `${MIE_ORIGIN}/KENGIKAI/07976009017.htm`;

const SESSION_HEADING = /^(令和|平成)([０-９0-9]+|元)年(?:第([０-９0-9]+)回)?(定例会|臨時会)/;
const PDF_LABEL = /^(令和|平成)([０-９0-9]+|元)年([０-９0-9]+)月$/;
const PDF_HEADING = "議員別の賛否等の状況";

export interface SessionPdfLink {
  /** リンク文言の原文（「令和８年１月」） */
  label: string;
  month: number;
  url: string;
}

export interface MieSession {
  /** 和暦ベースの一意な id（r08 / r05-2 / h21-1-rinji） */
  sessionId: string;
  /** h2 の原文（「令和８年定例会」） */
  sessionLabel: string;
  year: number;
  /** 月別の賛否 PDF（ページの並び順＝月の昇順） */
  pdfs: SessionPdfLink[];
}

const fullWidthNumber = (s: string): number => Number(s.normalize("NFKC"));

/**
 * 令和8年定例会 → r08、令和5年第2回定例会 → r05-2、平成21年第1回臨時会 → h21-1-rinji。
 * 第1回定例会は、回の無い定例会と同じ id にする。改選の年に「定例会」が「第１回定例会」へ改名されても、公開済みの会期と採決の id を変えないため。
 * 西暦にしないのは、平成31年と令和元年がどちらも 2019 年で一意にならないため。
 */
function sessionIdOf([, era, eraYear, nth, kind]: RegExpMatchArray): string {
  const n = eraYear === "元" ? 1 : fullWidthNumber(eraYear);
  return `${era === "令和" ? "r" : "h"}${String(n).padStart(2, "0")}`
    + (nth && !(kind === "定例会" && fullWidthNumber(nth) === 1) ? `-${fullWidthNumber(nth)}` : "")
    + (kind === "臨時会" ? "-rinji" : "");
}

/** 会期名の突き合わせに使う形。全角・半角と空白を寄せ、「第1回定例会」は「定例会」と同じにする（`sessionIdOf` と同じ理由）。 */
export const sessionNameKey = (name: string): string => name.normalize("NFKC").replace(/\s/g, "").replace(/年第1回定例会/, "年定例会");

/**
 * h2 の次から次の h2 までにある「議員別の賛否等の状況」直後の ul。節が無ければ undefined（平成19年以前）。
 * 見出しの後にリンクが 1 本も無ければ "empty"（年が替わって欄だけが先にできた）。
 */
function voteListOf(h2: HTMLElement, label: string): HTMLElement | "empty" | undefined {
  for (let el = h2.nextElementSibling; el && el.tagName !== "H2"; el = el.nextElementSibling) {
    if (el.tagName !== "H3" || cleanText(el.text) !== PDF_HEADING) continue;
    const rest: HTMLElement[] = [];
    for (let next = el.nextElementSibling; next && next.tagName !== "H2"; next = next.nextElementSibling) rest.push(next);
    if (!rest.some((e) => e.tagName === "A" || e.querySelector("a"))) return "empty";
    const [ul] = rest;
    if (ul.tagName !== "UL") throw new Error(`${label}: no list after ${PDF_HEADING}`);
    return ul;
  }
  return undefined;
}

function pdfLinksOf(list: HTMLElement, label: string, year: number, baseUrl: string): SessionPdfLink[] {
  const pdfs: SessionPdfLink[] = [];
  for (const a of list.querySelectorAll("a")) {
    const text = cleanText(a.text);
    const url = resolveMieUrl(a.getAttribute("href") ?? "", baseUrl);
    if (!/\.pdf$/i.test(url)) throw new Error(`${label}: 賛否 link "${text}" is not a PDF (${url})`);
    const m = text.match(PDF_LABEL);
    if (!m) throw new Error(`${label}: 賛否 link "${text}" is not 令和N年M月`);
    if (warekiYear(m[1], m[2]) !== year) throw new Error(`${label}: 賛否 link "${text}" is not in ${year}`);
    const month = fullWidthNumber(m[3]);
    if (month < 1 || month > 12) throw new Error(`${label}: bad month in "${text}"`);
    if (pdfs.some((p) => p.month === month)) throw new Error(`${label}: duplicate month in "${text}"`);
    pdfs.push({ label: text, month, url });
  }
  if (pdfs.length === 0) throw new Error(`${label}: ${PDF_HEADING} has no links`);
  return pdfs;
}

/**
 * 会期 index → 賛否 PDF のある会期（新しい順）。見出し・リンクの形が崩れていれば例外（黙って読まない）。
 * `tally` を渡すと、落とした見出しも理由つきで母数に残る（#895）。
 */
export function parseSessionIndex(html: string, baseUrl: string, tally?: SessionTally): MieSession[] {
  const out: MieSession[] = [];
  const seen = new Set<string>();
  for (const h2 of parse(html).querySelectorAll("h2")) {
    const label = cleanText(h2.text);
    const m = label.match(SESSION_HEADING);
    if (!m) { tally?.drop(label, "not-a-session"); continue; }
    const year = warekiYear(m[1], m[2]);
    const sessionId = sessionIdOf(m);
    if (seen.has(sessionId)) throw new Error(`${baseUrl}: duplicate session ${sessionId} (${label})`);
    seen.add(sessionId);
    const list = voteListOf(h2, label);
    // 票の載った会期より古い欄が空なら、まだ公表していないのではなく読めなくなっている
    if (list === "empty" && out.length > 0) throw new Error(`${label}: ${PDF_HEADING} has no links`);
    if (!list || list === "empty") { tally?.drop(label, "no-vote-link"); continue; }
    out.push({ sessionId, sessionLabel: label, year, pdfs: pdfLinksOf(list, label, year, baseUrl) });
    tally?.take();
  }
  if (out.length === 0) throw new Error(`${baseUrl}: no sessions with 賛否 PDF found`);
  for (let i = 1; i < out.length; i++) {
    if (out[i - 1].year < out[i].year) throw new Error(`${baseUrl}: sessions not in descending year order at ${out[i].sessionLabel}`);
  }
  return out;
}
