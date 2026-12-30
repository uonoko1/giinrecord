import { Link } from "react-router";
import { InstallLink } from "../InstallLink";

/** 閲覧時に記録する情報の説明はこの節に書かず、/privacy に置く（#167）。 */
export function PoliciesSection() {
  return (
    <section id="policies" className="section" aria-labelledby="policies-heading">
      <h2 id="policies-heading" className="section__title">
        規約とプライバシー
      </h2>
      <p className="body">利用の条件と、閲覧時に記録する情報の範囲は、次のページに書いています。</p>
      <div className="links">
        <Link to="/terms">利用規約</Link>
        <Link to="/privacy">プライバシーポリシー</Link>
      </div>
      <InstallLink />
    </section>
  );
}
