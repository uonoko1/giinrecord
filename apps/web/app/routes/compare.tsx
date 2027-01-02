/**
 * /compare?m=id1,id2（最大4名、Issue #104）: 同じ採決・議案に対する複数議員の記録を横並びで見る。
 *
 * クエリ依存なのでプリレンダリングしない（SPA fallback で動く）。
 * 議員の JSON はビルド時にバンドルしない（772 人分を1チャンクにはできない）。ビルドが build/client/data/members/
 * にコピーしたものを実行時に fetch する（scripts/copy-member-data.ts。nginx は /data/ を 1h キャッシュで配信）。
 * 一致率・スコア・おすすめは出さない。
 */
import { type ReactNode, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Stamp } from "../components";
import { SiteFooter } from "../components/SiteFooter";
import {
  COMPARE_MAX,
  type CompareColumn,
  type CompareRows,
  alignTimelines,
  parseCompareIds,
  readStoredCompareIds,
} from "../lib/compare";
import { isLocalMember } from "../lib/assemblies";
import type { DatasetMeta, MemberDetail, StanceEntry } from "../lib/data-contract";
import { dataset } from "../lib/dataset";
import { fetchedAtText } from "../lib/fetched-at";
import { formatDate } from "../lib/format";
import { membersSources } from "../lib/member-sources";
import { HOUSE_NAME, voteSourceName } from "../lib/rollcall";
import { SITE_NAME } from "../lib/seo";
import "./compare.css";

export const TITLE = "議員の記録を並べる";

/** canonical も OGP も付けない（クエリ依存のページ）。 */
export function meta() {
  return [
    { title: `${TITLE} ・ ${SITE_NAME}` },
    { name: "robots", content: "noindex" },
    { name: "description", content: "複数の国会議員について、同じ採決・議案に対する記録を横に並べます。評価や集計はしません。" },
  ];
}

export function memberDataUrl(id: string): string {
  return `/data/members/${encodeURIComponent(id)}.json`;
}

