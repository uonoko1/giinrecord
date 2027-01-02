import { type ReactNode, useId } from "react";

const NOT_FOUND_HINT = "正式な件名で載せているので、ニュースの呼び名では見つからないことがあります。件名に入っていそうな短い語でさがしてください。";

/** 採決・表決の一覧を案件名で絞る欄（国会と地方で共通）。JavaScript が無いと動かないので、その環境では、発言のさがし方のほかを CSS で隠す。 */
export function TitleSearch({
  label,
  placeholder,
  scope,
  query,
  onQuery,
  shown,
  split,
  total,
  below = [],
  pending = false,
  children,
}: {
  label: string;
  placeholder: string;
  /** 探した範囲（「三重県議会の表決」）。0 件のとき、何の中に無かったのかを示す */
  scope: string;
  query: string;
  onQuery: (query: string) => void;
  shown: number;
  /** 入力をそのまま含むものは無く、区切った語をすべて含むものを出している */
  split: boolean;
  total: number;
  /** 一覧の下に分けて出しているもののうち、一致した件数 */
  below?: readonly { what: string; count: number }[];
  /** まだ読み終えていない一覧があり、0 件とは言い切れない */
  pending?: boolean;
  /** 入力欄のすぐ下に出すもの。結果の件数は行数が変わるので、その上に置く */
  children?: ReactNode;
}) {
  const id = useId();
  const found = below.filter((b) => b.count > 0).map((b) => `${b.what}には ${b.count.toLocaleString("ja-JP")} 件`);
  const all = `${scope} ${total.toLocaleString("ja-JP")} 件`;
  return (
    <div className="title-search" id="title-search">
      <label className="title-search__label" htmlFor={id}>
        {label}
      </label>
      <input id={id} type="search" className="title-search__input" value={query} onChange={(e) => onQuery(e.target.value)} placeholder={placeholder} autoComplete="off" />
      {children}
      <p className="note" role="status">
        {query.trim() !== "" &&
          (shown === 0
            ? pending
              ? `「${query}」をさがしています。`
              : `${all}に、${label}が「${query}」に一致するものはありません。${found.length > 0 ? `${found.join("、")}あり、下に出しています。` : NOT_FOUND_HINT}`
            : `${split ? `「${query}」と続けて書いた${label}はありません。語に区切ると一致` : `「${query}」に一致`} ${shown.toLocaleString("ja-JP")} 件（${all}のうち）`)}
      </p>
    </div>
  );
}
