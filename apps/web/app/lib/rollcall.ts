/** 採決ページの並べ替えと、議案・議員の名簿との突き合わせだけを持つ。票の良し悪しは判定しない。 */
import type { Bill, MemberTerm } from "@seiji-kiroku/shared";
import type { RollCall, RollCallSummary } from "./data-contract";

/** 院の印が付くのは衆議院の記名投票だけ（docs/DATA_CONTRACT.md）。 */
export const houseOf = ({ house }: Pick<RollCallSummary, "house">): "sangiin" | "shugiin" => house ?? "sangiin";

export const HOUSE_NAME = { sangiin: "参議院", shugiin: "衆議院" } as const;

/** 票の出典の呼び名。衆議院の記名投票は会議録に載る。 */
export function voteSourceName(sourceUrl: string): string {
  return sourceUrl.startsWith("https://kokkai.ndl.go.jp/") ? "会議録" : "参院投票結果";
}

type Group = RollCall["groups"][number];
type Vote = RollCall["votes"][number];

/** 同数の会派は公表された順のまま（sort は安定）。 */
export function groupsBySize(groups: readonly Group[]): Group[] {
  return [...groups].sort((a, b) => b.size - a.size);
}

export function votesByGroup<V extends Vote>(votes: readonly V[]): Map<string, V[]> {
  const map = new Map<string, V[]>();
  for (const v of votes) {
    const list = map.get(v.group);
    if (list) list.push(v);
    else map.set(v.group, [v]);
  }
  return map;
}

/** 票には在るが会派別集計に無い会派。呼び出し側は落とさず「集計なし」として出す。 */
export function unlistedGroups(groups: readonly Group[], votes: readonly Vote[]): string[] {
  const listed = new Set(groups.map((g) => g.group));
  return [...new Set(votes.map((v) => v.group))].filter((g) => !listed.has(g));
}

/** 参議院議員の任期（日本国憲法第 46 条）。 */
const TERM_YEARS = 6;

function termCovers(date: string, to: string): boolean {
  const previousEnd = `${Number(to.slice(0, 4)) - TERM_YEARS}${to.slice(4)}`;
  return previousEnd < date && date <= to;
}

/**
 * 選挙区は任期満了日で引く。名簿は会期の後の断面なので、回次で引くと、第217回（2025 年 6 月まで）の票に
 * 2025 年 7 月の選挙の後の選挙区が付く。1 つに決まらなければ undefined。
 */
export function districtOn(date: string, terms: readonly Pick<MemberTerm, "district" | "to">[]): string | undefined {
  const districts = new Set(terms.filter((t) => t.to !== undefined && termCovers(date, t.to)).map((t) => t.district));
  return districts.size === 1 ? [...districts][0] : undefined;
}

/** 衆議院の選挙区は、採決の回次の名簿で引く（任期は総選挙で終わるので、満了日は無い）。1 つに決まらなければ undefined。 */
export function districtInSession(session: number, terms: readonly Pick<MemberTerm, "district" | "sessionFrom" | "sessionTo">[]): string | undefined {
  const districts = new Set(terms.filter((t) => t.sessionFrom <= session && session <= (t.sessionTo ?? t.sessionFrom)).map((t) => t.district));
  return districts.size === 1 ? [...districts][0] : undefined;
}

/** 同日は id 降順。ETL の byDateDesc・議員 timeline と同じ規則。 */
export function sortByDateDesc<T extends { id: string; date: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

export function sessionsDesc(rows: readonly { session: number }[]): number[] {
  return [...new Set(rows.map((r) => r.session))].sort((a, b) => b - a);
}

/** 「可決（賛成 145・反対 99）」の「可決」。得票だけなら undefined（可否を多数決から推論しない。docs/DATA_CONTRACT.md）。 */
export function decisionOf(result: string): string | undefined {
  return /^(.+?)（賛成 \d+・反対 \d+）$/.exec(result)?.[1];
}

/** 案件名から、先頭の「日程第○」と末尾の「（内閣提出、衆議院送付）」を除く。ETL の normalizeTitle と同じ規則。 */
export function billTitle(rollCallTitle: string): string {
  return rollCallTitle.replace(/^日程第[0-9０-９]+[\s　]*/, "").replace(/（[^（）]*(?:提出|送付|発議)[^（）]*）$/, "").trim();
}

/** 件名の末尾に書かれた提出者と番号（「衆議院提出第９号」）。書かれていなければ、どの議案とも食い違わない。 */
export function proposerAgrees(title: string, bill: Bill): boolean {
  const proposer = /（(内閣|衆議院)提出(?:第([0-9０-９]+)号)?[^（）]*）$/.exec(title);
  if (!proposer) return true;
  const [, house, number] = proposer;
  if (house === "内閣" ? ["衆法", "参法"].includes(bill.kind) : bill.kind === "閣法") return false;
  return number === undefined || Number(number.normalize("NFKC")) === bill.number;
}

/**
 * 採決にかかった議案。件名は毎年同じものが出るので、参議院が受理してから公布されるまでに採決の日が入り、
 * 参議院の結果が採決の結果と同じ語の議案だけを候補にし、受理がいちばん新しいものを採る。
 * それでも 1 件に決まらなければ選ばない。
 */
export function billOfRollCall(rollCall: Pick<RollCallSummary, "date" | "title" | "result">, bills: readonly Bill[]): Bill | undefined {
  const title = billTitle(rollCall.title);
  const decision = decisionOf(rollCall.result);
  if (decision === undefined) return undefined;
  const candidates = bills.filter(
    (b) =>
      b.title.trim() === title &&
      b.received?.sangiin !== undefined &&
      b.received.sangiin <= rollCall.date &&
      (b.result?.promulgated ?? rollCall.date) >= rollCall.date &&
      b.result?.sangiin === decision &&
      proposerAgrees(rollCall.title, b),
  );
  const latest = candidates.map((b) => b.received!.sangiin!).sort().at(-1);
  const newest = candidates.filter((b) => b.received!.sangiin === latest);
  return newest.length === 1 ? newest[0] : undefined;
}
