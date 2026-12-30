import type { LawAbbreviations } from "@seiji-kiroku/shared";
import { formatDateTime } from "../lib/format";
import type { WithLaws } from "../lib/law-names";
import { matchedAbbreviations } from "../lib/title-search";

/** 件名に無い語で見つかった行に、どの略称で見つかったのかと、その略称が載っている法律のページを出す。 */
export function MatchedAbbreviations({ laws, query }: WithLaws & { query: string }) {
  return matchedAbbreviations(laws, query).map(({ lawId, abbreviation }) => (
    <p key={`${lawId}${abbreviation}`} className="matched-abbreviation">
      略称「{abbreviation}」（
      <a href={`https://laws.e-gov.go.jp/law/${lawId}`} target="_blank" rel="noopener noreferrer">
        e-Gov法令検索
      </a>
      ）
    </p>
  ));
}

export function AbbreviationSource({ source }: { source: LawAbbreviations["source"] }) {
  return (
    <p>
      法律の略称の出典：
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
