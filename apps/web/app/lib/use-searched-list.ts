import { useEffect, useState } from "react";
import { readJsonOrNull } from "./districts";
import { kept } from "./kept";

/** 検索にだけ使う一覧。はじめて検索したときに 1 度だけ読む。戻ったときは、読み終えたものを最初の描画から出す（あとから出すと、戻す位置がずれる）。 */
export function useSearchedList<T extends object>(path: string, query: string): T | "loading" | "failed" {
  const [list, setList] = useState<T | "loading" | "failed">(() => (kept.get(path) as T | undefined) ?? "loading");
  const searching = query.trim() !== "";
  useEffect(() => {
    if (!searching) return;
    const loaded = kept.get(path) as T | undefined;
    if (loaded) {
      setList(loaded);
      return;
    }
    let live = true;
    const url = `/${path}`;
    fetch(url)
      .then((res) => readJsonOrNull<T>(res, url))
      .catch(() => null)
      .then((fetched) => {
        if (fetched) kept.set(path, fetched);
        if (live) setList(fetched ?? "failed");
      });
    return () => {
      live = false;
    };
  }, [searching, path]);
  return list;
}
