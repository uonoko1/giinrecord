import { parse, type HTMLElement } from "node-html-parser";
import type { SessionTally } from "../session-tally.ts";
import { cleanText, resolveYamanashiUrl, warekiYear } from "./site.ts";

/**
 * 会期の一覧（1 ページに全会期）と、会期ごとのページ。
 * 賛否 PDF のファイル名は会期ごとに違う（`260706_sanpiitiran.pdf` `giansanpi` `sannpikekka` …）ので、リンクの文言で選ぶ。
 * 1 会期に 2 本ある会期は議決日で分かれている（令和6・7・8年の2月定例会）。
 */
export interface SessionName {
  year: number;
  month: number;
  /** 「定例会」「臨時会」 */
  kind: string;
}

export interface SessionLink extends SessionName {
  /** `{西暦}-{月2桁}`、臨時会は `-rinji` 付き */
  sessionId: string;
  /** 一覧のリンクの原文（「令和8年12月定例会」） */
  sessionLabel: string;
  sessionUrl: string;
}

const SESSION_NAME = /^(令和|平成)(元|\d+)年(\d+)月(定例会|臨時会)$/;

/** 「令和８年１２月定例会」→ 年・月・種別。会期の名前でなければ undefined */
export function parseSessionName(text: string): SessionName | undefined {
  const m = text.normalize("NFKC").replace(/\s+/g, "").match(SESSION_NAME);
  return m ? { year: warekiYear(m[1], m[2]), month: Number(m[3]), kind: m[4] } : undefined;
}

function contents(html: string, url: string): HTMLElement {
  const main = parse(html).querySelector("#tmp_contents");
  if (!main) throw new Error(`${url}: 本文（#tmp_contents）が無い`);
  return main;
}

const yearMonth = (s: SessionName): number => s.year * 100 + s.month;

/** 新しい順。一覧の並びは令和7年12月が令和8年6月と令和8年2月の間に在るなど日付の順ではないので、年月で並べ直す */
export function parseIndex(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const out: SessionLink[] = [];
  for (const a of contents(html, baseUrl).querySelectorAll("a")) {
    const sessionLabel = cleanText(a.text);
    const name = parseSessionName(sessionLabel);
    if (!name) { tally?.drop(sessionLabel, "not-a-session"); continue; }
    const sessionId = `${name.year}-${String(name.month).padStart(2, "0")}${name.kind === "臨時会" ? "-rinji" : ""}`;
    if (out.some((s) => s.sessionId === sessionId)) throw new Error(`会期 ${sessionId} が一覧に 2 回出た`);
    out.push({ ...name, sessionId, sessionLabel, sessionUrl: resolveYamanashiUrl(a.getAttribute("href") ?? "", baseUrl) });
    tally?.take();
  }
  if (out.length === 0) throw new Error("会期の一覧に会期が 1 つも無い");
  return out.sort((a, b) => yearMonth(b) - yearMonth(a));
}

/** 会期ページ → 賛否 PDF の URL（無ければ空）。ページの見出しが一覧の会期と違えば例外 */
export function parseSessionPage(html: string, session: SessionLink): string[] {
  const main = contents(html, session.sessionUrl);
  const heading = cleanText(main.querySelector("h1")?.text ?? "");
  if (heading !== session.sessionLabel) throw new Error(`${session.sessionUrl}: 見出し「${heading}」が一覧の「${session.sessionLabel}」と違う`);
  const urls = main.querySelectorAll("a")
    .filter((a) => a.text.includes("賛否一覧") && /\.pdf$/i.test(a.getAttribute("href") ?? ""))
    .map((a) => resolveYamanashiUrl(a.getAttribute("href")!, session.sessionUrl));
  return [...new Set(urls)];
}
