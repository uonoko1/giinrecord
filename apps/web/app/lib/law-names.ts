/** 件名に書かれた法律を、法律の名称（旧名称を含む）の完全一致で決めて、公表された略称と、件名に無い名称を添える。ビルド時だけに使う。 */
import type { FormerLawTitle, LawAbbreviations, LawName } from "@seiji-kiroku/shared";
import { billTitle } from "./rollcall";

/** `revisionId` があれば旧名称、無ければいまの名称。 */
export type OtherTitle = Pick<FormerLawTitle, "title"> & Partial<FormerLawTitle>;
export type NamedLaw = Pick<LawName, "lawId" | "abbreviations"> & { /** 件名に書かれた名称とは別の、同じ法律の名称 */ otherTitles?: OtherTitle[] };
export type WithLaws = { laws?: NamedLaw[] };

type ByTitle = ReadonlyMap<string, readonly NamedLaw[]>;

/** `names` が法律の名称を「及び」「並びに」「、」でつないだものなら、その法律。名称でない部分が残れば空。 */
function lawsJoinedIn(names: string, byTitle: ByTitle): readonly NamedLaw[] {
  const whole = byTitle.get(names);
  if (whole) return whole;
  for (const joint of names.matchAll(/及び|並びに|、/g)) {
    const first = byTitle.get(names.slice(0, joint.index));
    const rest = first ? lawsJoinedIn(names.slice(joint.index + joint[0].length), byTitle) : [];
    if (first && rest.length > 0) return [...first, ...rest];
  }
  return [];
}

/** 「A法及びB法の一部を改正する法律案」「…を図るためのA法等の一部を改正する法律案」と、法律そのものの案「A法案」。 */
function lawsIn(title: string, byTitle: ByTitle): readonly NamedLaw[] {
  const bill = billTitle(title);
  const enacted = byTitle.get(bill.replace(/案$/, ""));
  if (enacted) return enacted;
  const amended = /^(.+?)等?の一部を改正する(?:等の)?法律案$/.exec(bill)?.[1];
  if (amended === undefined) return [];
  const starts = [0, ...[...amended.matchAll(/ための/g)].map((m) => m.index + m[0].length)];
  return starts.map((at) => lawsJoinedIn(amended.slice(at), byTitle)).find((laws) => laws.length > 0) ?? [];
}

function lawsByTitle(laws: readonly LawName[]): ByTitle {
  const byTitle = new Map<string, NamedLaw[]>();
  for (const { lawId, abbreviations, title, formerTitles = [] } of laws) {
    const titles: OtherTitle[] = [{ title }, ...formerTitles];
    for (const written of titles) {
      const otherTitles = titles.filter((t) => t !== written);
      const law = { lawId, abbreviations, ...(otherTitles.length > 0 && { otherTitles }) };
      byTitle.set(written.title, [...(byTitle.get(written.title) ?? []), law]);
    }
  }
  return byTitle;
}

export function withLaws<T extends { title: string }>(rows: readonly T[], file: LawAbbreviations | null): (T & WithLaws)[] {
  const byTitle = lawsByTitle(file?.laws ?? []);
  return rows.map((row) => {
    const laws = lawsIn(row.title, byTitle).filter((law) => law.abbreviations.length > 0 || law.otherTitles);
    return laws.length === 0 ? row : { ...row, laws: [...laws] };
  });
}
