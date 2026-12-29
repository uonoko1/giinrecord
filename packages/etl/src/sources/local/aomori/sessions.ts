import { parse, type HTMLElement } from "node-html-parser";
import { cleanText, resolveAomoriUrl, warekiYear } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

/**
 * 青森県議会の審査結果 index（#750）。1 ページに全会期が並ぶ（中間ページは無い）:
 *   <h2 class="title03">令和8年度</h2>
 *   <h3 clsss="subt01">令和8年6月第326回定例会</h3>   ← class の綴りが壊れている（原文）
 *   <div class="textleft">
 *     <a href="files/326teirei_sanpi.pdf">知事提出議案・議員提出議案議決結果[496KB]</a>
 *     <a href="files/326_giinhatugian.pdf">議員提出議案の内容[848KB]</a>   ← 議決結果ではない
 *   </div>
 *
 * PDF の URL は組み立てられない。#529 が 160 本から 37 通りの綴りを数えた
 * （`289_sannpi.pdf` `giketukekka_288.pdf` `275_25.09giketsukekka.pdf` …）。
 * ファイル名でも選べない（`sanpi` 系 41 本・`giketsukekka` 系 15 本。#743）。
 * リンク文言に「議決結果」を含むものを採ると 56 本で、#743 の取得本数と一致する。
 * 文言は `知事提出議案議決結果` / `知事提出議案・議員提出議案・請願・陳情議決結果` などに揺れる。
 * 文言の末尾に `[496KB]` `[PDF.94KB]` が付く会期と付かない会期があるので「で終わる」では見ない。
 *
 * 見出しは 56 本すべて `令和8年6月第326回定例会` の形（実測）。年も回次も見出しから採る。
 * PDF には年の無い会期が 4 本（`298` `299` `300` `94rinji`）、回次の無い会期が 1 本（`297_sanpi.pdf`）ある（#743）。
 *
 * 第275回より前は会派別（第274回は罫線 0 本で表ではない。#529 が第274回・第275回を開いて確かめた）。
 * 個人票として読むと全員の記録が嘘になるので返さない。index の注記（原文）:
 * `※平成25年9月第275回定例会から、議決結果は議員ごとの賛否状況を掲載しています。`
 */

export interface SessionLink {
  /** `{西暦}-{月2桁}`、臨時会は `-rinji` 付き（鳥取・奈良・高知・滋賀と同じ規則） */
  sessionId: string;
  /** index の見出しの原文 */
  sessionLabel: string;
  year: number;
  month: number;
  /** 定例会と臨時会で別系列 */
  round: number;
  /** 定例会か臨時会か（原文） */
  kind: string;
  /** 1 会期に 1 本。複数あれば並び順のまま */
  pdfUrls: string[];
}

const SESSION_HEADING = /^(令和|平成|昭和)\s*([０-９0-9]+|元)年\s*([０-９0-9]+)月\s*第\s*([０-９0-9]+)\s*回\s*(.+)$/;
export const FIRST_PERSONAL_ROUND = 275;
/** 第275回定例会の年月。臨時会（第93〜96回）は回次が別系列なので年月で切る */
export const FIRST_PERSONAL_YEAR = 2013;
export const FIRST_PERSONAL_MONTH = 9;

function isBeforePersonalVotes(isTeirei: boolean, round: number, year: number, month: number): boolean {
  return isTeirei
    ? round < FIRST_PERSONAL_ROUND
    : year * 100 + month < FIRST_PERSONAL_YEAR * 100 + FIRST_PERSONAL_MONTH;
}

function voteResultPdfs(box: HTMLElement, baseUrl: string): string[] {
  const urls = box.querySelectorAll("a")
    .filter((a) => /\.pdf$/i.test(a.getAttribute("href") ?? "") && cleanText(a.text).includes("議決結果"))
    .map((a) => resolveAomoriUrl(a.getAttribute("href")!, baseUrl));
  return [...new Set(urls)];
}

/** index → 個人別の議決結果 PDF を持つ会期（ページの並び＝新しい順）。`tally` には母数が入る（#895） */
export function parseIndex(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const out: SessionLink[] = [];
  const seen = new Set<string>();
  // 見出しの直後の div をその会期のリンクとする。見出しは class が壊れているのでタグ名で選ぶ
  const nodes = parse(html).querySelectorAll("h3, div.textleft");
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].tagName !== "H3") continue;
    const heading = cleanText(nodes[i].text);
    const m = heading.match(SESSION_HEADING);
    if (!m) { tally?.drop(heading, "not-a-session"); continue; }
    const box = nodes[i + 1]?.tagName === "DIV" ? nodes[i + 1] : undefined;
    if (!box) { tally?.drop(heading, "no-vote-link"); continue; }
    const year = warekiYear(m[1], m[2]);
    const month = Number(m[3].normalize("NFKC"));
    const round = Number(m[4].normalize("NFKC"));
    const kind = m[5];
    if (month < 1 || month > 12) throw new Error(`${heading}: bad month`);
    const isTeirei = kind.startsWith("定例");
    if (isBeforePersonalVotes(isTeirei, round, year, month)) { tally?.drop(heading, "before-personal-votes"); continue; }
    const pdfUrls = voteResultPdfs(box, baseUrl);
    // 会期中でまだ議決結果が載っていない
    if (pdfUrls.length === 0) { tally?.drop(heading, "no-vote-link"); continue; }
    const sessionId = `${year}-${String(month).padStart(2, "0")}${isTeirei ? "" : "-rinji"}`;
    if (seen.has(sessionId)) throw new Error(`sessionId ${sessionId} が 2 回出た（${heading}）`);
    seen.add(sessionId);
    out.push({ sessionId, sessionLabel: heading, year, month, round, kind, pdfUrls });
    tally?.take();
  }
  if (out.length === 0) throw new Error("index に個人別の議決結果 PDF が 1 本も無い");
  return out;
}
