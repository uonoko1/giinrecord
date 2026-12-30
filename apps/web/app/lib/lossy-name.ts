/**
 * 字が落ちたまま名簿に寄った氏名（`meta.lossyNameMatches`）を画面へ出すための読み側。
 * `data/assemblies/pref-{2桁}/meta.json` は `/data/` で配信されず、`import.meta.glob` で取り込んだ分しか
 * 画面から読めないので、ここで引く。
 *
 * どれが lossy かは ETL（`packages/etl/src/local-assemblies.ts` の `lossyNameMatchesOf` /
 * `sources/local/name-match.ts` の `isLossyName`）が決める。ここで判定し直さない。
 *
 * `unmatched` とは別物（docs/DATA_CONTRACT.md）: `unmatched` は誰にも突き合わなかった票、こちらは字が落ちたまま本人に突き合わせた票。
 * 後者のほうが利用者から見えにくいので出す。
 */
import type { LocalAssemblyMeta } from "./data-contract";

export type LossyNameMatch = NonNullable<LocalAssemblyMeta["lossyNameMatches"]>[number];

/**
 * 欄が無い議会と、欄はあるがこの議員が載っていない場合を区別しない。
 * どちらも「この議員については記録が無い」で、画面に出すことが同じだから。
 */
export function lossyNameMatchFor(meta: LocalAssemblyMeta | null, memberId: string): LossyNameMatch | null {
  return meta?.lossyNameMatches?.find((m) => m.memberId === memberId) ?? null;
}

export interface LossyNameSummary {
  members: number;
  /** 行の合計。同じ表決を 2 人が数えることがあるので、表決の数ではない */
  rollCalls: number;
  /** 母数（`counts.rollcalls`）。「0 件」と「1 件も読めていない」を同じ出力にしないため */
  totalRollCalls: number;
}

/**
 * meta が無ければ null。「その議会をまだ読んでいない」は 0 件と同じ形にしてはいけない（#757）。
 * 欄が無い議会も母数は返す。0 件だと言い切れる根拠が母数だから。
 */
export function lossyNameSummary(meta: LocalAssemblyMeta | null): LossyNameSummary | null {
  if (!meta) return null;
  const rows = meta.lossyNameMatches ?? [];
  return {
    members: rows.length,
    rollCalls: rows.reduce((n, r) => n + r.rollCalls, 0),
    totalRollCalls: meta.counts.rollcalls,
  };
}
