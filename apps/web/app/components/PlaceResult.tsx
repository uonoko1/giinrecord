/** 市区町村（政令市・郡を含む）1 つの選挙区と、その議員。 */
import { useEffect, useMemo, useRef } from "react";
import { Link } from "react-router";
import type { Assembly, DistrictsMeta } from "@seiji-kiroku/shared";
import type { MemberSummary } from "../lib/data-contract";
import { prefecturesOf, seatMembers } from "../lib/districts";
import { type Place, areasIn, placeDistricts } from "../lib/places";
import { DistrictMapLinks, DistrictRows, districtMaps } from "./ZipResult";

type Props = {
  place: Place;
  meta: DistrictsMeta | null;
  members: readonly MemberSummary[];
  assemblies: readonly Assembly[];
  /** いま候補から選んで開いた */
  chosen: boolean;
};

export default function PlaceResult({ place, meta, members, assemblies, chosen }: Props) {
  // 候補が多いと、携帯では結果が画面の下に出て、押しても何も起きないように見える。
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (chosen) heading.current?.focus();
  }, [chosen, place]);
  const districts = placeDistricts(place);
  const seats = useMemo(() => seatMembers(members), [members]);
  const several = place.municipalities.length > 1;
  const split = place.municipalities.filter((m) => m.shugiin.length > 1);
  return (
    <div className="zip__result">
      <h2 className="members-place" ref={heading} tabIndex={-1}>
        {place.name}の選挙区
      </h2>
      {several && districts.shugiin.length > 1 && (
        <p className="note">
          衆議院の小選挙区は、{place.name.endsWith("市") ? "区" : "町村"}ごとに違います。選挙区の横に書いた名前から選んでください。<Link to="/">トップの郵便番号の欄</Link>からもさがせます。
        </p>
      )}
      {split.length > 0 && (
        <p className="note zip__maps">
          {split.map((m) => m.name).join("、")}は、町名によって衆議院の小選挙区が違います。市区町村名や郵便番号からは 1 つに決められないので、候補をすべて出しています。
          <DistrictMapLinks maps={districtMaps(prefecturesOf(districts), meta)} />
        </p>
      )}
      <DistrictRows by="市区町村名" districts={districts} meta={meta} members={seats} assemblies={assemblies} areas={several ? (district) => areasIn(place, district) : undefined} />
    </div>
  );
}
