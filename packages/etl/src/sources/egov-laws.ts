import type { LawName } from "@seiji-kiroku/shared";

export const LAWS_API_URL = "https://laws.e-gov.go.jp/api/2/laws";
const PAGE_SIZE = 1000;

interface LawsPage {
  total_count: number;
  next_offset?: number;
  laws: { law_info: { law_id: string }; current_revision_info: { law_title: string; abbrev: string | null } }[];
}

/**
 * 法律（政令・省令を除く）の名称と略称の全件。略称の欄は「国旗国歌法,日の丸君が代法」のようにカンマで並ぶ。
 * 途中までの一覧を全件として書かないよう、API が言う総数と合わなければ止める。
 */
export async function fetchLawNames(fetchPage: (url: string) => Promise<string>): Promise<LawName[]> {
  const laws: LawName[] = [];
  let offset: number | undefined = 0;
  let total = 0;
  while (offset !== undefined) {
    const page = JSON.parse(await fetchPage(`${LAWS_API_URL}?law_type=Act&limit=${PAGE_SIZE}&offset=${offset}&response_format=json`)) as LawsPage;
    laws.push(...page.laws.map(lawName));
    total = page.total_count;
    offset = page.next_offset;
  }
  if (laws.length === 0 || laws.length !== total) throw new Error(`e-Gov laws: got ${laws.length} of ${total}`);
  return laws.sort((a, b) => (a.lawId < b.lawId ? -1 : 1));
}

function lawName({ law_info, current_revision_info }: LawsPage["laws"][number]): LawName {
  return {
    lawId: law_info.law_id,
    title: current_revision_info.law_title,
    abbreviations: current_revision_info.abbrev?.split(",") ?? [],
  };
}
