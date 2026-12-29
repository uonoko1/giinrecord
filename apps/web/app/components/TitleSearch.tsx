import { useId } from "react";
import { normalizeForSearch } from "../lib/member-search";

/** 空白で区切った語をすべて含むか。全角と半角、かなとカナの違いは無視する。 */
export function matchesTitle(text: string, query: string): boolean {
  const target = normalizeForSearch(text);
  return query.split(/\s+/).every((word) => target.includes(normalizeForSearch(word)));
}

/** 採決・表決の一覧を案件名で絞る欄（国会と地方で共通）。JavaScript が無いと動かないので、その環境では CSS で隠す。 */
export function TitleSearch({
  label,
  placeholder,
  scope,
  query,
  onQuery,
  shown,
  total,
}: {
  label: string;
  placeholder: string;
  /** 探した範囲（「三重県議会の表決」）。0 件のとき、何の中に無かったのかを示す */
  scope: string;
  query: string;
  onQuery: (query: string) => void;
  shown: number;
  total: number;
}) {
  const id = useId();
  const all = `${scope} ${total.toLocaleString("ja-JP")} 件`;
  return (
    <div className="title-search">
      <label className="title-search__label" htmlFor={id}>
        {label}
      </label>
      <input id={id} type="search" className="title-search__input" value={query} onChange={(e) => onQuery(e.target.value)} placeholder={placeholder} autoComplete="off" />
      <p className="note" role="status">
        {query.trim() !== "" &&
          (shown === 0 ? `${all}に、${label}が「${query}」に一致するものはありません。` : `「${query}」に一致 ${shown.toLocaleString("ja-JP")} 件（${all}のうち）`)}
      </p>
    </div>
  );
}
