import type { ShouldRevalidateFunctionArgs } from "react-router";

/** 選挙区を選ぶとクエリだけが変わる。読み直しても同じデータなので、取りに行かない。 */
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs): boolean {
  return currentUrl.pathname !== nextUrl.pathname && defaultShouldRevalidate;
}
