import type { LawAbbreviations } from "@seiji-kiroku/shared";
import { formatDateTime } from "../lib/format";
import type { WithLaws } from "../lib/law-names";
import { matchedLawNames } from "../lib/title-search";

/** 件名に無い語で見つかった行に、どの略称や名称で見つかったのかと、それが載っている法律のページを出す。 */
export function MatchedLawNames({ title, laws, query }: WithLaws & { title: string; query: string }) {
  return matchedLawNames(title, laws, query).map(({ kind, name, path }) => (
    <p key={`${path}${name}`} className="matched-law-name">
      {kind}「{name}」（
      <a href={`https://laws.e-gov.go.jp/law/${path}`} target="_blank" rel="noopener noreferrer">
        e-Gov法令検索
      </a>
      ）
    </p>
  ));
}

export function LawNameSource({ source }: { source: LawAbbreviations["source"] }) {
  return (
    <p>
      法律の略称と名称の出典：
      <a href={source.url} target="_blank" rel="noopener noreferrer">
        {source.name}
      </a>
      、
      <a href={source.licenseUrl} target="_blank" rel="noopener noreferrer">
        {source.license}
      </a>
      （{formatDateTime(source.fetchedAt)} に利用）。{source.note}。
    </p>
  );
}
