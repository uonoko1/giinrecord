import { parse } from "node-html-parser";
import type { House } from "@seiji-kiroku/shared";
import { fetchText } from "../fetch.ts";
import { isPeriod, japaneseDate } from "./kantei-past-cabinets.ts";

/**
 * 首相官邸の**現職**の閣僚等名簿（#1140。調査は #1135）。
 *
 * 大臣・副大臣・大臣政務官の任免は内閣が行うので、国会のサイトには無い。会議録の `speakerPosition` は
 * 発言した大臣しか出さない（#1135: 中田 宏 は 2 つの内閣で副大臣だが、2025-10-01〜2026-09-30 で 0 件）。
 * だから名簿そのものを一次資料として取る。
 *
 * 官報は使わない。`https://www.kanpo.go.jp/robots.txt` が `Disallow: /20` で本文 URL（`/20YYMMDD/...`）を
 * 全部覆い、許可は `User-agent: ndl-japan` だけである（#1135 で実測）。提供元が機械的取得を拒んでいる。
 *
 * 歴代（`rekidainaikaku/001.html`〜`105.html`、5,188 件）は扱わない（#1141）。歴代ページには所属院の欄が無く、
 * 氏名だけでは 13 件が割れない（うち 5 件が唯一の「本物の別人」である 鬼木 誠）。混ぜると #569 の
 * 「別人の記録が出る」になる。終わった内閣は `kantei-past-cabinets.ts` と `match-past-cabinets.ts` が、
 * 本人を確かめる別の規則で扱う。
 */

/** 第105代（第2次高市改造内閣）。 */
export const CABINET = 105;

const BASE = "https://www.kantei.go.jp/jp";

/** 名簿ページの区分。役職名の分類ではない。 */
export type CabinetPostKind = "閣僚等" | "副大臣" | "大臣政務官";

/**
 * 1 ページでも落とすと、その層の全員が「役職に就いていない」と区別がつかなくなる（#1037）。
 * `sourihosakan.html`（内閣総理大臣補佐官）は対象外。#1135 が数えた 76 件（21 + 27 + 28）に含まれず、
 * 受け入れ条件の母数と合わなくなる。
 */
export const MEIBO_PAGES: readonly { file: string; kind: CabinetPostKind }[] = [
  { file: "index.html", kind: "閣僚等" },
  { file: "fukudaijin.html", kind: "副大臣" },
  { file: "seimukan.html", kind: "大臣政務官" },
];

export const meiboPageUrl = (cabinet: number, file: string): string => `${BASE}/${cabinet}/meibo/${file}`;

export interface CabinetPost {
  kind: CabinetPostKind;
  /** 原文のまま。1 人が「財務大臣」「内閣府特命担当大臣（金融）」…を同時に持つ。分類・要約・代表 1 件への丸めをしない。 */
  roles: string[];
  /**
   * 外字の議員は `undefined`。名簿が氏名を画像に置き換えていて、本文テキストに漢字が無い:
   * `<img src="…png" alt="はなし やすひろ" class="externalCharacter gaiji size-reg">`。
   * `alt` にあるのはかなだけ。2026-09-30 の実測で 4 件（葉梨 康弘 / 尾崎 正直 / 高木 啓 / 高橋 祐介）。
   */
  name?: string;
  kana: string;
  house: House;
  /**
   * 内閣の発足日（ISO）。ページごとに違うので、ページごとに取る。閣僚は `令和８年９月１７日発足`、
   * 副大臣・大臣政務官は `令和８年９月１８日` で 1 日ずれる。
   */
  effectiveDate: string;
  effectiveDateText: string;
  sourceUrl: string;
  /** 退任した人の行だけに在る。このときの `effectiveDate` は内閣の発足日ではなく `periodText` の始まりの日。 */
  past?: { cabinetName: string; periodText: string };
}

