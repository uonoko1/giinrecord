/**
 * 地方議会の表決の件名。採決一覧の検索で、国会の採決とは分けて出す。
 * ビルドスクリプト（scripts/local-titles.ts）が書き、ブラウザは検索したときだけ取りに行く。
 */
import type { Assembly, LocalRollCallSummary } from "@seiji-kiroku/shared";
import { voteSubjectNote, voteSubjectOf } from "./vote-subject";

export const LOCAL_TITLES_PATH = "data/assemblies/rollcall-titles.json";

/** 配る形。キー名を 1 万回くり返さない。 */
type TitleRow = [id: string, title: string, date: string, kind: string, result: string, note?: string];
export type LocalTitlesFile = [assemblyId: string, name: string, rows: TitleRow[]][];

export interface LocalTitle {
  id: string;
  assemblyId: string;
  assembly: string;
  title: string;
  date: string;
  kind: string;
  result: string;
  /** 賛否の対象が議案そのものでないときの注記 */
  note?: string;
}

function titleRow(r: LocalRollCallSummary): TitleRow {
  const row: TitleRow = [r.id, r.title, r.date, r.kind, r.resultAbsent ? "結果は一次資料に記載がありません" : r.result];
  const note = voteSubjectNote(voteSubjectOf(r));
  if (note !== null) row[5] = note;
  return row;
}

/** 出典の無い行は、議会ごとの一覧と同じく出さない。 */
export function localTitlesFile(assemblies: readonly { assembly: Pick<Assembly, "id" | "name">; rollCalls: readonly LocalRollCallSummary[] }[]): LocalTitlesFile {
  return assemblies.map(({ assembly, rollCalls }) => [assembly.id, assembly.name, rollCalls.filter((r) => r.sourceUrl.startsWith("https://")).map(titleRow)]);
}

/** 議会をまたいで新しい順。 */
export function localTitles(file: LocalTitlesFile): LocalTitle[] {
  return file
    .flatMap(([assemblyId, assembly, rows]) => rows.map(([id, title, date, kind, result, note]): LocalTitle => ({ id, assemblyId, assembly, title, date, kind, result, note })))
    .sort((a, b) => b.date.localeCompare(a.date));
}
