import { parse } from "node-html-parser";
import { cleanText, resolveShigaUrl, warekiYear } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

/**
 * 滋賀県議会の会期 index（Issue #741）。3 段:
 *   1. 年の一覧 `/voices/g07_Congress.asp?YMSel=9999` → `Y1={年}`
 *   2. 年ページ → `<h2>平成２４年　１１月定例会</h2>` と直後の `<ul>` の `../g07_gian_sanpi.asp?KaigiID=148`
 *      （KaigiID は飛ぶので組み立てない。#670）
 *   3. 会期ページ → 賛否 PDF のリンク（1 会期に複数本ある）
 *
 * 年ページは 2 通りある（実測 #741）。`Tmode` 無しは年度（4月〜翌3月）、`Tmode=0` は暦年で、
 * 片方だけでは会期が落ちる（2012 年: 無し 1 会期 / `Tmode=0` 6 会期。2014 年: 6 / 1）。
 * 両方読んで KaigiID の和を取ると 81 会期・147 本になり、#680 が数えた本数と一致する。
 *
 * 平成26年度からは「定例会議」「招集会議」という呼び方もある。「定例会」とは別の表記なので
 * ラベルは h2 の原文（全角のまま）で残し、`-rinji` は「定例」で始まらない会期に付ける（鳥取・奈良・高知と同じ規則）。
 */

export interface SessionLink {
  /** 議会内で一意: 西暦-月（「2012-11」。臨時会・招集会議は「-rinji」付き） */
  sessionId: string;
  /** 年ページの h2 の原文（「平成２４年　１１月定例会」） */
  sessionLabel: string;
  year: number;
  month: number;
  kaigiUrl: string;
  kaigiId: number;
}

export interface PdfLink {
  /** リンク文言の原文（「賛否状況（8月10日）」） */
  text: string;
  url: string;
}

/** 年の一覧ページの `Y1={年}` を拾う（昇順・重複なし）。 */
export function parseYearIndex(html: string): number[] {
  const years = new Set<number>();
  for (const a of parse(html).querySelectorAll("a")) {
    const m = (a.getAttribute("href") ?? "").match(/[?&]Y1=(\d{4})\b/);
    if (m) years.add(Number(m[1]));
  }
  if (years.size === 0) throw new Error("年の一覧に Y1= のリンクが 1 つも無い");
  return [...years].sort((a, b) => a - b);
}

const SESSION_HEADING = /^(令和|平成|昭和)\s*([０-９0-9]+|元)年\s*([０-９0-9]+)月\s*(.+)$/;

/**
 * 年ページ → 賛否状況のリンクがある会期。リンクの無い会期（会期中、または賛否を公表していない
 * 古い会期）は返さない。公表されていない事実を作らないが、落としたことは `tally` の母数に残す（#895）。
 * 会期のメニューは文書順で h2 の次に現れる `<ul>`。
 */
export function parseYearPage(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const root = parse(html);
  const out: SessionLink[] = [];
  const nodes = root.querySelectorAll("h2, ul");
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].tagName !== "H2") continue;
    const heading = cleanText(nodes[i].text);
    const m = heading.match(SESSION_HEADING);
    if (!m) { tally?.drop(heading, "not-a-session"); continue; }
    const ul = nodes[i + 1]?.tagName === "UL" ? nodes[i + 1] : undefined;
    const link = ul?.querySelectorAll("a").find((a) => /g07_gian_sanpi\.asp\?KaigiID=\d+/.test(a.getAttribute("href") ?? ""));
    if (!link) { tally?.drop(heading, "no-vote-link"); continue; }
    const href = link.getAttribute("href")!;
    const kaigiId = Number(href.match(/KaigiID=(\d+)/)![1]);
    const year = warekiYear(m[1], m[2]);
    const month = Number(m[3].normalize("NFKC"));
    if (month < 1 || month > 12) throw new Error(`${baseUrl} ${heading}: bad month`);
    const sessionId = `${year}-${String(month).padStart(2, "0")}${m[4].startsWith("定例") ? "" : "-rinji"}`;
    out.push({ sessionId, sessionLabel: heading, year, month, kaigiId, kaigiUrl: resolveShigaUrl(href, baseUrl) });
    tally?.take();
  }
  return out;
}

/** 会期の賛否ページ → 賛否 PDF のリンク（ページの並び順のまま。無ければ空）。 */
export function parseSanpiPage(html: string, baseUrl: string): PdfLink[] {
  const root = parse(html);
  const out: PdfLink[] = [];
  const seen = new Set<string>();
  for (const a of root.querySelectorAll("a")) {
    const href = (a.getAttribute("href") ?? "").trim();
    if (!/GikaiDoc\/attach\/Congress\/.*\.pdf$/i.test(href)) continue;
    // ファイル名に空白が入る本がある（実測 3 本）ので、URL に載せる前にエンコードする
    const url = resolveShigaUrl(href.replace(/ /g, "%20"), baseUrl);
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ text: cleanText(a.text), url });
  }
  return out;
}
