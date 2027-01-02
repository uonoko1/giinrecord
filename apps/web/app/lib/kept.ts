import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { useLocation } from "react-router";

/**
 * 「戻る」で前の画面を出し直すための控え。打った言葉が入るので、URL にも、ブラウザの保存領域（履歴の state を含む）にも書かない
 * （プライバシーポリシーの「ブラウザに保存するもの」に無い）。変数なので、再読み込みするかタブを閉じると消える。
 */
export const kept = new Map<string, unknown>();

const recall = <T>(id: string, otherwise: T): T => (kept.has(id) ? (kept.get(id) as T) : otherwise);

/** `useState` と同じ。ただし、履歴の同じ場所へ戻ったときは、離れたときの値から始める。リンクで新しく開いたときは `initial`。 */
export function useKeptState<T>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const { key, pathname, search, hash } = useLocation();
  // `<a href="#…">` で積まれた履歴は key がどれも "default" になるので、hash でも分ける。
  const id = `${key} ${pathname}${hash} ${name}`;
  const [value, setValue] = useState<T>(() => recall(id, initial));
  const page = pathname + search;
  const [shown, setShown] = useState(page);
  // 部品が残ったまま URL だけが変わって、戻ったとき。描いたあとに直すと、前の高さのまま位置が戻される。
  // ページ内のリンクでは画面が変わらないので、いまの値のままにする。
  if (shown !== page) {
    setShown(page);
    setValue(recall(id, value));
  }
  useEffect(() => {
    kept.set(id, value);
  }, [id, value]);
  return [value, setValue];
}

/** 打った言葉を、リンクの先の画面へ渡す。履歴の state に残すのは、控えを引くための番号だけ。 */
export function useHandOver(words: string) {
  const [ticket] = useState(() => `handed ${Math.random()}`);
  return { state: { ticket }, onClick: () => void kept.set(ticket, words) };
}

/** 渡された言葉。再読み込みして控えが消えたあとや、渡されずに開いたときは undefined。 */
export const handedWords = (state: { ticket?: string } | null) => kept.get(state?.ticket ?? "") as string | undefined;
