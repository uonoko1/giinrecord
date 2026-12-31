import { parse, type HTMLElement } from "node-html-parser";
import { cleanText, MIYAGI_ORIGIN, resolveMiyagiUrl } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

/**
 * 宮城県議会「過去の本会議情報」（Issue #157）。会期ごとの h2 の下の ul に「各議員の表決状況」へのリンクが高々 1 本ある。
 * slug は hyoketu080318 / hyouketsu070314 / hyouketu-271005 / hyo-ketu378 / 030705 と揺れるので頼らず、
 * 見出しの形とリンク文言で読む。
 */
export const sessionIndexUrl = `${MIYAGI_ORIGIN}/site/kengikai/kakohonkaigi.html`;

export interface SessionLink {
  /** 通算回次（「第398回」→ "398"）。議会内で一意 */
  sessionId: string;
  /** 見出しの原文（「令和7年11月定例会（第398回）」） */
  sessionLabel: string;
  /** 2013-10 以降は「各議員の表決状況」ページ、それより前は表決 PDF への直リンク。2008 年以前は表決状況の公開もリンクも無く、載せない */
  url: string;
  kind: "page" | "pdf";
}

/**
 * 和暦の最初の年は `1年` ではなく `元年` と書かれる。開き括弧だけ ASCII の `(` で閉じ括弧は全角の見出しが原文にある
 * （`平成28年9月定例会(第357回）`）。#871 の実測では、この 2 つで 7 本が黙って落ちていた。
 * `sessionLabel` は括弧を揃えず原文のまま返す。
 */
const SESSION_LABEL = /^(令和|平成)(\d+|元)年\d+月(定例会|臨時会)[（(]第(\d+)回[）)]$/;

/** 見出しの下のリンクの一覧。次の見出しまでリンクが 1 本も無ければ undefined（欄だけが先にできた） */
function linkListOf(h2: HTMLElement, label: string): HTMLElement | undefined {
  const list = h2.nextElementSibling;
  if (list?.tagName === "UL") return list;
  for (let el = list; el && el.tagName !== "H2"; el = el.nextElementSibling) {
    if (el.tagName === "A" || el.querySelector("a")) throw new Error(`${label}: no link list after heading`);
  }
  return undefined;
}

function voteLinkKind(url: string): SessionLink["kind"] | undefined {
  if (/\.pdf$/i.test(url)) return "pdf";
  if (/\/(site|soshiki)\/kengikai\/[A-Za-z0-9_-]+\.html$/.test(url)) return "page";
  return undefined;
}

/**
 * 会期 index → 新しい順の会期リンク。見出しの形・リンクの規則性が崩れていれば例外（別のページを黙って読まない）。
 * `tally` には見た候補・採った数・落とした理由が入る（#895）。
 */
export function parseSessionIndex(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const out: SessionLink[] = [];
  const seen = new Set<string>();
  for (const h2 of parse(html).querySelectorAll("h2")) {
    const label = cleanText(h2.text);
    const m = label.match(SESSION_LABEL);
    if (!m) { tally?.drop(label, "not-a-session"); continue; }
    const links = (linkListOf(h2, label)?.querySelectorAll("a") ?? []).filter((a) => cleanText(a.text).startsWith("各議員の表決状況"));
    if (links.length > 1) throw new Error(`${label}: expected at most one 各議員の表決状況 link, got ${links.length}`);
    const sessionId = m[4];
    if (seen.has(sessionId)) throw new Error(`duplicate session ${sessionId}`);
    seen.add(sessionId);
    if (links.length === 0) { tally?.drop(label, "no-vote-link"); continue; }
    const url = resolveMiyagiUrl(links[0].getAttribute("href") ?? "", baseUrl);
    const kind = voteLinkKind(url);
    if (!kind) throw new Error(`${label}: unexpected 表決状況 URL ${url}`);
    out.push({ sessionId, sessionLabel: label, url, kind });
    tally?.take();
  }
  if (out.length === 0) throw new Error("no 各議員の表決状況 links found in session index");
  for (let i = 1; i < out.length; i++) {
    if (Number(out[i - 1].sessionId) <= Number(out[i].sessionId)) throw new Error(`session index not in descending order at ${out[i].sessionId}`);
  }
  return out;
}

/** 会期ページ（各議員の表決状況）→ 見出しと表決 PDF の URL。まだ 1 本も載っていなければ pdfUrl は無い。2 本以上なら例外。 */
export function parseSessionPage(html: string, baseUrl: string): { title: string; pdfUrl?: string } {
  const root = parse(html);
  const contents = root.querySelector("#tmp_contents") ?? root;
  const title = cleanText(contents.querySelector("h1")?.text ?? "");
  const pdfs = contents.querySelectorAll("a").map((a) => a.getAttribute("href") ?? "").filter((h) => /\.pdf$/i.test(h));
  if (pdfs.length === 0 && title.startsWith("各議員の表決状況")) return { title };
  if (pdfs.length !== 1) throw new Error(`${baseUrl}: expected exactly one PDF link, got ${pdfs.length}`);
  return { title, pdfUrl: resolveMiyagiUrl(pdfs[0], baseUrl) };
}
