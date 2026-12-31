import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import iconv from "iconv-lite";

const UA = "giinrecord-etl/0.1 (+https://github.com/uonoko1/giinrecord)";
const DEFAULT_CACHE_DIR = new URL("../.cache/", import.meta.url);
// 差し替え口を本番経路に出さない: 本番は常に DEFAULT_CACHE_DIR。
let cacheDirOverride: string | undefined;
const cacheDir = (): URL => (cacheDirOverride ? new URL(`file://${cacheDirOverride}/`) : DEFAULT_CACHE_DIR);
export function setCacheDirForTest(dir: string | undefined): void { cacheDirOverride = dir; }

/**
 * 作り直し（#294）で、最新回次より古い回次の `noCache` 取得をディスクキャッシュから読む。
 *
 * `data/` を消した作り直しは全 22 回次を 1 回の dispatch に渡すしかない（`planSessions` の
 * `carried` は前回出力から作るので、分けると前の chunk が消える。`docs/ops/etl.md`）。
 * ホステッドランナーのジョブ上限 6 時間に対し、実測 359 分で張り付き完走しない。
 *
 * 回次で切る根拠（2026-08-26 実測。`docs/research/committee-speeches.md` の 2026-08-25 実測との差）:
 * 第200〜220回はサンプル 11 回次すべて差分 0、最新の第221回だけ +154。第221回の最新レコードは
 * 2026-02-18 付けで、増分は古い会議録への後からの追記・訂正なので、日付では切れない。
 *
 * 既定で無効: 11 回次 × 24 時間の観測は過去回次が増えない証明ではなく、日次 ETL の鮮度を
 * 変えないため。`etl.yml` は rebuild=yes の経路にだけ立てる。値は `"1"` だけが有効
 * （`"true"` / `"yes"` / `" 1"` では立たない）。
 */
export function cacheClosedSessionsEnabled(): boolean {
  return process.env.ETL_CACHE_CLOSED_SESSIONS === "1";
}

/**
 * この実行の最新回次（`cli.ts` の `memberSession`）。各 source は自分の `session` しか知らないので
 * ここで共有する。未設定なら誰もキャッシュを使わない（回次を推定しない）。
 */
let latest: number | undefined;
export function setLatestSession(session: number | undefined): void { latest = session; }
export function latestSession(): number | undefined { return latest; }

/**
 * 直前の取得がネットワークへ出たか。会議録 API のページング（`kokkai-speeches` /
 * `kokkai-attendance` / `kokkai-committee`）はこれが `true` のときだけ待つ。
 *
 * 間隔を律速するのはリクエストで（NDL の利用条件もリクエストを主語にしている）、命中は
 * リクエストを出さない。参院 22 回次で約 3,751 ページあり、命中でも待つと待ちだけで約 2.1 時間かかる。
 * ETL は並列取得をしないので、逐次前提のモジュール状態でよい。
 */
let hitNetwork = false;
export function lastFetchHitNetwork(): boolean { return hitNetwork; }

/**
 * 回次の分からない取得（衆院名簿のように常に「現在」を返す URL）は古さを判定できないので
 * キャッシュしない（推定しない）。
 */
export function shouldUseCache(o: { enabled: boolean; session?: number; latestSession?: number }): boolean {
  if (!o.enabled) return false;
  if (typeof o.session !== "number" || typeof o.latestSession !== "number") return false;
  return o.session < o.latestSession;
}

/**
 * 取得間隔の下限（#231）。ETL の待ち時間はこのファイルの定数だけで決める。相手は公的機関の
 * 公開情報で、過負荷をかけないことは中立性・信頼性の一部。
 * 衆院・参院・総務省・日本郵便の robots.txt に Crawl-delay は無い（2026-08-25 確認。衆院・参院は
 * robots.txt 自体が 404、総務省は `User-agent: ia_archiver / Disallow: /` のみ）。1 秒未満を
 * 許可された事実が無いので、自ら 1 秒を課す。地方議会（sources/local/polite-fetch.ts）もこの値で運用できている。
 */
export const POLITENESS_FLOOR_MS = 1000;

/** 官公庁サイトの HTML・PDF・zip。 */
export const HTML_INTERVAL_MS = POLITENESS_FLOOR_MS;

/**
 * 国会会議録検索システム API（https://kokkai.ndl.go.jp/api.html）。「4. 利用条件・免責事項」の
 * 明示要求（2026-08-25 確認）:
 *   「機械的なアクセスを行う場合、多重リクエストは避けてください。
 *     また、データを取得し終えてから数秒程度空けて次のリクエストを行うようにしてください。」
 * 「数秒程度」の下限を 2 秒と読む。
 */
export const NDL_API_INTERVAL_MS = 2000;

export interface FetchOpts {
  /** 更新されうるページ。読まないだけで、書き込みはする。 */
  noCache?: boolean;
  /** #294 の判定用。`latestSession` は省けば `setLatestSession` の値。片方でも欠ければキャッシュしない。 */
  session?: number;
  latestSession?: number;
}