export interface MeiboPage {
  kind: CabinetPostKind;
  /** ページ見出しの内閣名（例「第２次高市改造内閣 閣僚名簿」）。 */
  heading: string;
  effectiveDate: string;
  effectiveDateText: string;
  sourceUrl: string;
  posts: CabinetPost[];
  /**
   * 所属院の欄が無いので落とした行の数。国会議員でない人（事務方の内閣官房副長官・内閣法制局長官）で、
   * 0 件と数えていないを区別するために返す。2026-09-30 の実測: `index.html` で 2 件（露木 康浩 / 岩尾 信行）、
   * 他 2 ページは 0 件。
   */
  withoutHouse: number;
}

export class CabinetParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CabinetParseError";
  }
}

const HOUSE_OF: Readonly<Record<string, House>> = { 衆議院: "shugiin", 参議院: "sangiin" };

const ERA: Readonly<Record<string, number>> = { 令和: 2018, 平成: 1988 };

/**
 * 日付は全角数字で書かれているので NFKC で半角に寄せてから読む。副大臣・政務官のページは日付だけで
 * 「発足」が付かないので、「発足」を必須にしない（必須にすると 55 件が丸ごと落ちる）。
 *
 * `text` は正規化前の原文を返す。全角数字の NFKC は 1 文字 → 1 文字なので、正規化後の一致位置で原文を切り出せる。
 */
export function parseEffectiveDate(text: string): { date: string; text: string } | undefined {
  const normalized = text.normalize("NFKC");
  const m = /(令和|平成)\s*(元|[0-9]+)年\s*([0-9]{1,2})月\s*([0-9]{1,2})日(発足)?/.exec(normalized);
  if (!m) return undefined;
  const y = ERA[m[1]] + (m[2] === "元" ? 1 : Number(m[2]));
  // 長さが変わる正規化（合字など）が混ざっていたら原文を切り出せないので、正規化後の文字列を返す。
  const raw = normalized.length === text.length ? text.slice(m.index, m.index + m[0].length) : m[0];
  return { date: `${y}-${m[3].padStart(2, "0")}-${m[4].padStart(2, "0")}`, text: raw };
}

const tidy = (s: string): string => s.replace(/[\s　]+/g, " ").trim();

/**
 * 前後の空白だけを落とす。役職名の中の全角空白は区切りなので半角に寄せない。寄せると原文と違う役職名になる:
 * `内閣府特命担当大臣（知的財産戦略　科学技術政策　宇宙政策　人工知能戦略　海洋政策　サイバー安全保障）`。
 * HTML の改行・タブはマークアップの都合で原文ではないので、半角空白 1 個に寄せる。
 */
const tidyRole = (s: string): string => s.replace(/[\r\n\t]+/g, " ").replace(/^[\s　]+|[\s　]+$/g, "");

/**
 * `alt` のかなを氏名として使わない。かなは氏名ではないし、`（おざき まさなお）` のように括弧付きの `alt` もある（実測）。
 */
