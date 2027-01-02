import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import "./styles/tokens.css";
import "./styles/load-error.css";
import { EarlyActions } from "./components/EarlyActions";
import { THEME_STORAGE_KEY } from "./components/ThemeToggle";
import { WebFonts } from "./components/WebFonts";
import { BRAND } from "./lib/brand-colors";
import { earlyActionsInit } from "./lib/early-actions";
import { installPromptInit } from "./lib/install-prompt";
import { robotsMeta, SITE_NAME, siteOrigin } from "./lib/seo";

/** staging のビルドだけ全ページ noindex（#939）。 */
const robots = robotsMeta(siteOrigin());

/**
 * フォントは自サイト配信（#168。scripts/fonts.ts が unicode-range で分割して public/fonts/ に置く）。
 * 閲覧で Google に何も送らない。CSP は font-src 'self'。
 */
export const FONTS_CSS_HREF = "/fonts/fonts.css";

export function links() {
  return [
    // #129: ダーク対応の SVG を優先し、ICO は旧ブラウザ向け。PNG/ICO は scripts/brand-assets.ts がビルド時に作る
    { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
    { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
    { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
    { rel: "manifest", href: "/site.webmanifest" },
  ];
}

/** 各ルートの meta() は親の meta を継がないので、head に直接書く。 */
export const THEME_COLOR = BRAND.ink;

/** ハイドレーション前に付けないと、保存済みテーマが一瞬ちらつく。 */
const themeInit = `try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

/** skip link の飛び先。shell が 1 つ持てば、ルートごとの <main> に id を振らずに済む。 */
const MAIN_ID = "main";

/**
 * Root と HydrateFallback の両方が描く。React Router は HydrateFallback を Root の **代わりに** 描く
 * （Outlet の中身の差し替えではない）ので、片方だけが shell を持つと SPA モードのビルドが
 * `Did you forget to include <Scripts/>` で落ちる。
 */
function Document({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content={THEME_COLOR} />
        {robots && <meta name={robots.name} content={robots.content} />}
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
        {/* #191: beforeinstallprompt をハイドレーション前に捕捉し、ブラウザの自動インストール案内を止める */}
        <script dangerouslySetInnerHTML={{ __html: installPromptInit }} />
        <script dangerouslySetInnerHTML={{ __html: earlyActionsInit }} />
        <Meta />
        <Links />
      </head>
      <body>
        {/*
          Issue 394: 無いとキーボード利用者はページを開くたびにヘッダのリンクを全部たどる（議員ページはタブ 6 つの手前も）。
          body の先頭なので Tab 1 回で届き、フォーカス時だけ見える（pages.css）。
          axe はこれを要求しない（本番 13 ページで違反 0 件）ので、検査に頼らず置いている。
        */}
        <a className="skip-link" href={`#${MAIN_ID}`}>
          本文へ移動
        </a>
        <div id={MAIN_ID} tabIndex={-1}>
          {children}
        </div>
        <EarlyActions />
        <ScrollRestoration />
        <Scripts />
        {/* head に置くと、書体の一覧（約 320 KB、圧縮後 約 40 KB）が届くまで本文が描かれない。ここなら端末の書体で先に読める */}
        <WebFonts href={FONTS_CSS_HREF} />
      </body>
    </html>
  );
}

/**
 * Issue #325: 定義しないと React Router の既定のフォールバックが使われ、プリレンダー無しのページ
 * （/__spa-fallback.html）が `<html lang="en">` / `<title>Loading...</title>` になり、
 * 本番のコンソールに `💿 Hey developer …` を出す。
 */
export function HydrateFallback() {
  return (
    <Document>
      <main className="page" aria-busy="true">
        <p className="note">読み込んでいます…</p>
      </main>
    </Document>
  );
}

/**
 * nginx はこの shell を 404 の本文としても返す（deploy/nginx/site.conf の error_page。#325）ので、
 * <title> にサイト名（外形監視 probe.sh が検査する）と noindex が要る。
 */
export function meta() {
  return [{ title: SITE_NAME }, { name: "robots", content: "noindex" }];
}

export default function Root() {
  return (
    <Document>
      <Outlet />
    </Document>
  );
}
