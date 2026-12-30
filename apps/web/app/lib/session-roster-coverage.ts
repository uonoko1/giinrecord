/**
 * `meta.sessionRosterCoverage`（会期ごとに、名簿がその会期をどれだけ写しているか）を画面へ出す読み側（#951）。
 *
 * 一般選挙の境をまたぐと、票は今の名簿に黙って寄る。奈良では境の向こうの 2,952 票のうち 1,656 票（56.1%）が
 * 2026 年の名簿に寄り、再選した本人か同姓同名の別人かが出力から 1 バイトも区別できなかった（#950、#569）。
 * 既存の守りは 4 つとも黙る。#928（`rosterAsOf` の窓）は境の直前なら 1 任期の内側、`unmatched` は寄ってしまうので出ない、
 * `lossyNameMatches` は字が落ちていない、`sourceConflict` は一次資料どうしが食い違っていない。
 *
 * 判定はここに無い。何を数えるかは ETL（`packages/etl/src/local-assemblies.ts` の `sessionRosterCoverageOf`）が決め、
 * ここは `meta.json` が書いた行を引くだけである。画面に出すのは、`git clone` した人にしか読めない記録を作らないため
 * （#800。`lossyNameMatches` が 1 度そうなった）。
 *
 * 誰が誰に替わったかは書かない（推定であり #569 が禁じる）。「選挙があった」とも書かない。
 * 選挙かまとまった辞職かは、我々の一次資料からは区別できない。
 */
import type { LocalAssemblyMeta } from "./data-contract";

export type SessionRosterCoverage = LocalAssemblyMeta["sessionRosterCoverage"][number];

/**
 * `seatsChanged` がこの数以上の会期を画面で名指しする。ETL の `SEATS_CHANGED_FLAG` と同じ値。
 *
 * 「ここから先は選挙だ」という線ではなく、今までに実際に起きた幅の外という線である。
 * 実測 2026-12-29（本番 `data/` の 16 議会 195 会期）で `seatsChanged` の最大は 5（滋賀）、10 以上は 0 件。
 * 0 件は「境が無い」ではない（#990 / #1007）。11 県の境を測り直すと、
 * 測れた 8 県のうち 2 県（秋田 9・佐賀 4）の境がこの線の下にある。
 *
 * 値を ETL と web の 2 か所に持つのは、`packages/shared` が型だけで定数を持たないため（`DIET_ASSEMBLY_IDS` と同じ形）。
 * ずれたら `session-roster-coverage.test.ts` が落ちる。
 */
export const SEATS_CHANGED_FLAG = 10;

export interface SessionRosterCoverageSummary {
  /** 見た会期の数（母数。#757） */
  sessions: number;
  flagged: SessionRosterCoverage[];
  /** 会期が 0 なら 0 */
  maxSeatsChanged: number;
  /** `counts.members`。`seatsChanged` はこれと並べないと読めない */
  rosterSize: number;
}

/**
 * meta が無ければ null。「0 件」ではなく「その議会をまだ読んでいない」なので、0 と同じ形にしない（#757）。
 * 印が 0 件の議会でも返す。母数が無ければ「0 件」に意味が無い。
 */
export function sessionRosterCoverageSummary(meta: LocalAssemblyMeta | null): SessionRosterCoverageSummary | null {
  if (!meta?.sessionRosterCoverage) return null;
  const rows = meta.sessionRosterCoverage;
  return {
    sessions: rows.length,
    flagged: rows.filter((r) => r.seatsChanged >= SEATS_CHANGED_FLAG),
    maxSeatsChanged: rows.reduce((n, r) => Math.max(n, r.seatsChanged), 0),
    rosterSize: meta.counts.members,
  };
}
