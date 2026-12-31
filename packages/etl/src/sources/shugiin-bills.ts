import { parse, type HTMLElement } from "node-html-parser";
import type {
  Bill, BillKind, BillReferralEntry, BillReferredCommittee, BillSummary, House, ShugiinGroupStance,
} from "@seiji-kiroku/shared";
import { fetchText } from "../fetch.ts";
import { isKnownReferralCommittee } from "./bill-referral-committees.ts";
import { warekiToIso } from "./sangiin-members.ts";

/**
 * 衆議院 議案情報（#72）。一覧 gian/kaiji{審議回次}.htm と経過 gian/keika/{id}.htm、どちらも Shift_JIS。
 * 一覧には前の回次から継続している議案（提出回次が小さい）も載る。
 * 衆議院の本会議で議員ごとの賛否が記録されるのは記名投票だけ（会議録に載る）。会派態度を個人の賛否に読み替えるのは推定なので、ここでは原文を写すだけにする。
 */
const BASE = "https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian";

export const shugiinBillListUrl = (session: number) => `${BASE}/kaiji${session}.htm`;

export interface ShugiinBillListItem {
  /** 経過ページの絶対 URL。 */
  href: string;
  /** 表の見出し「○○の一覧」の ○○。「決算その他」の表だけは行の種類列（決算・国有財産・ＮＨＫ決算）。 */
  kindText: string;
  /** 提出回次（審議回次ではない）。 */
  session: number;
  number?: number;
  title: string;
  /** 「審議状況」の原文。 */
  status: string;
}

export class ShugiinBillParseError extends Error {
  constructor(message: string, readonly sourceUrl: string) {
    super(`${message} (${sourceUrl})`);
    this.name = "ShugiinBillParseError";
  }
}

/** 種類ごとの table（caption「衆法の一覧」）。承諾・決算その他の表には番号列が無い（2026-08-23 確認）。 */
export function parseShugiinBillList(html: string, sourceUrl: string): ShugiinBillListItem[] {
  const out: ShugiinBillListItem[] = [];
  // ページ全体を 1 度に parse すると node-html-parser が末尾の table（決議の一覧）を落とすので、table ごとに parse する。
  for (const segment of html.split(/(?=<table\b)/i)) {
    const table = parse(segment).querySelector("table");
    if (!table) continue;
    const caption = squash(table.querySelector("caption")?.text ?? "");
    if (!caption) continue;
    const headers = table.querySelectorAll("th").map((th) => squash(th.text));
    const col = (name: string) => headers.indexOf(name);
    if (col("議案件名") < 0 || col("経過情報") < 0) continue;
    for (const tr of table.querySelectorAll("tr")) {
      const cells = tr.querySelectorAll("td");
      if (cells.length <= col("経過情報")) continue;
      const kindText = col("種類") >= 0 ? squash(cells[col("種類")]?.text ?? "") : caption.replace(/の一覧$/, "");
      const a = cells[col("経過情報")]?.querySelector("a[href]");
      const href = a?.getAttribute("href") ?? "";
      if (!/keika\/[0-9A-Za-z]+\.htm$/.test(href)) continue;
      const numberCol = col("番号");
      const number = numberCol >= 0 ? toInt(squash(cells[numberCol]?.text ?? "")) : undefined;
      const session = toInt(squash(cells[col("提出回次")]?.text ?? ""));
      if (session === undefined) throw new ShugiinBillParseError(`提出回次が読めません: ${squash(tr.text)}`, sourceUrl);
      out.push({
        href: new URL(href, sourceUrl).href, kindText, session, ...(number !== undefined ? { number } : {}),
        title: squash(cells[col("議案件名")]?.text ?? ""), status: squash(cells[col("審議状況")]?.text ?? ""),
      });
    }
  }
  if (out.length === 0) throw new ShugiinBillParseError("議案の一覧（経過ページへのリンク）が0件です", sourceUrl);
  return out;
}

/** 対応の無い種類（決算・承諾 …）は その他。原文は kindText に残る。 */
const KINDS: ReadonlySet<string> = new Set<BillKind>(["閣法", "衆法", "参法", "予算", "条約", "承認", "決議"]);
export function toBillKind(kindText: string): BillKind {
  return KINDS.has(kindText) ? (kindText as BillKind) : "その他";
}

