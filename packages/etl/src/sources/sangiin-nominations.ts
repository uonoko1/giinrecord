import type { Nomination } from "@seiji-kiroku/shared";
import { fetchText } from "../fetch.ts";
import { tallyMismatch } from "../nominations.ts";
import { fetchBytes } from "./districts/fetch.ts";
import { readPages, type Item } from "./local/pdf-table.ts";
import { parseNominationList, RollCallParseError, voteListUrl, type RollCallListItem } from "./sangiin-votes.ts";

/**
 * 参議院本会議の内閣総理大臣の指名。会議録の検索用 API は投票者の氏名を省く（「本号末尾に掲載」）ので、投票結果の PDF から読む。
 * PDF は、得票の一覧のあと、投票先 → 会派（票数） → 氏名（1 行 4 人）の順に並ぶ（第219・221回の 4 本で 2026-12-31 確認）。
 */
export async function listNominations(session: number): Promise<RollCallListItem[]> {
  return parseNominationList(await fetchText(voteListUrl(session), "utf-8", { noCache: true, session }), session);
}

/** 読めない PDF は載せずに `onUnread` へ渡し、残りを返す。 */
export async function fetchSangiinNominations(session: number, onUnread: (e: RollCallParseError) => void): Promise<Nomination[]> {
  const out: Nomination[] = [];
  for (const { href } of await listNominations(session)) {
    try {
      out.push(await parseNominationPdf(await fetchBytes(href), href, session));
    } catch (e) {
      if (!(e instanceof RollCallParseError)) throw e;
      onUnread(e);
    }
  }
  return out;
}

/** 氏名の列の左端と幅（pt）。氏と名が離れた文字として入っているので、列で 1 人にまとめる。 */
const NAMES_LEFT = 100;
const NAME_WIDTH = 102.4;
const ROW_GAP = 3;

const CAST = /^(?:(.+)君に投票した者の氏名|(無効|白票))$/;
const GROUP = /^（(.+?)([０-９]+)票）$/;
const TALLY = /^(?:(.+)君|(無効|白票))([０-９]+)票$/;
const DATE = /^([０-９]{4})年([０-９]{1,2})月([０-９]{1,2})日$/;

export async function parseNominationPdf(bytes: Buffer, sourceUrl: string, session: number): Promise<Nomination> {
  return parseNominationPages(await readPages(bytes), sourceUrl, session);
}

export function parseNominationPages(pages: readonly { items: readonly Item[] }[], sourceUrl: string, session: number): Nomination {
  const rows = pages.flatMap((page) => rowsOf(page.items));
  const texts = rows.map((row) => row.map((i) => i.str.trim()).join(""));
  const fail = (message: string): never => { throw new RollCallParseError(message, sourceUrl); };
  const find = (re: RegExp) => texts.map((t) => re.exec(t)).find((m) => m !== null);

  const recorded = find(/^第([０-９]+)回国会$/);
  if (!recorded || digits(recorded[1]) !== session) fail(`第${session}回国会の PDF ではありません`);
  const [, year, month, day] = find(DATE) ?? fail("日付が取得できません");
  const titleRow = rows[texts.findIndex((t) => t.startsWith("内閣総理大臣の指名"))] ?? fail("見出しが取得できません");
  const total = find(/^投票総数([０-９]+)票/) ?? fail("投票総数が取得できません");
  const outcome = find(/^※(.+)$/);

  const nomination: Nomination = {
    id: sourceUrl.split("/").pop()!.replace(/\.pdf$/i, ""), house: "sangiin", session,
    date: [digits(year), ...[month, day].map((n) => String(digits(n)).padStart(2, "0"))].join("-"),
    title: titleRow.map((i) => i.str.trim()).join("　"), total: digits(total[1]),
    tallies: texts.flatMap((t) => {
      const [, name, other, count] = TALLY.exec(t) ?? [];
      return count ? [{ ballot: name ?? other, count: digits(count) }] : [];
    }),
    votes: parseBallots(rows, texts, fail), ...(outcome ? { outcomeText: outcome[1] } : {}), sourceUrl,
  };
  const mismatch = tallyMismatch(nomination);
  return mismatch ? fail(mismatch) : nomination;
}

function parseBallots(rows: readonly Item[][], texts: readonly string[], fail: (message: string) => never): Nomination["votes"] {
  const votes: Nomination["votes"] = [];
  let ballot: string | undefined;
  let group: { name: string; until: number } | undefined;
  const closeGroup = () => { if (group && votes.length !== group.until) fail(`「${ballot}」の会派「${group.name}」の票数と氏名の数が違います`); };
  for (const [i, text] of texts.entries()) {
    const cast = CAST.exec(text);
    const head = GROUP.exec(text);
    if (cast || head) closeGroup();
    if (cast) { ballot = cast[1] ?? cast[2]; group = undefined; continue; }
    if (!ballot) continue;
    if (head) { group = { name: head[1], until: votes.length + digits(head[2]) }; continue; }
    const { name } = group ?? fail(`会派の無い行があります: ${text}`);
    votes.push(...cellsOf(rows[i]).map((nameText) => ({ memberId: "", nameText, group: name, ballot: ballot! })));
  }
  closeGroup();
  return votes;
}

/** 同じ高さの文字を 1 行にする。上から下、左から右。 */
function rowsOf(items: readonly Item[]): Item[][] {
  const rows: Item[][] = [];
  for (const item of [...items].sort((a, b) => b.y - a.y)) {
    const row = rows.at(-1);
    if (row && row[0].y - item.y < ROW_GAP) row.push(item);
    else rows.push([item]);
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x));
}

function cellsOf(row: readonly Item[]): string[] {
  const cells = new Map<number, string[]>();
  for (const { x, str } of row) {
    const column = Math.floor((x - NAMES_LEFT) / NAME_WIDTH);
    cells.set(column, [...(cells.get(column) ?? []), str.trim()]);
  }
  return [...cells.values()].map((parts) => parts.join(" "));
}

const digits = (s: string): number => Number(s.normalize("NFKC"));
