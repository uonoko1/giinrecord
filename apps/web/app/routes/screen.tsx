import { type MetaArgs, Outlet } from "react-router";
import { isMissing, LoadError } from "../components/LoadError";
import { SITE_NAME } from "../lib/seo";

/** すべてのページの親。root に ErrorBoundary を置くと、失敗のたびに <html> ごと作り直され、選んだ明暗が外れる。 */
export default function Screen() {
  return <Outlet />;
}

export function meta({ error }: MetaArgs) {
  if (!error) return [];
  return [{ title: `${isMissing(error) ? "ページが見つかりません" : "ページを読み込めませんでした"} ・ ${SITE_NAME}` }, { name: "robots", content: "noindex" }];
}

export { LoadError as ErrorBoundary };
