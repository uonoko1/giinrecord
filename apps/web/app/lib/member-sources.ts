import { isLocalMember } from "./assemblies";
import type { DatasetSource, MemberDetail, SourceKind, TimelineEntry } from "./data-contract";

/** 出典欄が描画に要る最小の形。地方議会の出典（`assemblies/{id}/meta.json`）は house / kind を持たない。 */
export type PlainSource = { name: string; url: string; fetchedAt: string };

/**
 * timeline の行の種別 → その記録の出典の種別。`undefined` は国会の `meta.sources` から足すものが無い行。
 * 種別が増えたら型がここを埋めさせる。
 */
const SOURCE_OF_ENTRY: Record<TimelineEntry["kind"], SourceKind | undefined> = {
  vote: "vote",
  bill: "bill",
  // 会派の態度（推定）の出典は衆院の議案経過ページ＝議案情報
  stance: "bill",
  question: "question",
  committeeRole: "committee",
  attendance: "committee",
  // 発言は timeline に入らない（#242）。speechCount で決める。会議録の出典は回次ごとに分かれていない
  speech: undefined,
  cabinetRole: undefined,
  // 地方議会の票。議会ごとの出典は呼び手が別に出す
  localVote: undefined,
};

/**
 * その議員ページが実際に引いた出典だけに絞る（#339）。
 * 「全行に一次資料リンク」の約束上、引いていない資料を出典に並べない
 * （以前は衆院議員のページに参議院の出典が 17 件並び、開いてもその議員の記録は無かった）。
 * 院（`both` は常に残す）と、その議員が持つ記録の種別、回次ごとの出典ならその回次の記録の有無で絞る。
 * 議員一覧（roster）は氏名・会派・選挙区の出所なので、記録が 0 件でも残す。
 */
export function memberSources(sources: DatasetSource[], detail: MemberDetail, speechCount: number, nominations: readonly { session: number }[] = []): DatasetSource[] {
  // #339 より前の meta.json は house / kind を持たず、絞ると出典が空になる。絞れないときは全件出す方が安全側。
  // ETL が meta.json を書き直せば、この分岐は通らなくなる。
  if (sources.some((s) => !s.house || !s.kind)) return sources;
  // 地方議会の議員ページは議会の出典を先に選ぶのでここに来ない（#346）。直に呼ばれても壊さない。
  if (isLocalMember(detail)) return sources;

  const kinds = new Set<SourceKind | undefined>(["roster", ...detail.timeline.map((e) => SOURCE_OF_ENTRY[e.kind])]);
  if (speechCount > 0) kinds.add("speech");
  const recorded = new Set(detail.timeline.map((e) => `${SOURCE_OF_ENTRY[e.kind]} ${"session" in e ? e.session : ""}`));
  for (const { session } of nominations) {
    kinds.add("nomination");
    recorded.add(`nomination ${session}`);
  }
  const hasRecordOf = (s: DatasetSource) => {
    const session = sessionOfSource(s);
    return session === undefined || recorded.has(`${s.kind} ${session}`);
  };
  return sources.filter((s) => (s.house === "both" || s.house === detail.house) && kinds.has(s.kind) && hasRecordOf(s));
}

/** 「衆議院 議案情報（第221回）」の 221。議員一覧は、在職した回次の名簿すべてが会派と選挙区の出所なので絞らない。 */
function sessionOfSource({ kind, name }: DatasetSource): string | undefined {
  return kind === "roster" ? undefined : /（第(\d+)回）$/.exec(name)?.[1];
}

/**
 * 複数の議員を並べるページ（`/compare`、#353）の出典。各議員の出典の和集合を `sources` の並び順で返す。
 * 誰もいなければ空（記録が無いのに出典だけ並べない）。このページは発言の件数を持たないので 0 で渡してよく、
 * そのときは会議録の出典が落ちるだけで多く出すことはない。
 */
export function membersSources(
  sources: DatasetSource[],
  members: { detail: MemberDetail; speechCount?: number }[],
): DatasetSource[] {
  const used = new Set(members.flatMap(({ detail, speechCount }) => memberSources(sources, detail, speechCount ?? 0).map((s) => s.url)));
  return sources.filter((s) => used.has(s.url));
}