async function fetchMemberDetail(id: string): Promise<MemberDetail | null> {
  const res = await fetch(memberDataUrl(id));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${memberDataUrl(id)}: HTTP ${res.status}`);
  return (await res.json()) as MemberDetail;
}

export default function CompareRoute() {
  const [params] = useSearchParams();
  const fromQuery = parseCompareIds(params.get("m"));
  // ?m が無ければ議員ページの「比較に追加」で保存したリスト（localStorage）。
  const ids = fromQuery.length > 0 ? fromQuery : readStoredCompareIds();
  return <ComparePage ids={ids} load={fetchMemberDetail} meta={dataset.meta ?? null} />;
}

/** `local` は県議会の議員。並べる表（本会議の記名投票・衆院の会派の態度）に載る記録を持たない。 */
type Loaded = { members: MemberDetail[]; local: MemberDetail[]; missing: string[] };
type State = { status: "loading" } | { status: "error"; message: string } | ({ status: "ready" } & Loaded);

export function ComparePage({ ids, load, meta }: { ids: string[]; load: (id: string) => Promise<MemberDetail | null>; meta: DatasetMeta | null }) {
  const key = ids.join(",");
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    Promise.all(ids.map((id) => load(id).then((m) => [id, m] as const)))
      .then((pairs) => {
        if (cancelled) return;
        const members: MemberDetail[] = [];
        const missing: string[] = [];
        for (const [id, m] of pairs) {
          if (m === null) missing.push(id);
          else members.push(m);
        }
        setState({ status: "ready", members: members.filter((m) => !isLocalMember(m)), local: members.filter(isLocalMember), missing });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      cancelled = true;
    };
    // ids は毎回新しい配列なので、文字列化した key で比較する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, load]);

  return (
    <>
      <main className="compare">
        <header className="compare-cover">
          <p className="compare-cover-top">
            <Link to="/">← 議員レコード</Link>
          </p>
          <h1 className="compare-title">{TITLE}</h1>
          <p className="compare-lead">同じ採決・議案に対する記録を、議員ごとに横へ並べます。記録をそのまま置くだけで、評価や集計はしません。</p>
        </header>
        {state.status === "loading" ? (
          <p className="compare-empty">読み込み中…</p>
        ) : state.status === "error" ? (
          <p className="compare-empty">記録を読み込めませんでした（{state.message}）。</p>
        ) : (
          <Body members={state.members} local={state.local} missing={state.missing} />
        )}
        <Footer meta={meta} members={state.status === "ready" ? state.members : []} />
      </main>
      <SiteFooter />
    </>
  );
}

function Body({ members, local, missing }: Loaded) {
  const [first] = members;
  return (
    <>
      {missing.length > 0 && <p className="compare-note">{missing.join("、")} の記録は見つかりません。</p>}
      {local.length > 0 && (
        <div className="compare-section">
          <p className="compare-note">
            {local.map((m, i) => (
              <span key={m.id}>
                {i > 0 && "、"}
                <Link to={`/members/${m.id}`}>{m.name}</Link>
              </span>
            ))}{" "}
            は県議会の議員です。この画面で並べられるのは国会議員の記録だけなので、表決はそれぞれの議員ページで見てください。
          </p>
        </div>
      )}
      {first === undefined ? (
        <p className="compare-empty">
          並べる議員がいません。議員ページの「比較に追加」で最大{COMPARE_MAX}名まで選ぶか、
          <code>/compare?m=id1,id2</code> の形で指定してください。<Link to="/members">議員一覧へ</Link>
        </p>
      ) : members.length === 1 ? (
        <p className="compare-empty">
          <Link to={`/members/${first.id}`}>{first.name}</Link> だけが選ばれています。並べるにはもう1名以上を「比較に追加」してください。
          <Link to="/members">議員一覧へ</Link>
        </p>
      ) : (
        <Tables rows={alignTimelines(members)} />
      )}
    </>
  );
}

function Tables({ rows }: { rows: CompareRows }) {
  const hasSangiin = rows.columns.some((c) => c.house === "sangiin");
  const hasShugiin = rows.columns.some((c) => c.house === "shugiin");
  const houses = [hasShugiin && HOUSE_NAME.shugiin, hasSangiin && HOUSE_NAME.sangiin].filter(Boolean).join("と");
  return (
    <>
      <section className="compare-section">
        {hasShugiin && <h2 className="compare-kind">事実</h2>}
        <p className="compare-note">
          {houses}の本会議の記名投票。
          {hasSangiin && hasShugiin && "もう一方の院の採決は「記録なし」になります。"}
          {hasSangiin && "「投票なし」は欠席と棄権を区別しません。"}
          {hasShugiin && "衆議院の会議録に氏名が載っていない議員も「記録なし」です（理由は書かれていません）。"}
        </p>
        {rows.facts.length === 0 ? (
          <p className="compare-empty">2名以上に記録のある採決はありません。</p>
        ) : (
          <RowTable
            label="採決（事実）"
            caseHeading="案件"
            sourceLabel={voteSourceName}
            columns={rows.columns}
            rows={rows.facts}
            caption={(r) => <span className="compare-result">{r.result}</span>}
            cell={(c) => (
              <>
                <Stamp value={c.value} />
                {c.groupValue && c.groupValue !== c.value && <span className="compare-cell-note">会派は{c.groupValue}</span>}
              </>
            )}
          />
        )}
        <UnsharedNote rows={rows} />
      </section>
      {hasShugiin && (
        <section className="compare-section">
          <h2 className="compare-kind">推定</h2>
          <p className="compare-note compare-note-est">
            衆議院の本会議は、ほとんどが起立などによる採決で、議員ごとの賛否は記録されません。所属会派が議案情報の賛成会派・反対会派に載っていたことを「会派の態度（推定）」として示します。本人の投票ではありません。
            <a href="/about#facts-heading">記録の範囲について</a>
          </p>
          {rows.estimated.length === 0 ? (
            <p className="compare-empty">2名以上の会派の態度を並べられる議案はありません。</p>
          ) : (
            <RowTable
              label="会派の態度（推定）"
              caseHeading="議案"
              sourceLabel={() => "議案情報"}
              columns={rows.columns}
              rows={rows.estimated}
              caption={(r) => r.numberText && <span className="compare-result">{r.numberText}</span>}
              cell={(c) => (
                <>
                  <EstStamp stance={c.stance} />
                  <span className="compare-cell-note">{c.group}</span>
                  <span className="compare-cell-note">会派態度 {c.stanceText}</span>
                </>
              )}
            />
          )}
        </section>
      )}
    </>
  );
}

type AlignedRow = { id: string; date: string; title: string; cells: ({ sourceUrl: string } | null)[] };
type CellOf<R extends AlignedRow> = NonNullable<R["cells"][number]>;

function RowTable<R extends AlignedRow>({
  label,
  caseHeading,
  sourceLabel,
  columns,
  rows,
  caption,
  cell,
}: {
  label: string;
  caseHeading: string;
  sourceLabel: (sourceUrl: string) => string;
  columns: CompareColumn[];
  rows: R[];
  caption?: (row: R) => ReactNode;
  cell: (entry: CellOf<R>) => ReactNode;
}) {
  return (
    <div className="compare-table-wrap">
      <table className="compare-table" aria-label={label}>
        <thead>
          <tr>
            <th scope="col">{caseHeading}</th>
            {columns.map((c) => (
              <th key={c.id} scope="col">
                <Link to={`/members/${c.id}`}>{c.name}</Link>
                <span className="compare-house">{HOUSE_NAME[c.house]}</span>
              </th>
            ))}
            <th scope="col">出典</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const source = r.cells.find((c) => c !== null)?.sourceUrl;
            return (
              <tr key={r.id}>
                <th scope="row">
                  <time className="num" dateTime={r.date}>
                    {formatDate(r.date)}
                  </time>
                  <span className="compare-case">{r.title}</span>
                  {caption?.(r)}
                </th>
                {r.cells.map((c, i) => (
                  <td key={columns[i]!.id}>{c ? cell(c as CellOf<R>) : <span className="compare-none">記録なし</span>}</td>
                ))}
                <td>{source && <ExternalLink href={source}>{sourceLabel(source)}</ExternalLink>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 他の誰にも記録が無く行にならなかった採決の数。隠さず件数として残す。 */
function UnsharedNote({ rows }: { rows: CompareRows }) {
  const parts = rows.columns
    .map((c, i) => ({ c, n: rows.unsharedVotes[i] ?? 0 }))
    .filter(({ n }) => n > 0);
  if (parts.length === 0) return null;
  return (
    <ul className="compare-unshared">
      {parts.map(({ c, n }) => (
        <li key={c.id}>
          {c.name}：他の人に記録のない採決 {n.toLocaleString("ja-JP")} 件（<Link to={`/members/${c.id}`}>議員ページ</Link>に載っています）
        </li>
      ))}
    </ul>
  );
}

/** 推定の判は賛成・反対で色を変えない（tokens の est）。読み上げにも「推定」を入れる。 */
function EstStamp({ stance }: { stance: StanceEntry["stance"] }) {
  return (
    <span className="compare-est" role="img" aria-label={`会派の態度（推定）: ${stance}`}>
      {stance}
    </span>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/**
 * 出典は並べている議員が実際に使うものだけ（#353、#339 と同じ考え方）。
 * 誰も選んでいなければ出典の行そのものを出さない。記録が1行も無いのに
 * 「出典」と称するリンクを33本並べるのは、全行に一次資料を付けるという約束に反する。
 */
function Footer({ meta, members }: { meta: DatasetMeta | null; members: MemberDetail[] }) {
  const sources = membersSources(meta?.sources ?? [], members.map((detail) => ({ detail })));
  return (
    <footer className="compare-source">
      {sources.length > 0 && (
        <p>
          出典：
          {sources.map((s, i) => (
            <span key={s.url}>
              {i > 0 && " ・ "}
              <ExternalLink href={s.url}>{s.name}</ExternalLink>
            </span>
          ))}
        </p>
      )}
      <p className="num">{fetchedAtText(meta)}</p>
      <p>評価はしません。記録をそのまま並べています。</p>
    </footer>
  );
}
