/** 議員ページの記録を件名で絞る。一致の規則は採決一覧と同じ searchTitles。 */
import type { TimelineEntry } from "./data-contract";
import type { NamedLaw } from "./law-names";
import { searchTitles } from "./title-search";

const TITLED_KINDS = ["vote", "bill", "stance", "question", "localVote"] as const;
export type TitledEntry = Extract<TimelineEntry, { kind: (typeof TITLED_KINDS)[number] }>;

const isTitled = (kind: string): boolean => (TITLED_KINDS as readonly string[]).includes(kind);
export const hasTitle = (e: TimelineEntry): e is TitledEntry => isTitled(e.kind);

/** 委員会の役職・役職・発言には件名が無い。 */
export const searchableTab = (tab: string): boolean => tab === "all" || isTitled(tab);

/** 件名のある記録がこれより多い議員にだけ、検索欄を出す。 */
export const SEARCH_FROM = 20;

export type FoundRecords = { hits: ReadonlySet<TimelineEntry>; /** どの種類でも、入力をそのまま含む件名は無く、区切った語で見つけた */ split: boolean };

/**
 * 採決一覧が採決・議案・地方の表決を別々に探すのと同じく、記録の種類ごとに探す。まとめて探すと、
 * 質問主意書の件名にそのまま含まれる言葉が、語に区切れば見つかる採決を隠す。
 * タブや賛否で絞る前に探すので、同じ言葉の結果がタブによって変わらない。
 */
export function searchRecords(titled: readonly TitledEntry[], query: string, laws: Record<string, NamedLaw[]> = {}): FoundRecords | null {
  if (query.trim() === "") return null;
  const found = TITLED_KINDS.map((kind) => searchTitles(titled.filter((e) => e.kind === kind), query, (e) => e.title, (e) => laws[e.title])).filter((f) => f.hits.length > 0);
  return { hits: new Set(found.flatMap((f) => f.hits)), split: found.length > 0 && found.every((f) => f.split) };
}

const NUMBERING = /議案|意見書|決議|請願|会|議|第?[0-9]+号|および|ならびに|から|まで|、|[^、]*?委員長報告|\(人事案件\)|各?を?(?:可決|認定|採択|不採択)すべき(?:もの)?(?:とする)?/g;

/** 滋賀県議会の「意見書第18号」「請願第17号を不採択とすべきものとする…委員長報告」のように、何についての案件かが件名に無いもの。 */
export const isOnlyNumbered = (title: string): boolean => /第[0-9０-９]+号/.test(title) && title.normalize("NFKC").replace(NUMBERING, "").trim() === "";

/** いちばん古い記録と新しい記録の日付 */
export function recordedMonths(titled: readonly TitledEntry[]): [from: string, to: string] {
  const dates = titled.map((e) => e.date).sort();
  return [dates[0]!, dates[dates.length - 1]!];
}