/**
 * 経過ページは「項目名セル + 内容セル」の行の並び。議員提出の議案だけ 2 つ目の表（議案提出者一覧 / 議案提出の賛成者）を持つ。
 * 空欄は <br> だけ、または「／」だけ（2026-08-23 確認）。
 */
export function parseShugiinBill(html: string, sourceUrl: string, list?: { status?: string }): Bill {
  // 空欄のセルは span が閉じないまま </TD> になっており、そのままでは parser が内容セルを落として次の行の項目名を拾う。
  const root = parse(html.replace(/(<span[^>]*>[^<]*)<\/TD>/gi, "$1</span></TD>"));
  // どの議案のページにも項目名は在り、値が無ければ空欄になっている。項目名が無いのは、名前が変わって読めていないとき。
  const cell = (label: string): string => {
    const text = valueCell(root, label);
    if (text === undefined) throw new ShugiinBillParseError(`「${label}」の欄がありません`, sourceUrl);
    return squash(text);
  };
  const optional = (label: string): string => squash(valueCell(root, label) ?? "");
  const title = cell("議案件名");
  if (!title) throw new ShugiinBillParseError("議案件名が取得できません", sourceUrl);
  const kindText = cell("議案種類");
  const session = toInt(cell("議案提出回次"));
  if (session === undefined) throw new ShugiinBillParseError("議案提出回次が取得できません", sourceUrl);
  const number = toInt(cell("議案番号"));
  const keikaId = sourceUrl.match(/keika\/([0-9A-Za-z]+)\.htm$/)?.[1];
  if (number === undefined && !keikaId) throw new ShugiinBillParseError("議案番号も経過ページ id も無いので id が作れません", sourceUrl);
  const kind = toBillKind(kindText);

  const submitterText = cell("議案提出者");
  const submitterGroups = parseGroupList(optional("議案提出会派"));
  const submitterNames = valueCell(root, "議案提出者一覧");
  const supporterNames = valueCell(root, "議案提出の賛成者");
  const shugiin = splitDateResult(cell("衆議院審議終了年月日／衆議院審議結果"));
  const sangiin = splitDateResult(cell("参議院審議終了年月日／参議院審議結果"));
  const promulgation = splitDateResult(cell("公布年月日／法律番号"));
  const received = compact({ shugiin: warekiToIso(cell("衆議院議案受理年月日")), sangiin: warekiToIso(cell("参議院議案受理年月日")) });
  const result = compact({ shugiin: shugiin.text, sangiin: sangiin.text, promulgated: promulgation.date, lawNumber: promulgation.text });
  // 古い回次のページには会派態度の項目そのものが無い（第142回で確認）。第200回から後は全部に在る。
  const stanceCell = session < 200 ? optional : cell;
  const stance = groupStance(stanceCell("衆議院審議時会派態度"), stanceCell("衆議院審議時賛成会派"), stanceCell("衆議院審議時反対会派"), shugiin.date);
  const referral = compactObject({
    shugiinPreliminary: referralEntry("shugiin", cell("衆議院予備付託年月日／衆議院予備付託委員会")),
    shugiin: referralEntry("shugiin", cell("衆議院付託年月日／衆議院付託委員会")),
    sangiinPreliminary: referralEntry("sangiin", cell("参議院予備付託年月日／参議院予備付託委員会")),
    sangiin: referralEntry("sangiin", cell("参議院付託年月日／参議院付託委員会")),
  });

  return {
    id: `${session}-${kindText}-${number ?? keikaId}`,
    session,
    kind,
    ...(kind !== kindText ? { kindText } : {}),
    ...(number !== undefined ? { number } : {}),
    title,
    house: "shugiin",
    ...(submitterText ? { submitterText } : {}),
    ...(submitterNames !== undefined ? { submitterNames: parseNameList(submitterNames) } : {}),
    ...(supporterNames !== undefined ? { supporterNames: parseNameList(supporterNames) } : {}),
    ...(submitterGroups.length ? { submitterGroups } : {}),
    ...(received ? { received } : {}),
    ...(list?.status ? { status: list.status } : {}),
    ...(result ? { result } : {}),
    ...(stance ? { shugiinGroupStance: stance } : {}),
    ...(referral ? { referral } : {}),
    sourceUrl,
  };
}

