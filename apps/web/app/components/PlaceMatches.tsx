/** 議員一覧の検索欄に入れた語が市区町村名のとき、その選挙区の議員への道を出す。氏名の一致とは別の欄にする。 */
import { useCallback, useEffect, useId, useState } from "react";
import { Link } from "react-router";
import type { Assembly, DistrictsMeta } from "@seiji-kiroku/shared";
import type { MemberSummary } from "../lib/data-contract";
import { fetchDistrictsMeta, readJsonOrNull } from "../lib/districts";
import { PLACES_URL, type Place, type PlaceIndex, type PlacesFile, findPlaces, indexPlaces, mayBePlace, placeDistricts } from "../lib/places";

export type PlacesLoader = () => Promise<{ file: PlacesFile; meta: DistrictsMeta | null }>;

type ResultModule = typeof import("./PlaceResult");
/** 結果の部品（県議会の表を含む）も、対応表と一緒に後から読む。 */
type Ready = { meta: DistrictsMeta | null; PlaceResult: ResultModule["default"] };
type Table = { status: "idle" | "loading" | "failed" } | ({ status: "ready"; index: PlaceIndex } & Ready);

export type PlaceSearch = { status: "loading" } | { status: "failed"; retry: () => void } | { status: "done"; places: Place[]; ready?: Ready };

export const fetchPlaces: PlacesLoader = async () => {
  const [file, meta] = await Promise.all([fetch(PLACES_URL).then((res) => readJsonOrNull<PlacesFile>(res, PLACES_URL)), fetchDistrictsMeta().catch(() => null)]);
  if (!file) throw new Error(`${PLACES_URL}: not found`);
  return { file, meta };
};

/** 対応表は、市区町村名かもしれない語が入って初めて取りに行く。 */
export function usePlaces(query: string, load: PlacesLoader): PlaceSearch {
  const [table, setTable] = useState<Table>({ status: "idle" });
  const wanted = mayBePlace(query);
  const start = useCallback(() => {
    setTable({ status: "loading" });
    Promise.all([load(), import("./PlaceResult")]).then(
      ([{ file, meta }, { default: PlaceResult }]) => setTable({ status: "ready", index: indexPlaces(file), meta, PlaceResult }),
      () => setTable({ status: "failed" }),
    );
  }, [load]);
  useEffect(() => {
    if (wanted && table.status === "idle") start();
  }, [wanted, table.status, start]);
  if (!wanted) return { status: "done", places: [] };
  if (table.status === "failed") return { status: "failed", retry: start };
  return table.status === "ready" ? { status: "done", places: findPlaces(table.index, query), ready: table } : { status: "loading" };
}

type Props = {
  search: PlaceSearch;
  query: string;
  /** 一覧に 1 人も出ていない。候補が 1 つなら、押さなくても開いておく */
  alone: boolean;
  members: readonly MemberSummary[];
  assemblies: readonly Assembly[];
};

/** 語が変わったら開いた候補を忘れるよう、`key` に語を渡して使う。 */
export function PlaceMatches({ search, query, alone, members, assemblies }: Props) {
  const [chosen, setChosen] = useState<Place | null>(null);
  const resultId = useId();
  if (search.status === "loading") return alone && <p className="section note">「{query}」が市区町村名かどうかを確かめています…</p>;
  if (search.status === "failed") {
    return (
      <p className="section note">
        市区町村と選挙区の対応表を読み込めませんでした。「{query}」が市区町村名かどうかは、確かめられていません。
        <button type="button" className="members-other members-retry" onClick={search.retry}>
          もう一度読み込む
        </button>
      </p>
    );
  }
  const { places, ready } = search;
  if (places.length === 0 || !ready) return null;
  const only = alone && places.length === 1 ? places[0]! : null;
  const open = only ?? chosen;
  return (
    <section className="section members-places" aria-label="市区町村名の一致">
      {!only && (
        <div className="members-others" role="group" aria-label="市区町村">
          <span className="members-field__label">市区町村</span>
          {places.map((p) => (
            <button key={p.name} type="button" className="members-other" aria-expanded={p === open} aria-controls={resultId} onClick={() => setChosen(p === open ? null : p)}>
              {p.name}（衆院 {placeDistricts(p).shugiin.join("、")}）
            </button>
          ))}
        </div>
      )}
      {places.length > 1 && (
        <p className="note">
          「{query}」に当てはまる市区町村は {places.length} か所あります。住んでいる所を選んでください。<Link to="/">トップの郵便番号の欄</Link>からもさがせます。
        </p>
      )}
      <div id={resultId}>{open && <ready.PlaceResult place={open} meta={ready.meta} members={members} assemblies={assemblies} chosen={!only} />}</div>
    </section>
  );
}
