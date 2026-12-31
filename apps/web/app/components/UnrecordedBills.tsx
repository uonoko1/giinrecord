import { useEffect, useState } from "react";
import { readJsonOrNull } from "../lib/districts";
import { searchTitles } from "../lib/title-search";
import { decidedInSangiin, UNRECORDED_BILLS_PATH, type UnrecordedBill } from "../lib/unrecorded-bills";
import { MatchedLawNames } from "./MatchedLawNames";
import { MoreButton } from "./MoreButton";

const FOLD = 10;

type Loaded = readonly UnrecordedBill[] | "loading" | "failed";
export type UnrecordedHits = readonly UnrecordedBill[] | "failed";

async function fetchBills(): Promise<Loaded> {
  const url = `/${UNRECORDED_BILLS_PATH}`;
  return (await readJsonOrNull<UnrecordedBill[]>(await fetch(url), url)) ?? "failed";
}

/** 採決のページが無い議案のうち、検索に一致するもの。一覧は、はじめて検索したときに読む。 */
export function useUnrecordedHits(query: string): UnrecordedHits {
  const [bills, setBills] = useState<Loaded>("loading");
  const searching = query.trim() !== "";
  useEffect(() => {
    if (!searching) return;
    let live = true;
    fetchBills()
      .catch((): Loaded => "failed")
      .then((loaded) => live && setBills(loaded));
    return () => {
      live = false;
    };
  }, [searching]);

  if (!searching || bills === "loading") return [];
  return bills === "failed" ? bills : searchTitles(bills, query, (b) => b.title, (b) => b.laws).hits;
}

/** 採決一覧の検索の続き。採決のページが無い議案について、無い理由と公式の経過への道を出す。 */
export function UnrecordedBills({ query, hits }: { query: string; hits: UnrecordedHits }) {
  const [expandedFor, setExpandedFor] = useState<string>();
  if (hits === "failed") return <p className="rollcalls-unrecorded">議員ごとの票が無い議案の一覧は、取得に失敗しました。</p>;
  if (hits.length === 0) return null;
  const rows = expandedFor === query ? hits : hits.slice(0, FOLD);
  return (
    <section className="rollcalls-unrecorded" aria-labelledby="unrecorded">
      <h2 id="unrecorded" className="rollcall-group-name">
        議員ごとの票が無いもの
      </h2>
      <p>一致した議案のうち {hits.length.toLocaleString("ja-JP")} 件には、参議院本会議の議員ごとの票がありません。起立採決だった議案を先に、参議院本会議の採決に至っていない議案を後に、それぞれ新しい順に並べます。</p>
      <ul>
        {rows.map((b) => (
          <li key={b.sourceUrl}>
            <span className="rollcalls-unrecorded-title">{b.title}</span>
            <span className="num">{factsOf(b).join(" ・ ")}</span>
            <MatchedLawNames title={b.title} laws={b.laws} query={query} />
            <a href={b.sourceUrl} target="_blank" rel="noopener noreferrer">
              衆議院 議案情報（{b.groupStance ? "経過と、衆議院での会派ごとの賛否" : "経過"}）
            </a>
          </li>
        ))}
      </ul>
      <MoreButton key={query} hidden={hits.length - rows.length} unit="件" className="rollcalls" onExpand={() => setExpandedFor(query)} />
    </section>
  );
}

function factsOf({ session, kind, number, shugiin, sangiin, status }: UnrecordedBill): string[] {
  return [
    `第${session}回国会 ${kind}${number === undefined ? "" : ` 第${number}号`}`,
    shugiin && `衆議院 ${shugiin}`,
    sangiin && `参議院 ${sangiin}${decidedInSangiin({ sangiin }) ? "（議員ごとの票の公表なし）" : ""}`,
    status && `審議状況 ${status}`,
  ].filter((s): s is string => Boolean(s));
}