/**
 * 付託先の欄に書かれるが委員会ではないと数えて分かっている原文（#1133。docs/research/bill-referral.md、2026-09-30 全数）。
 * 審査省略 衆 149 / 参 6、審査省略要求 衆 2（204-決議-2・201-決議-3）。
 * 委員会かどうかは許可リストが決める。ここが決めるのは止めた値の置き場所だけで、
 * 一次資料が書いた「省略」と、表が追いついていない未知の値を混ぜないために noteText と unknownText を分ける。
 * 前方一致にすると「要求しただけ」と「省略された」が 1 つに潰れるので、原文で照合する。
 */
const NON_COMMITTEE_REFERRAL_TEXTS: ReadonlySet<string> = new Set(["審査省略", "審査省略要求"]);

/**
 * 「令和 8年 3月 5日 ／ 財務金融」→ { date, committee }。「／」だけの空欄は undefined。委員会名は原文のまま。
 * committee に入るのは許可リストにある名前だけで、それ以外も unknownText / noteText に原文のまま残して捨てない（toBillSummary は拾わず、validateDataset が委員会名として違反にする。#1133）。以前の denylist は列挙に無い「審査省略要求」を委員会名として素通しした。
 */
function referralEntry(house: House, text: string): BillReferralEntry | undefined {
  const { date, text: right } = splitDateResult(text);
  if (right === undefined) return date === undefined ? undefined : { date };
  // 許可リストは付託日で引く（議案の session は提出回次で、付託の時期とは限らない）。
  // 日付の無い欄は照合できないので通さない。実測では委員会名のある欄は必ず日付を持つ。
  if (date !== undefined && isKnownReferralCommittee(date, house, right)) return compactObject({ date, committee: right });
  const key = NON_COMMITTEE_REFERRAL_TEXTS.has(right) ? "noteText" : "unknownText";
  return compactObject({ date, [key]: right }) as BillReferralEntry;
}

/** 全部 undefined なら欄ごと持たない。 */
function compactObject<T extends object>(obj: T): T | undefined {
  const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}

/** 未審議・閉会中審査では欄が全部空。unanimous はページが「全会一致」と書いたときだけで、反対会派が空でも推論しない。 */
function groupStance(stanceText: string, yesText: string, noText: string, date?: string): ShugiinGroupStance | undefined {
  const yes = parseGroupList(yesText);
  const no = parseGroupList(noText);
  if (!stanceText && !yes.length && !no.length) return undefined;
  return { stanceText, yes, no, ...(stanceText === "全会一致" ? { unanimous: true } : {}), ...(date ? { date } : {}) };
}

/** 「A; B；C」→ ["A","B","C"]。会派名そのものは変えない。 */
export function parseGroupList(text: string): string[] {
  return text
    .replace(/<br\s*\/?>/gi, "")
    .split(/[;；\n]/)
    .map((s) => s.replace(/^[\s 　]+|[\s 　]+$/g, ""))
    .filter(Boolean);
}

/** 「落合貴之君; 中野洋昌君」→ ["落合貴之","中野洋昌"]。 */
export function parseNameList(text: string): string[] {
  return parseGroupList(text).map((s) => s.replace(/君$/, "")).filter(Boolean);
}

export function toBillSummary(b: Bill): BillSummary {
  const referred = referredCommittees(b);
  return {
    id: b.id, session: b.session, kind: b.kind, house: b.house, title: b.title,
    ...(b.status ? { status: b.status } : {}),
    ...(referred.length ? { referredCommittees: referred } : {}),
    sourceUrl: b.sourceUrl,
  };
}

/**
 * 一覧に出すのは本付託の committee だけ（#1133）。予備付託まで入れると同じ委員会が 2 回並び付託が 2 件に見える。
 * noteText は付託先ではないので入れない。
 */
function referredCommittees(b: Bill): BillReferredCommittee[] {
  return (["shugiin", "sangiin"] as const).flatMap((house) => {
    const committee = b.referral?.[house]?.committee;
    return committee ? [{ house, committee }] : [];
  });
}

