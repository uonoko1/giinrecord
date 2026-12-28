/**
 * JS 無効でも記録が読めることの検査（#479）。ページを開くのは scripts/browser-check.ts
 * （`javaScriptEnabled: false` の context）で、ここは突き合わせだけ。
 *
 * サイトは `ssr: false` + `prerender` でサーバが無く、ビルド時に書き出した HTML がすべてである。
 * `smoke` は HTML が在ることしか見ないので、中身が空の SPA shell になっても通る。
 *
 * `prerender` の壊れ方とビルドの反応（#479 で実測）:
 *   - `prerender: false`、または loader を持つルートを `prerenderPaths` から外す
 *     → ビルドが "Invalid route exports found when prerendering with `ssr:false`" で落ちる
 *   - `prerenderPaths` が空 → ビルドは通り SPA Mode になる。全ページが 2.5 KB の shell
 *   - loader の無いルート（`/members`）だけを外す → ビルドは通り、そのページだけ消える
 *   - 本文だけが失われる（`.data` と inline script は残る）→ ビルドも通り 200 で返る
 * 後ろ 3 つがこの検査の担当。後ろ 2 つは JS 有効の検査も React #418 や
 * "No result found for routeId" で落ちるが、それでは「記録が読めない」と伝わらない。
 *
 * 「本文 N 文字以上」は閾値の根拠が無いので見ない。`data/` から取った氏名・議案名・日付が
 * 出ていることを見るので、別ページの内容が焼かれた形でも落ちる。
 * 出典の無い記録は出さない原則なので、一次資料へのリンクは本文とは別に見る。
 */

/** ページから読み取った、JS 無効時の DOM の要点。scripts/browser-check.ts が集める。 */
export interface NoJsSnapshot {
  url: string;
  /** `document.body.innerText`。`textContent` と違い `display:none` を含まない */
  text: string;
  /** すべての `<a href>`（絶対 URL に解決済み） */
  hrefs: string[];
  /** `<time datetime>` の値 */
  times: string[];
}

/** そのページに出ていることを求めるもの。`data/` から作る（期待値を手で書かない）。 */
export interface NoJsExpectation {
  /** site-relative なパス（`/members/m_1/`） */
  path: string;
  /** 失敗メッセージに出る */
  label: string;
  /** 本文にそのまま出ていること。空配列は検査が成立していないとして落とす */
  texts: string[];
  times?: string[];
  /** この site-relative なパスへの内部リンクが在ること */
  links?: string[];
  /**
   * 出典として指しているはずの `data/` の `sourceUrl`。`null` なら求めない（一覧ページ）。
   *
   * 期待するホストを allowlist で手書きしない（#479 / #484）。議員の 27% は地方議会の
   * 7 ホストで、`members/index.json` は id 順でないため先頭が地方議員になりうる。そのとき
   * allowlist は読めているページを落として `docker-web` を赤くし、本番リリースを止める。
   * allowlist に無関係なホストを足しても検査は緑のままで、それ自体も固定されていなかった。
   */
  sourceUrl: string | null;
}

export interface NoJsReport {
  checked: number;
  failures: string[];
}

/**
 * 検査するページ数を固定する（#479）。期待値は `data/` の中身ごとに `if` で作られるので、
 * `rollcalls/index.json` が `[]` になると採決の 2 ページが黙って消え、残りだけで緑になる
 * （#451 と同じ「検査が死んでも緑」）。
 *
 * 5 ページ目は存在しない URL（#610）。JS 無効では nginx の SPA shell の「読み込んでいます…」
 * のまま止まるので、404 ページ自体に本文が出ることを見る。
 */
export const NOJS_PAGE_COUNT = 5;

function parseUrl(url: string, base?: string): URL | undefined {
  try {
    return new URL(url, base);
  } catch {
    return undefined;
  }
}

const hostOf = (url: string): string | undefined => parseUrl(url)?.host;

/** 末尾の `/` の有無を吸収する（`/members/m_1` と `/members/m_1/` は同じページ） */
const normalize = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);

function internalPaths(hrefs: string[], origin: string): string[] {
  return hrefs.flatMap((href) => {
    const u = parseUrl(href, origin);
    return u && u.origin === new URL(origin).origin ? [u.pathname] : [];
  });
}

/**
 * `sourceUrl` と同じホストを指すリンク。ホストの厳密一致なので
 * `https://evil.example/?u=www.sangiin.go.jp` のように文字列で含むだけの形は通らない。
 */
export function sourceLinks(hrefs: string[], sourceUrl: string): string[] {
  const want = hostOf(sourceUrl);
  if (want === undefined) return [];
  return hrefs.filter((href) => hostOf(href) === want);
}

/** 集めた DOM と期待値を突き合わせる。失敗には何を期待して何が出ていたかを書く（#451）。 */
export function checkNoJs(got: Map<string, NoJsSnapshot>, expectations: NoJsExpectation[], origin: string): NoJsReport {
  const failures: string[] = [];

  if (expectations.length !== NOJS_PAGE_COUNT) {
    failures.push(
      `検査するページが ${expectations.length} ページしかない（${NOJS_PAGE_COUNT} ページであること）。` +
        `data/ の一部が読めておらず、検査が黙って縮んでいる: ${expectations.map((e) => e.label).join(", ") || "無し"}`,
    );
  }

  for (const e of expectations) {
    const snap = got.get(e.path);
    if (!snap) {
      failures.push(`${e.path}: 開けなかった（JS 無効）`);
      continue;
    }
    const where = `${e.path}（${e.label}）`;

    if (e.texts.length === 0) {
      failures.push(`${where}: 検査する文字列が 0 個（data/ から期待値が取れていない。検査が成立していない）`);
      continue;
    }

    for (const t of e.texts) {
      if (!snap.text.includes(t)) {
        failures.push(`${where}: JS 無効で本文に「${t}」が出ていない（本文 ${snap.text.length} 文字。プリレンダーが中身を書いていない）`);
      }
    }

    for (const t of e.times ?? []) {
      if (!snap.times.includes(t)) {
        failures.push(`${where}: JS 無効で <time datetime="${t}"> が出ていない（出ている datetime: ${snap.times.slice(0, 5).join(", ") || "無し"}）`);
      }
    }

    const paths = internalPaths(snap.hrefs, origin).map(normalize);
    for (const link of e.links ?? []) {
      if (!paths.includes(normalize(link))) {
        failures.push(`${where}: JS 無効で ${link} への内部リンクが無い（内部リンク ${paths.length} 本）`);
      }
    }

    if (e.sourceUrl && sourceLinks(snap.hrefs, e.sourceUrl).length === 0) {
      const host = hostOf(e.sourceUrl) ?? e.sourceUrl;
      failures.push(`${where}: JS 無効で一次資料（${host}）への出典リンクが 1 本も無い（リンク ${snap.hrefs.length} 本）`);
    }
  }

  return { checked: expectations.length, failures };
}
