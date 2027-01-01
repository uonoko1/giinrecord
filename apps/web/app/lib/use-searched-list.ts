import { useEffect, useState } from "react";
import { readJsonOrNull } from "./districts";

/** 検索にだけ使う一覧。はじめて検索したときに 1 度だけ読む。 */
export function useSearchedList<T extends object>(path: string, query: string): T | "loading" | "failed" {
  const [list, setList] = useState<T | "loading" | "failed">("loading");
  const searching = query.trim() !== "";
  useEffect(() => {
    if (!searching) return;
    let live = true;
    const url = `/${path}`;
    fetch(url)
      .then((res) => readJsonOrNull<T>(res, url))
      .catch(() => null)
      .then((loaded) => live && setList(loaded ?? "failed"));
    return () => {
      live = false;
    };
  }, [searching, path]);
  return list;
}