/**
 * 同じ議案の、審議回次ごとの経過ページを重ねる（#1218）。
 *
 * 衆院は (提出回次, 番号, 審議回次) ごとに別 URL の経過ページを出し、継続審議の議案ではそれらが同じ id に衝突する。
 * 各ページはその審議回次の部分的な記録で、空欄は「付託されていない」ではなく「その回次ではまだ」である。
 * 後勝ちで解いていた頃は、欄が空の最新回次のページが勝って前の事実が消えた。実測（data/bills/ 1,941 件全数）で
 * 18 件のキーが消え（result 18 / received 16 / referral 4）、referral の 4 件は kaiji220 で付託欄が空だった
 * 216-衆法-9 / 12 / 13 / 22 と一致した（referredCommittees 1,660 → 1,656）。kaiji220 に載った残り 7 件は付託が記録されていて消えておらず、
 * 特別委員会か・閉会中審査かは関係なく、最新ページの欄が空かどうかだけで決まっていた。
 *
 * 後のページが書いていない欄は前の値を残し、書いている欄は後のページを採る。#1284 で経過ページを並べて決めた項目ごとの理由:
 * - 提出者・賛成者: 訂正ではなく、その回次の顔ぶれ。堤かなめは第217→218回で 5 議案から同時に消え、第217回のページには今も載る。
 *   増える議案もある（216-衆法-9 は第218回に 1 人増）。リンク先のページと同じ、後の回次を採る。
 * - 付託: 回次ごとに付託し直され、日付が進む。中まで混ぜると、どのページにも無い付託の組み合わせを作る。
 * - 結果: 院ごとに後のページを採る。「閉会中審査」は次の回次に持ち越さない（settledResult）。
 * - 受理日: 院ごとに最も早い日。後のページは空か、他院から戻った日（217-予算-1 は提出 2025-01-24、回付 2025-03-31）を書く。
 * - id: 番号の無い議案はページごとに id が違うので、最も早いページの id を残し、ほかは mergedIds に置く（#1644）。
 */
export function mergeShugiinBill(previous: Bill, next: Bill): Bill {
  if (!hasPage(previous, next.id) && !sameUnnumberedBill(previous, next)) throw new Error(`mergeShugiinBill: 違う議案を混ぜようとした（${previous.id} と ${next.id}）`);
  const { result: _result, received: _received, ...kept } = previous;
  const written = Object.entries(next).filter(([key, value]) => !keepsPrevious(key, value));
  const result = compact({ ...settledResult(previous.result), ...next.result });
  const received = compact({
    shugiin: earlier(previous.received?.shugiin, next.received?.shugiin),
    sangiin: earlier(previous.received?.sangiin, next.received?.sangiin),
  });
  const [id, ...mergedIds] = [...new Set([previous, next].flatMap((b) => [b.id, ...(b.mergedIds ?? [])]))].sort((a, b) => pageNumber(a) - pageNumber(b));
  return {
    ...kept, ...Object.fromEntries(written), id, ...(mergedIds.length ? { mergedIds } : {}),
    ...(result ? { result } : {}), ...(received ? { received } : {}),
  };
}

/** 番号の無い議案の id の末尾（経過ページの id、16 進）。後の回次のページほど大きい（第195〜222回の一覧 612 行で例外 0）。 */
const pageNumber = (id: string) => parseInt(id.slice(id.lastIndexOf("-") + 1), 16);

const hasPage = (b: Bill, id: string): boolean => b.id === id || (b.mergedIds?.includes(id) ?? false);

const sameUnnumberedBill = (a: Bill, b: Bill): boolean =>
  a.number === undefined && b.number === undefined &&
  a.session === b.session && a.kind === b.kind && a.kindText === b.kindText && a.title === b.title;

/**
 * 番号の無い議案（決算・国有財産・承諾など）のページが、既にあるどの議案のものか（#1644）。
 * 衆院の一覧は、持ち越した議案の行に元の提出回次・種類・件名をそのまま書くので、この 3 つで照合する。
 * 第195〜222回の一覧では、1 つの一覧に同じ組が 2 行載った例は無く、どの議案も載る回次に飛びが無い（2026-12-29 全数）。
 * 同じ一覧に同じ組が 2 行あれば、衆院が別の議案として載せているので、まとめない。
 * 一度まとめたページは id で引く。衆院が後から件名を直しても、別の議案に戻らない。
 */
