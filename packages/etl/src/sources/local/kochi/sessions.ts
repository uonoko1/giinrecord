/**
 * 高知県議会「議員別賛否の状況」の会期 index（/activity/decision.html）。
 * 1 ページに会期ごとの議決結果一覧 PDF が新しい順に並ぶ。奈良・三重と違って会期ごとの中間ページは無い。
 * リンク文言は「令和８年６月定例会議決結果一覧表[PDF：146KB]」で、[PDF：…] は付かないこともある。
 */
import { parse } from "node-html-parser";
import { cleanText, KOCHI_DECISION_URL, resolveKochiUrl, warekiYear } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

export const DECISION_URL = KOCHI_DECISION_URL;

export interface SessionLink {
  /** 「{西暦}-{月2桁}」、臨時会は「-rinji」を足す（鳥取・奈良と同じ） */
  sessionId: string;
  /** リンク文言の会期部分の原文（「令和８年６月定例会」） */
  sessionLabel: string;
  year: number;
  month: number;
  pdfUrl: string;
}

// 数字は全角も半角も来る（「令和4年2月定例会」「令和８年６月定例会」）。
// index のリンク文言は「議決結果一覧」、PDF の表題は「議決結果一覧表」なので、末尾の「表」は照合しない。
const LINK_TEXT = /^((令和|平成)([０-９0-9]+|元)年([０-９0-9]+)月(定例会|臨時会))議決結果一覧/;

/** 並びが新しい順でない・同じ会期が 2 回出るなら例外（別のページを黙って読まない）。 */
export function parseSessionIndex(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const sessions: SessionLink[] = [];
  for (const a of parse(html).querySelectorAll("a")) {
    const text = cleanText(a.text);
    const m = text.match(LINK_TEXT);
    if (!m) { tally?.drop(text, "not-a-session"); continue; }
    const href = (a.getAttribute("href") ?? "").trim();
    if (!/\.pdf$/i.test(href)) throw new Error(`${baseUrl}: 議決結果一覧表 link is not a PDF: ${href}`);
    const year = warekiYear(m[2], m[3]);
    const month = Number(m[4].normalize("NFKC"));
    if (month < 1 || month > 12) throw new Error(`${baseUrl} ${text}: bad month`);
    const sessionId = `${year}-${String(month).padStart(2, "0")}${m[5] === "臨時会" ? "-rinji" : ""}`;
    if (sessions.some((s) => s.sessionId === sessionId)) throw new Error(`${baseUrl}: duplicate session ${sessionId}`);
    sessions.push({ sessionId, sessionLabel: m[1], year, month, pdfUrl: resolveKochiUrl(href, baseUrl) });
    tally?.take();
  }
  if (sessions.length === 0) throw new Error(`${baseUrl}: no sessions found`);
  const key = (s: SessionLink) => s.year * 100 + s.month;
  for (let i = 1; i < sessions.length; i++) {
    if (key(sessions[i - 1]) < key(sessions[i])) {
      throw new Error(`${baseUrl}: sessions not in descending order at ${sessions[i].sessionLabel}`);
    }
  }
  return sessions;
}
