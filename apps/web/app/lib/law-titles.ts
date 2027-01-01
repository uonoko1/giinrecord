/**
 * 国会の件名に書かれた法律の、略称と別の名称。議員ページの検索を、採決一覧の検索と同じ規則にする。
 * ビルドスクリプト（scripts/law-titles.ts）が書き、ブラウザは検索したときだけ取りに行く。
 */
import type { LawAbbreviations } from "@seiji-kiroku/shared";
import { type NamedLaw, withLaws } from "./law-names";

export const LAW_TITLES_PATH = "data/laws/by-title.json";

export type LawTitlesFile = Partial<Pick<LawAbbreviations, "source">> & { titles: Record<string, NamedLaw[]> };

export function lawTitlesFile(titles: readonly string[], file: LawAbbreviations | null): LawTitlesFile {
  const rows = withLaws([...new Set(titles)].map((title) => ({ title })), file);
  return { source: file?.source, titles: Object.fromEntries(rows.flatMap(({ title, laws }) => (laws ? [[title, laws]] : []))) };
}
