import { parse, type HTMLElement } from "node-html-parser";
import type { Question } from "@seiji-kiroku/shared";
import { fetchText } from "../fetch.ts";
import { warekiToIso } from "./sangiin-members.ts";

/**
 * 衆議院 質問答弁情報（Issue #106）。一覧・経過ページとも Shift_JIS。
 * 経過ページ {BASE}/{回次}{番号3桁}.htm にしか無いもの: 提出年月日・会派名・答弁書受領年月日。
 * 提出者は一覧が「緒方林太郎君」、経過ページが「緒方　林太郎君」。名寄せが空白を除くので同じ人に落ちる。
 * 提出者欄の氏名は1人だけ。複数人の質問は「田村　智子君外三名」（第222回 質問第12号）で、残りの氏名はページに無い。
 */
const BASE = "https://www.shugiin.go.jp/internet/itdb_shitsumon.nsf/html/shitsumon";

/** meta.sources にも載せる。 */
export const shugiinQuestionListUrl = (session: number) => `${BASE}/kaiji${session}_l.htm`;

export interface ShugiinQuestionListItem {
  number: number;
  title: string;
  /** 原文（「緒方林太郎君」）。 */
  submitterText: string;
  /** 原文（「答弁受理」）。 */
  status: string;
  /** 経過ページ。 */
  href: string;
  questionUrl?: string;
  answerUrl?: string;
}

export class ShugiinQuestionParseError extends Error {
  constructor(message: string, readonly sourceUrl: string) {
    super(`${message} (${sourceUrl})`);
    this.name = "ShugiinQuestionParseError";
  }
}

/**
 * 構造（2026-08-23 確認）: table#shitsumontable > tr > td[headers=SHITSUMON.{NUMBER / KENMEI / TEISHUTSUSHA / STATUS /
 * KLINK(a 経過) / SLINK(a 質問HTML) / SLINKPDF / TLINK(a 答弁HTML) / TLINKPDF}]
 */
export function parseShugiinQuestionList(html: string, sourceUrl: string): ShugiinQuestionListItem[] {
  const out: ShugiinQuestionListItem[] = [];
  for (const tr of parse(html).querySelector("#shitsumontable")?.querySelectorAll("tr") ?? []) {
    const cell = (header: string) => tr.querySelector(`td[headers="SHITSUMON.${header}"]`);
    const text = (header: string) => squash(cell(header)?.text ?? "");
    const rawHref = (header: string) => cell(header)?.querySelector("a[href]")?.getAttribute("href");
    const link = (header: string) => {
      const h = rawHref(header);
      return h ? new URL(h, sourceUrl).href : undefined;
    };
    const number = toInt(text("NUMBER"));
    const href = rawHref("KLINK");
    if (number === undefined || !href) continue;
    const questionUrl = link("SLINK");
    const answerUrl = link("TLINK");
    out.push({
      number, title: text("KENMEI"), submitterText: text("TEISHUTSUSHA"), status: text("STATUS"), href: new URL(href, sourceUrl).href,
      ...(questionUrl ? { questionUrl } : {}), ...(answerUrl ? { answerUrl } : {}),
    });
  }
  if (out.length === 0) throw new ShugiinQuestionParseError("質問の一覧（#shitsumontable の経過ページへのリンク）が0件です", sourceUrl);
  return out;
}

/**
 * 構造（2026-08-23 確認）: table.table > tr > td[headers=KOMOKU]（項目）/ td[headers=NAIYO]（内容）。
 * 項目: 国会回次 / 国会区別 / 質問番号 / 質問件名 / 提出者名 / 会派名 / 質問主意書提出年月日 / 内閣転送年月日 / 答弁延期通知受領年月日 /
 *       答弁延期期限年月日 / 答弁書受領年月日 / 撤回年月日 / 撤回通知年月日 / 経過状況
 * 空欄（<br>）は「未定または無し」なので省略する（推定しない）。欄そのものが無ければ、名前が変わって読めていないので止める。
 * 一覧の答弁リンクは受領より先に張られうるので、答弁書受領年月日が空なら answerUrl も付けない。
 */
export function parseShugiinQuestion(
  html: string,
  sourceUrl: string,
  links: Pick<ShugiinQuestionListItem, "questionUrl" | "answerUrl">,
): Question {
  const root = parse(html);
  const value = (label: string) => {
    const text = valueNextTo(root, label);
    if (text === undefined) throw new ShugiinQuestionParseError(`「${label}」の欄がありません`, sourceUrl);
    return squash(text);
  };
  const session = toInt(value("国会回次"));
  const number = toInt(value("質問番号"));
  if (session === undefined || number === undefined) throw new ShugiinQuestionParseError("国会回次・質問番号が読めません", sourceUrl);
  const title = value("質問件名");
  if (!title) throw new ShugiinQuestionParseError("質問件名が取得できません", sourceUrl);
  const date = warekiToIso(value("質問主意書提出年月日"));
  if (!date) throw new ShugiinQuestionParseError("質問主意書提出年月日が読めません", sourceUrl);
  const submitterText = value("提出者名");
  const group = value("会派名");
  const status = value("経過状況");
  const answerDate = warekiToIso(value("答弁書受領年月日"));
  return {
    id: `${session}-shugiin-${number}`, session, number, house: "shugiin", title, date,
    submitterText, submitterNames: parseSubmitterNames(submitterText),
    ...(group ? { group } : {}), ...(status ? { status } : {}),
    ...(answerDate ? { answerDate } : {}),
    ...(links.questionUrl ? { questionUrl: links.questionUrl } : {}),
    ...(answerDate && links.answerUrl ? { answerUrl: links.answerUrl } : {}),
    sourceUrl,
  };
}

/** 「緒方 林太郎君」→ ["緒方 林太郎"]。「外N名」は人数であって氏名ではないので含めない。 */
export function parseSubmitterNames(text: string): string[] {
  return squash(text)
    .replace(/(?<=君)\s*外[\d一二三四五六七八九十]+名$/, "")
    .split(/君(?:\s*[、，,]\s*|\s+|$)/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** 経過ページは答弁の受領で内容が変わるのでキャッシュしない。 */
export async function fetchShugiinQuestions(session: number): Promise<Question[]> {
  const listUrl = shugiinQuestionListUrl(session);
  const items = parseShugiinQuestionList(await fetchText(listUrl, "shift_jis", { noCache: true, session }), listUrl);
  const out: Question[] = [];
  for (const item of items) {
    out.push(parseShugiinQuestion(await fetchText(item.href, "shift_jis", { noCache: true, session }), item.href, item));
  }
  return out;
}

/** テキストが label の td の、次の td のテキスト。 */
function valueNextTo(root: HTMLElement, label: string): string | undefined {
  for (const td of root.querySelectorAll("td")) {
    if (squash(td.text) !== label) continue;
    let next = td.nextElementSibling;
    while (next && next.tagName !== "TD") next = next.nextElementSibling;
    if (next) return next.text;
  }
  return undefined;
}

function toInt(s: string): number | undefined {
  return /^\d+$/.test(s) ? Number(s) : undefined;
}

/** 空白の連続を1つにして trim。JS の \s は NBSP・全角空白（U+3000）も含む。 */
export function squash(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}
