import { REPO_URL } from "../lib/site";
import { InstallLink } from "./InstallLink";
import { ThemeToggle } from "./ThemeToggle";
import "../styles/pages.css";

/** 内部リンクが素の <a> なのは、ルーター文脈なしでも描画できるため（遷移先はプリレンダー済み）。 */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <nav className="site-footer__links" aria-label="サイト情報">
        <a href="/about">このデータについて</a>
        <a href="/coverage">収録範囲</a>
        <a href="/terms">利用規約</a>
        <a href="/privacy">プライバシーポリシー</a>
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
          GitHub
        </a>
        <InstallLink />
      </nav>
      {/* ヘッダはページごとに作りが違い CoverBrand の意匠を崩すので、テーマ切替は全ページ共通のここに置く。 */}
      <div className="site-footer__theme">
        <ThemeToggle />
      </div>
      <p className="site-footer__note">議員レコード ・ コード: MIT ・ データ: CC BY 4.0</p>
    </footer>
  );
}