export function parseMeiboPage(html: string, sourceUrl: string, kind: CabinetPostKind): MeiboPage {
  const root = parse(html);
  const h2 = root.querySelector("h2.heading-lv2");
  const heading = tidy(h2?.text ?? "");
  if (h2 === null || heading === "") throw new CabinetParseError(`${sourceUrl}: 名簿の見出し（h2.heading-lv2）がありません`);
  // 日付は見出しの兄弟の `<p>` から取る。ページ上部の説明文と末尾のリンク文が `令和8年9月17日に発足した…` を含むので、
  // ページ全体から拾うと副大臣・政務官のページでも閣僚の日付に当たり、09-18 が 09-17 に化ける（実測で踏んだ）。
  const date = (h2.parentNode?.querySelectorAll("p") ?? []).map((p) => parseEffectiveDate(p.text)).find((d) => d !== undefined);
  if (date === undefined) throw new CabinetParseError(`${sourceUrl}: 内閣の発足日（令和N年M月D日）がありません`);

  const posts: CabinetPost[] = [];
  let withoutHouse = 0;
  for (const li of root.querySelectorAll("li.list-profile__item")) {
    const title = li.querySelector(".list-profile__title");
    if (title === null) throw new CabinetParseError(`${sourceUrl}: 役職名（.list-profile__title）が無い行があります`);
    // textContent では `<br>` の区切りが消える。
    const lines = title.innerHTML.split(/<br\s*\/?>/i).map((s) => tidyRole(parse(s).text)).filter((s) => s !== "");
    // 退任した人は同じ欄に在任期間が並ぶ（「文部科学大臣<br>令和８年９月１７日～令和８年１２月２８日」。2026-12-29 の実測で 2 人）。
    const periodText = lines.find(isPeriod);
    const since = periodText === undefined ? undefined : japaneseDate(periodText);
    if (li.classList.contains("list-profile__item--retired") !== (since !== undefined)) {
      throw new CabinetParseError(`${sourceUrl}: 退任の印と在任期間が揃っていない行があります（${lines.join(" / ")}）`);
    }
    const roles = lines.filter((s) => !isPeriod(s));
    if (roles.length === 0) throw new CabinetParseError(`${sourceUrl}: 役職名が空の行があります`);

    const nameEl = li.querySelector(".list-profile__name");
    if (nameEl === null) throw new CabinetParseError(`${sourceUrl}: 氏名欄（.list-profile__name）が無い行があります（${roles[0]}）`);
    const rubyEl = nameEl.querySelector(".list-profile__name--ruby");
    if (rubyEl === null) throw new CabinetParseError(`${sourceUrl}: ふりがな（.list-profile__name--ruby）が無い行があります（${roles[0]}）`);
    const kana = tidy(rubyEl.text).replace(/^[（(]|[）)]$/g, "");
    if (kana === "") throw new CabinetParseError(`${sourceUrl}: ふりがなが空の行があります（${roles[0]}）`);
    const nameText = tidy(nameEl.childNodes.filter((n) => n !== rubyEl).map((n) => n.text).join(""));

    const house = HOUSE_OF[tidy(li.querySelector(".label")?.text ?? "").replace(/\s/g, "")];
    if (house === undefined) { withoutHouse++; continue; }

    posts.push({
      kind, roles,
      ...(nameText === "" ? {} : { name: nameText }),
      kana, house,
      effectiveDate: since ?? date.date, effectiveDateText: date.text,
      sourceUrl,
      ...(periodText === undefined ? {} : { past: { cabinetName: heading.split(" ")[0], periodText } }),
    });
  }
  if (posts.length === 0) throw new CabinetParseError(`${sourceUrl}: 所属院のある行が 1 件もありません（名簿の構成が変わった可能性）`);
  return { kind, heading, effectiveDate: date.date, effectiveDateText: date.text, sourceUrl, posts, withoutHouse };
}

/**
 * 検査だけが使う。これが無いと「3 ページ取れている」ことを検査できない。`MEIBO_PAGES` を `deepEqual` で固定しても、
 * 取得ループに `break` を入れれば列挙は無傷のまま 1 ページしか取らない（#1037 と同じ形）。
 */
let fetchTextForTest: typeof fetchText | undefined;
export function setFetchTextForTest(f: typeof fetchText | undefined): void { fetchTextForTest = f; }

/**
 * 同じ URL の中身が辞任・交代で書き換わるので `noCache` で取る。日次の HTTP キャッシュは 9 月末の名簿を返し続け、
 * 10 月 15 日に退任した農林水産大臣が 12 月 28 日まで現職のまま出ていた（#1643）。
 *
 * `www.kantei.go.jp/robots.txt` は 404（2026-09-30 に実測。衆院・参院と同じ）。提供元が 1 秒未満を許可している
 * 事実は無いので、`fetchText` が既定で待つ `HTML_INTERVAL_MS`（= `POLITENESS_FLOOR_MS`）をそのまま使う。
 */
export async function fetchCabinetPosts(cabinet: number = CABINET): Promise<{ pages: MeiboPage[]; posts: CabinetPost[] }> {
  const get = fetchTextForTest ?? fetchText;
  const pages: MeiboPage[] = [];
  for (const { file, kind } of MEIBO_PAGES) {
    const url = meiboPageUrl(cabinet, file);
    pages.push(parseMeiboPage(await get(url, "utf-8", { noCache: true }), url, kind));
  }
  return { pages, posts: pages.flatMap((p) => p.posts) };
}