/**
 * 一時的な失敗の再試行（#1340）。実測（etl.yml の `Run ETL`、2026-11-11〜13）:
 *   11/11・11/13  `[TypeError: fetch failed] { [cause]: SocketError: other side closed }`
 *   11/12         `Error: HTTP 504 https://www.shugiin.go.jp/.../gian/keika/1DDE08A.htm`
 * `other side closed` は相手が閉じた keep-alive 接続を再利用した典型で、やり直せば通る。間欠的。
 *
 * 500 も一時的に返る: 国会会議録 API が 2026-12-31 に 1 度だけ 500 を返し、40 分の取得が止まった（run 52936717285）。
 * 同じ URL は 1〜2 分後には 200 だった。
 * 再試行しない: 404（「無い」は正常。#103）・他の 4xx・
 * TypeError 以外の例外（AbortError などの中断は意図されたもの）。
 * 再試行は回数を後で数えられるよう、毎回 stderr に 1 行出す。
 */
export const FETCH_MAX_ATTEMPTS = 3;
export const RETRY_STATUSES: ReadonlySet<number> = new Set([500, 502, 503, 504]);
export const GATEWAY_RETRY_INTERVAL_MS = HTML_INTERVAL_MS * 5;

// 差し替え口を本番経路に出さない: 渡さなかった側は globalThis.fetch と実物の sleep。
interface FetchDeps { fetch?: typeof fetch; sleep?: (ms: number) => Promise<unknown> }
let depsOverride: FetchDeps | undefined;
export function setFetchDepsForTest(deps: FetchDeps | undefined): void { depsOverride = deps; }
const doFetch = (url: string, init: RequestInit): Promise<Response> => (depsOverride?.fetch ?? globalThis.fetch)(url, init);
export const doSleep = (ms: number): Promise<unknown> => (depsOverride?.sleep ?? sleep)(ms);

/** undici の `fetch failed` は本当の理由を cause に持つので連ねる。 */
const describeError = (e: unknown): string => {
  if (!(e instanceof Error)) return String(e);
  const cause = e.cause;
  const causeText = cause instanceof Error ? `: ${cause.message}` : cause !== undefined ? `: ${String(cause)}` : "";
  return `${e.name}: ${e.message}${causeText}`;
};

/** 相手の一時的な失敗（500/502/503/504・接続の切断）が、試し直しても続いた。 */
export class TemporaryFetchError extends Error {}

export async function fetchText(url: string, encoding: "utf-8" | "shift_jis" = "utf-8", opts: FetchOpts = {}): Promise<string> {
  const text = await fetchTextOr404(url, encoding, opts);
  if (text === undefined) throw new Error(`HTTP 404 ${url}`);
  return text;
}

/**
 * 404 だけ undefined を返す（#103）。参院の回次別名簿 giin/{N}/giin.htm は第215回以前が 404 で、
 * 「名簿が無い」のは正常。5xx・timeout は障害なので例外のまま。404 はキャッシュしない（公開されたら次回取れる）。
 */
export async function fetchTextOr404(url: string, encoding: "utf-8" | "shift_jis" = "utf-8", opts: FetchOpts = {}): Promise<string | undefined> {
  const dir = cacheDir();
  await mkdir(dir, { recursive: true });
  const key = createHash("sha1").update(url).digest("hex");
  const file = new URL(`${key}.html`, dir);
  const readsCache = !opts.noCache || shouldUseCache({
    enabled: cacheClosedSessionsEnabled(),
    session: opts.session,
    latestSession: opts.latestSession ?? latest,
  });
  if (readsCache) {
    try {
      const cached = await readFile(file, "utf-8");
      hitNetwork = false;
      return cached;
    } catch { /* miss */ }
  }
  hitNetwork = true;
  const res = await fetchWithRetry(url);
  if (res.status === 404) {
    await doSleep(HTML_INTERVAL_MS);
    return undefined;
  }
  if (!res.ok) throw new (RETRY_STATUSES.has(res.status) ? TemporaryFetchError : Error)(`HTTP ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer().catch((e: unknown) => {
    throw new TemporaryFetchError(`body cut off: ${url} (${describeError(e)})`, { cause: e });
  }));
  const text = encoding === "shift_jis" ? iconv.decode(buf, "Shift_JIS") : buf.toString("utf-8");
  // noCache でも書く: 書き控えると、フラグ無しの実行の取得結果を次の作り直しが読めない。
  await writeFile(file, text, "utf-8");
  await doSleep(HTML_INTERVAL_MS);
  return text;
}

/**
 * 最後に得た Response を返す（500/502/503/504 も含む。ステータスの判定は呼び出し側）。
 * TypeError 以外の例外と、試し尽くした TypeError は URL と試行回数を付けて投げる。
 */
export async function fetchWithRetry(url: string): Promise<Response> {
  const retries = FETCH_MAX_ATTEMPTS - 1;
  const note = (attempt: number, reason: string): void => {
    process.stderr.write(`fetch: retry ${attempt}/${retries} ${url} (${reason})\n`);
  };
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await doFetch(url, { headers: { "User-Agent": UA } });
    } catch (e) {
      const reason = describeError(e);
      if (e instanceof TypeError && attempt < FETCH_MAX_ATTEMPTS) {
        note(attempt, reason);
        await doSleep(HTML_INTERVAL_MS);
        continue;
      }
      throw new (e instanceof TypeError ? TemporaryFetchError : Error)(`fetch failed after ${attempt} attempt(s): ${url} (${reason})`, { cause: e });
    }
    if (RETRY_STATUSES.has(res.status) && attempt < FETCH_MAX_ATTEMPTS) {
      note(attempt, `HTTP ${res.status}`);
      await doSleep(GATEWAY_RETRY_INTERVAL_MS);
      continue;
    }
    return res;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
