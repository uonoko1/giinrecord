/** 議員一覧の検索欄に入れた語が市区町村名のとき、その選挙区の議員への道を出す。氏名の一致とは別の欄にする。 */
import { useCallback, useEffect, useId, useState } from "react";
import { Link } from "react-router";
import type { Assembly, DistrictsMeta } from "@seiji-kiroku/shared";
import { type SeatMember, prefecturesOf, readJsonOrNull } from "../lib/districts";
import { PLACES_URL, type Place, type PlaceIndex, type PlacesFile, areasIn, findPlaces, indexPlaces, mayBePlace, placeDistricts } from "../lib/places";
import { fetchDistrictsMeta } from "./ZipLookup";
import { DistrictMapLinks, DistrictRows, districtMaps } from "./ZipResult";

export type PlacesLoader = () => Promise<{ file: PlacesFile; meta: DistrictsMeta | null }>;

export async function fetchPlaces(): ReturnType<PlacesLoader> {
  const [file, meta] = await Promise.all([fetch(PLACES_URL).then((res) => readJsonOrNull<PlacesFile>(res, PLACES_URL)), fetchDistrictsMeta().catch(() => null)]);
  if (!file) throw new Error(`${PLACES_URL}: not found`);
  return { file, meta };
}

type Table = { status: "idle" | "loading" | "failed" } | { status: "ready"; index: PlaceIndex; meta: DistrictsMeta | null };

export type PlaceSearch = { status: "loading" } | { status: "failed"; retry: () => void } | { status: "done"; places: Place[]; meta: DistrictsMeta | null };

/** 対応表は、市区町村名かもしれない語が入って初めて取りに行く。 */
export function usePlaces(query: string, load: PlacesLoader): PlaceSearch {
  const [table, setTable] = useState<Table>({ status: "idle" });
  const wanted = mayBePlace(query);
  const start = useCallback(() => {
    setTable({ status: "loading" });
    load().then(
      ({ file, meta }) => setTable({ status: "ready", index: indexPlaces(file), meta }),
      () => setTable({ status: "failed" }),
    );
  }, [load]);
  useEffect(() => {
    if (wanted && table.status === "idle") start();
  }, [wanted, table.status, start]);
  if (!wanted) return { status: "done", places: [], meta: null };
  if (table.status === "failed") return { status: "failed", retry: start };
  return table.status === "ready" ? { status: "done", places: findPlaces(table.index, query), meta: table.meta } : { status: "loading" };
}

const zipEntry = <Link to="/">トップの郵便番号の欄</Link>;

type Props = {
  search: PlaceSearch;
  query: string;
  /** 一覧に 1 人も出ていない。候補が 1 つなら、押さなくても開いておく */
  alone: boolean;
  members: readonly SeatMember[];
  assemblies: readonly Assembly[];
};

/** 語が変わったら開いた候補を忘れるよう、`key` に語を渡して使う。 */
export function PlaceMatches({ search, query, alone, members, assemblies }: Props) {
  const [chosen, setChosen] = useState<Place | null>(null);
  const resultId = useId();
  if (search.status === "loading") return alone && <p className="note">「{query}」が市区町村名かどうかを確かめています…</p>;
  if (search.status === "failed") {
    return (
      <p className="note">
        市区町村と選挙区の対応表を読み込めませんでした。「{query}」が市区町村名かどうかは、確かめられていません。
        <button type="button" className="members-other" onClick={search.retry}>
          もう一度読み込む
        </button>
      </p>
    );
  }
  const { places, meta } = search;
  if (places.length === 0) return null;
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
          「{query}」は {places.length} か所あります。住んでいる所を選んでください。{zipEntry}からもさがせます。
        </p>
      )}
      <div id={resultId}>{open && <PlaceResult place={open} meta={meta} members={members} assemblies={assemblies} />}</div>
    </section>
  );
}

function PlaceResult({ place, meta, members, assemblies }: { place: Place; meta: DistrictsMeta | null } & Pick<Props, "members" | "assemblies">) {
  const districts = placeDistricts(place);
  const several = place.municipalities.length > 1;
  const split = place.municipalities.filter((m) => m.shugiin.length > 1);
  return (
    <div className="zip__result">
      <h2 className="members-place">{place.name}の選挙区</h2>
      {several && districts.shugiin.length > 1 && (
        <p className="note">
          衆議院の小選挙区は、{place.name.endsWith("市") ? "区" : "町村"}ごとに違います。選挙区の横に書いた名前から選んでください。{zipEntry}からもさがせます。
        </p>
      )}
      {split.length > 0 && (
        <p className="note zip__maps">
          {split.map((m) => m.name).join("、")}は、町名によって衆議院の小選挙区が違います。市区町村名や郵便番号からは 1 つに決められないので、候補をすべて出しています。
          <DistrictMapLinks maps={districtMaps(prefecturesOf(districts), meta)} />
        </p>
      )}
      <DistrictRows by="市区町村名" districts={districts} meta={meta} members={members} assemblies={assemblies} areas={several ? (district) => areasIn(place, district) : undefined} />
    </div>
  );
}
