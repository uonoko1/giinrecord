/**
 * 衆議院 会派の略称 → 正式名称。
 * 略称は議員一覧（syu/{n}giin.htm）に、正式名称は会派名及び会派別所属議員数（syu/kaiha_m.htm）に現れる。
 * 出典: https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/kaiha_m.htm （令和8年2月18日現在、2026-08-23 確認）
 * 会派は選挙・離合集散で変わるため、新しい略称が出たらここに追記する（テストが kaiha_m のフィクスチャと突き合わせる）。
 * 未知の略称は resolveShugiinGroup が原文のまま返し、data/unmatched-groups.json に列挙される（ETL は止めない）。
 */
export const SHUGIIN_GROUPS: Readonly<Record<string, string>> = {
  自民: "自由民主党・無所属の会",
  中道: "中道",             // 第222回から。第221回までは SHUGIIN_GROUP_FORMER_NAMES
  維新: "日本維新の会",
  国民: "国民民主党・無所属クラブ",
  参政: "参政党",
  みらい: "チームみらい",
  共産: "日本共産党",
  志士: "志士の会",
  無: "無所属",
};

/**
 * 略称 → 改称前の正式名称。名簿は常に「現在」なので SHUGIIN_GROUPS には今の名前だけを置き、過ぎた回次の term は当時の名前のまま残る。
 * 第222回の経過ページ（会派態度の載る 29 件すべて）は「中道」「志士の会」と書く
 * （https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/kaiji222.htm 、2026-12-29 確認。kaiha_m.htm は令和8年2月18日現在のまま）。
 */
export const SHUGIIN_GROUP_FORMER_NAMES: Readonly<Record<string, string>> = {
  中道: "中道改革連合・無所属",
};

const FULL_NAMES: ReadonlySet<string> = new Set([...Object.values(SHUGIIN_GROUPS), ...Object.values(SHUGIIN_GROUP_FORMER_NAMES)]);

/** 名簿セルの文字列（略称または既に正式名称）を正式名称に解決する。解決できなければ原文をそのまま返す（事実を隠さない）。 */
export function resolveShugiinGroup(cell: string): string {
  return SHUGIIN_GROUPS[cell] ?? cell;
}

const CURRENT_NAMES: ReadonlyMap<string, string> = new Map(Object.entries(SHUGIIN_GROUP_FORMER_NAMES).map(([abbreviation, former]) => [former, SHUGIIN_GROUPS[abbreviation]]));
const currentName = (group: string): string => CURRENT_NAMES.get(resolveShugiinGroup(group)) ?? resolveShugiinGroup(group);

/** 同じ会派か。略称と、対応表にある改称の前後は同じ会派とみなす。 */
export const isSameShugiinGroup = (a: string, b: string): boolean => currentName(a) === currentName(b);

/** 対応表の正式名称か（略称・未知の文字列は false）。 */
export function isKnownShugiinGroup(name: string): boolean {
  return FULL_NAMES.has(name);
}
