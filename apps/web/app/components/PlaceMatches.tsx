/** 議員一覧の検索欄に入れた語が市区町村名のとき、その選挙区の議員への道を出す。氏名の一致とは別の欄にする。 */
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router";
import type { Assembly, DistrictsMeta } from "@seiji-kiroku/shared";
import type { MemberSummary } from "../lib/data-contract";
import { fetchDistrictsMeta, readJsonOrNull } from "../lib/districts";
import { kept, useKeptState } from "../lib/kept";
import type { ReadingsFile } from "../lib/place-readings";
import { PLACES_URL, type Place, type PlacesFile, READINGS_URL, findPlaces, indexPlaces, mayBePlace, needsReadings, placeDistricts } from "../lib/places";

export type PlacesLoader = () => Promise<{ file: PlacesFile; meta: DistrictsMeta | null }>;
export type ReadingsLoader = () => Promise<ReadingsFile>;

type ResultModule = typeof import("./PlaceResult");
/** 結果の部品（県議会の表を含む）も、対応表と一緒に後から読む。 */
type Ready = { meta: DistrictsMeta | null; PlaceResult: ResultModule["default"] };
type Lazy<T> = { status: "idle" | "loading" | "failed" } | { status: "ready"; value: T };

export type PlaceSearch = { status: "loading" } | { status: "failed"; retry: () => void } | { status: "done"; places: Place[]; ready?: Ready };

export const fetchPlaces: PlacesLoader = async () => {
  const [file, meta] = await Promise.all([fetch(PLACES_URL).then((res) => readJsonOrNull<PlacesFile>(res, PLACES_URL)), fetchDistrictsMeta().catch(() => null)]);
  if (!file) throw new Error(`${PLACES_URL}: not found`);
  return { file, meta };
};

export const fetchReadings: ReadingsLoader = async () => {
  const file = await readJsonOrNull<ReadingsFile>(await fetch(READINGS_URL), READINGS_URL);
  if (!file) throw new Error(`${READINGS_URL}: not found`);
  return file;
};

/** `wanted` になって初めて、1 度だけ読む。 */
function useLazy<T>(name: string, wanted: boolean, load: () => Promise<T>): [Lazy<T>, retry: () => void] {
  const [lazy, setLazy] = useState<Lazy<T>>(() => (kept.has(name) ? { status: "ready", value: kept.get(name) as T } : { status: "idle" }));
  const start = useCallback(() => {
    setLazy({ status: "loading" });
    load().then(
      (value) => {
        kept.set(name, value);
        setLazy({ status: "ready", value });
      },
      () => setLazy({ status: "failed" }),
    );
  }, [name, load]);
  useEffect(() => {
    if (wanted && lazy.status === "idle") start();
  }, [wanted, lazy.status, start]);
  return [lazy, start];
}

/** 対応表は、市区町村名かもしれない語が入って初めて取りに行く。読みの表は、かなかローマ字の語で、氏名が見つからないときと、氏名にも当たる読み（`alsoNames`）のときに限る。 */
export function usePlaces(query: string, named: boolean, load: PlacesLoader, loadReadings: ReadingsLoader): PlaceSearch {
  const loadTable = useCallback(async () => {
    const [{ file, meta }, { default: PlaceResult }] = await Promise.all([load(), import("./PlaceResult")]);
    return { file, index: indexPlaces(file), ready: { meta, PlaceResult } };
  }, [load]);
  const loadReader = useCallback(async () => {
    const [file, module] = await Promise.all([loadReadings(), import("../lib/place-readings")]);
    return { file, ...module };
  }, [loadReadings]);

  const wanted = mayBePlace(query) || needsReadings(query, named);
  const [table, retryTable] = useLazy("places", wanted, loadTable);
  const written = useMemo(() => (table.status === "ready" ? findPlaces(table.value.index, query) : []), [table, query]);
  const spoken = needsReadings(query, named, table.status === "ready" ? table.value.file.alsoNames : []);
  const [reader, retryReader] = useLazy("place readings", spoken, loadReader);
  const readings = useMemo(
    () => (table.status === "ready" && reader.status === "ready" ? reader.value.indexReadings(table.value.file, table.value.index, reader.value.file) : null),
    [table, reader],
  );

  if (!wanted) return { status: "done", places: [] };
  if (table.status === "failed") return { status: "failed", retry: retryTable };
  if (table.status !== "ready") return { status: "loading" };
  const { ready } = table.value;
  if (!spoken) return { status: "done", places: written, ready };
  if (reader.status === "ready" && readings) {
    return { status: "done", places: reader.value.findByReading(readings, query, named, written), ready };
  }
  return reader.status === "idle" || reader.status === "loading" ? { status: "loading" } : { status: "failed", retry: retryReader };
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
  const [chosen, setChosen] = useKeptState<Place | null>(`place ${query}`, null);
  // 戻ってきたときは、見出しへ移さない
  const [pressed, setPressed] = useState(false);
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
            <button key={p.name} type="button" className="members-other" aria-expanded={p === open} aria-controls={resultId} onClick={() => { setPressed(true); setChosen(p === open ? null : p); }}>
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
      <div id={resultId}>{open && <ready.PlaceResult place={open} meta={ready.meta} members={members} assemblies={assemblies} chosen={pressed && !only} />}</div>
    </section>
  );
}