function findUnnumberedBill(bills: ReadonlyMap<string, Bill>, page: Bill, list: readonly Bill[]): Bill | undefined {
  const all = [...bills.values()];
  const known = all.find((b) => hasPage(b, page.id));
  if (known) return known;
  const isSame = (b: Bill) => sameUnnumberedBill(b, page);
  if (list.filter(isSame).length > 1) return undefined;
  const candidates = all.filter(isSame);
  return candidates.length === 1 ? candidates[0] : undefined;
}

const PENDING_RESULT = "閉会中審査";

/** 次の回次のページに持ち越してよい結果。「閉会中審査」は次の回次が始まれば終わる状態なので持ち越さない。 */
export function settledResult(result: Bill["result"]): NonNullable<Bill["result"]> {
  return Object.fromEntries(Object.entries(result ?? {}).filter(([, text]) => text !== PENDING_RESULT));
}

const earlier = (a?: string, b?: string) => (a && b ? (a < b ? a : b) : a ?? b);

/**
 * 取得したページを bills に重ね、既にその議案が在ったかを返す（#1218 レビュー指摘 1）。
 * 引数順を取り違えると古いページが新しいページを上書きする。レビューの実測では一次資料 79 件中 21 件の付託日が
 * 古い値に化けたのに referredCommittees の件数は 1 件しか動かず、件数でもソースの語でも気づけない。
 * だから順序をこの 1 か所に閉じ込め、呼び出し側に previous を触らせない。
 * `list` は page が載っていた一覧の全議案。番号の無い議案を取り違えないために使う（findUnnumberedBill）。
 */
export function addShugiinBillPage(bills: Map<string, Bill>, page: Bill, list: readonly Bill[] = [page]): boolean {
  const previous = page.number === undefined ? findUnnumberedBill(bills, page, list) : bills.get(page.id);
  const bill = previous ? mergeShugiinBill(previous, page) : page;
  if (previous && previous.id !== bill.id) bills.delete(previous.id);
  bills.set(bill.id, bill);
  return previous !== undefined;
}

/** パーサが「欄が無い」(undefined) と「欄はあるが空」([]) を分けている欄。[] は事実として採る。 */
const EMPTY_IS_RECORDED: ReadonlySet<string> = new Set(["supporterNames"]);

function keepsPrevious(key: string, value: unknown): boolean {
  if (value === undefined) return true;
  if (EMPTY_IS_RECORDED.has(key)) return false;
  if (value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (value !== null && typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

/**
 * 経過ページは審議が進むと内容が変わるので、ディスクキャッシュを使わない。
 * `submittedThrough` を渡すと、提出回次がそれより後の議案の経過ページは取りに行かない。
 */
export async function fetchShugiinBills(session: number, submittedThrough = Infinity): Promise<Bill[]> {
  const listUrl = shugiinBillListUrl(session);
  const items = parseShugiinBillList(await fetchText(listUrl, "shift_jis", { noCache: true, session }), listUrl);
  const out: Bill[] = [];
  for (const item of items.filter((i) => i.session <= submittedThrough)) out.push(parseShugiinBill(await fetchText(item.href, "shift_jis", { noCache: true, session }), item.href, item));
  return out;
}

/** 「令和 8年 3月13日 ／ 可決」→ { date: "2026-03-13", text: "可決" }。空欄（「／」だけ）は両方 undefined。 */
function splitDateResult(s: string): { date?: string; text?: string } {
  const [left, ...rest] = s.split("／");
  const text = squash(rest.join("／"));
  return { date: warekiToIso(left ?? ""), ...(text ? { text } : {}) };
}

/** 項目名セルの右隣の内容セル。 */
function valueCell(root: HTMLElement, label: string): string | undefined {
  for (const td of root.querySelectorAll("td")) {
    if (squash(td.text) !== label) continue;
    let next = td.nextElementSibling;
    while (next && next.tagName !== "TD") next = next.nextElementSibling;
    if (next) return next.text;
  }
  return undefined;
}

function compact<T extends Record<string, string | undefined>>(obj: T): { [K in keyof T]?: string } | undefined {
  const entries = Object.entries(obj).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== "");
  return entries.length ? (Object.fromEntries(entries) as { [K in keyof T]?: string }) : undefined;
}

function toInt(s: string): number | undefined {
  return /^\d+$/.test(s) ? Number(s) : undefined;
}

/** 空欄の &nbsp; と全角空白も 1 つの半角空白に寄せる。 */
function squash(s: string): string {
  return s.replace(/[\s 　]+/g, " ").trim();
}
