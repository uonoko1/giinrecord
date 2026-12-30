/**
 * 日付・日時の表示用整形。議決日などの日付は記録の値のまま出す。
 * どのページでもここを使う（rollcall.ts / dataset.ts / member.tsx に重複させない）。
 */

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/;

/** 2026-07-24 → 2026.07.24。日時付きでも日付だけ。日付でなければそのまま返す */
export function formatDate(iso: string): string {
  const m = ISO.exec(iso);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : iso;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** ETL は取得日時を UTC（末尾 Z）で書く。そのまま出すと、日本の朝に取得したものが前の日の夜に見える。 */
function utcToJst(iso: string): string {
  const ms = iso.endsWith("Z") ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(ms) ? iso : new Date(ms + JST_OFFSET_MS).toISOString();
}

/** 2026-08-21T21:00:00Z → 2026.08.22 06:00（日本時間）。時刻が無ければ日付だけ。日付でなければそのまま返す */
export function formatDateTime(iso: string): string {
  const m = ISO.exec(utcToJst(iso));
  if (!m) return iso;
  const [, y, mo, d, h, mi] = m;
  return h ? `${y}.${mo}.${d} ${h}:${mi}` : `${y}.${mo}.${d}`;
}

/** 2028-07-25 → 2028.07。日付でなければそのまま返す */
export function formatYearMonth(iso: string): string {
  const m = ISO.exec(iso);
  return m ? `${m[1]}.${m[2]}` : iso;
}
