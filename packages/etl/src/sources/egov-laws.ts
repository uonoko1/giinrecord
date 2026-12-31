import type { FormerLawTitle, LawName } from "@seiji-kiroku/shared";

export const LAWS_API_URL = "https://laws.e-gov.go.jp/api/2/laws";
const PAGE_SIZE = 1000;
/** 法令API が法令の時点（asof）に指定できる最初の年。それより前の名称は公表されていない。 */
const FIRST_YEAR = 2017;

type FetchPage = (url: string) => Promise<string>;

interface LawsPage {
  total_count: number;
  next_offset?: number;
  laws: {
    law_info: { law_id: string };
    /** `asof` の時点の版。 */
    revision_info: { law_title: string; law_revision_id: string };
    current_revision_info: { law_title: string; abbrev: string | null };
  }[];
}

/** 途中までの一覧を全件として返さないよう、API が言う総数と合わなければ止める。 */
async function fetchLaws(fetchPage: FetchPage, asof: string): Promise<LawsPage["laws"]> {
  const laws: LawsPage["laws"] = [];
  let offset: number | undefined = 0;
  let total = 0;
  while (offset !== undefined) {
    const page = JSON.parse(await fetchPage(`${LAWS_API_URL}?law_type=Act&asof=${asof}&limit=${PAGE_SIZE}&offset=${offset}&response_format=json`)) as LawsPage;
    laws.push(...page.laws);
    total = page.total_count;
    offset = page.next_offset;
  }
  if (laws.length === 0 || laws.length !== total) throw new Error(`e-Gov laws (${asof}): got ${laws.length} of ${total}`);
  return laws;
}

/**
 * 法律（政令・省令を除く）の名称と略称の全件。略称の欄は「国旗国歌法,日の丸君が代法」のようにカンマで並ぶ。
 * 旧名称は毎年 4 月 1 日の一覧から拾う。1 件ずつ改正履歴を読むと約 2,000 回の取得になる。
 */
export async function fetchLawNames(fetchPage: FetchPage, today: string): Promise<LawName[]> {
  const former = new Map<string, Map<string, FormerLawTitle>>();
  for (let year = FIRST_YEAR; `${year}-04-01` <= today; year++) {
    for (const { law_info, revision_info, current_revision_info } of await fetchLaws(fetchPage, `${year}-04-01`)) {
      const { law_title: title, law_revision_id: revisionId } = revision_info;
      if (title === current_revision_info.law_title) continue;
      const titles = former.get(law_info.law_id) ?? new Map<string, FormerLawTitle>();
      former.set(law_info.law_id, titles.set(title, { title, revisionId }));
    }
  }
  const laws = (await fetchLaws(fetchPage, today)).map(({ law_info: { law_id: lawId }, current_revision_info }): LawName => {
    const formerTitles = former.get(lawId);
    return {
      lawId,
      title: current_revision_info.law_title,
      abbreviations: current_revision_info.abbrev?.split(",") ?? [],
      ...(formerTitles && { formerTitles: [...formerTitles.values()] }),
    };
  });
  return laws.sort((a, b) => (a.lawId < b.lawId ? -1 : 1));
}
