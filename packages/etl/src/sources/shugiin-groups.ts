import { parse } from "node-html-parser";
import { fetchText } from "../fetch.ts";

/** 会派名及び会派別所属議員数。同名の `syu/kaiha_m.htm` は令和8年2月18日現在のまま更新されていないので使わない。 */
export const GROUP_LIST_URL = "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/shiryo/kaiha_m.htm";

/** 公式の一覧の、会派略称 → 会派名。 */
export type OfficialGroupNames = ReadonlyMap<string, string>;
const NONE: OfficialGroupNames = new Map();

export const fetchOfficialGroupNames = async (): Promise<OfficialGroupNames> => parseOfficialGroupNames(await fetchText(GROUP_LIST_URL, "shift_jis", { noCache: true }));

/** 無所属の行には略称が無い。ほかの行が読めないときは例外にする。 */
export function parseOfficialGroupNames(html: string): OfficialGroupNames {
  const names = new Map<string, string>();
  for (const cell of parse(html).querySelectorAll("td.kaiha")) {
    const [name, abbreviation, size] = cell.closest("tr")!.querySelectorAll("td").map((td) => td.text.replace(/[\s　]+/g, ""));
    if (name === "無所属" || name.startsWith("欠員") || name === "計") continue;
    if (!name || !abbreviation || !/^\d+(（\d+）)?$/.test(size ?? "") || names.has(abbreviation)) throw new Error(`会派の一覧を読めない行がある（${name}）: ${GROUP_LIST_URL}`);
    names.set(abbreviation, name);
  }
  if (names.size === 0) throw new Error(`会派の一覧に会派が無い: ${GROUP_LIST_URL}`);
  return names;
}

/**
 * 衆議院 会派の略称 → 正式名称。出典は GROUP_LIST_URL（令和8年12月28日現在、2027-01-01 確認）。
 * ここに無い会派は、日次が公式の一覧から正式名称を引く。それでも足すのは、後で改称されたときに移籍と取り違えないため。
 * 一覧と食い違うと、日次の最後の照合（session-check-cli.ts）が赤になる。
 * どちらにも無い略称は原文のまま公開し、data/unmatched-groups.json に列挙する（ETL は止めない）。
 */
export const SHUGIIN_GROUPS: Readonly<Record<string, string>> = {
  自民: "自由民主党・無所属の会",
  中道: "中道",             // 第222回から。第221回までは SHUGIIN_GROUP_FORMER_NAMES
  維新: "日本維新の会",
  国民: "国民民主党・無所属クラブ",
  立憲: "立憲民主党・無所属",
  参政: "参政党",
  みらい: "チームみらい",
  共産: "日本共産党",
  志士: "志士の会",
  無: "無所属",
};

/**
 * 略称 → 改称前の正式名称。名簿は常に「現在」なので SHUGIIN_GROUPS には今の名前だけを置き、過ぎた回次の term は当時の名前のまま残る。
 * 第222回の経過ページ（会派態度の載る 29 件すべて）は「中道」「志士の会」と書く
 * （https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/kaiji222.htm 、2026-12-29 確認）。公式の一覧の会派名も「中道」。
 */
export const SHUGIIN_GROUP_FORMER_NAMES: Readonly<Record<string, string>> = {
  中道: "中道改革連合・無所属",
};

const FULL_NAMES: ReadonlySet<string> = new Set([...Object.values(SHUGIIN_GROUPS), ...Object.values(SHUGIIN_GROUP_FORMER_NAMES)]);

/** 名簿セルの文字列（略称または既に正式名称）を正式名称に解決する。解決できなければ原文をそのまま返す（事実を隠さない）。 */
export function resolveShugiinGroup(cell: string, official = NONE): string {
  return SHUGIIN_GROUPS[cell] ?? official.get(cell) ?? cell;
}

/** 公式の一覧のうち、対応表に無いか、名前が違うもの。 */
export const groupsToRecord = (official: OfficialGroupNames): string[] =>
  [...official].filter(([abbreviation, name]) => SHUGIIN_GROUPS[abbreviation] !== name).map(([abbreviation, name]) => `${abbreviation}＝${name}`);

const CURRENT_NAMES: ReadonlyMap<string, string> = new Map(Object.entries(SHUGIIN_GROUP_FORMER_NAMES).map(([abbreviation, former]) => [former, SHUGIIN_GROUPS[abbreviation]]));
const currentName = (group: string): string => CURRENT_NAMES.get(resolveShugiinGroup(group)) ?? resolveShugiinGroup(group);

/** 同じ会派か。略称と、対応表にある改称の前後は同じ会派とみなす。 */
export const isSameShugiinGroup = (a: string, b: string): boolean => currentName(a) === currentName(b);

/** 対応表か公式の一覧の正式名称か（略称・未知の文字列は false）。 */
export function isKnownShugiinGroup(name: string, official = NONE): boolean {
  return FULL_NAMES.has(name) || [...official.values()].includes(name);
}
