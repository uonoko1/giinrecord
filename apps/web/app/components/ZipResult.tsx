/**
 * 郵便番号か市区町村名の検索結果。国会の両院と都道府県議会について、その地域の議員への道を並べる。
 * 対応が一次資料に無いもの（県議会の選挙区）は、決めずにそう書く。
 */
import { Link } from "react-router";
import type { Assembly, DistrictsMeta, House, ZipDistricts } from "@seiji-kiroku/shared";
import { assemblyPath, disclosureForPrefecture } from "../lib/assemblies";
import { SANGIIN_PROPORTIONAL, SHUGIIN_BLOCKS_SOURCE, type SeatMember, ZIP_MULTIPLE, membersByDistrictUrl, prefecturesOf, shugiinBlocksOf, splitMunicipalitiesOf } from "../lib/districts";
import { formatDate } from "../lib/format";

/** `members` が null なのは名簿を読めなかったとき。氏名は出さず、選挙区のリンクだけを出す。 */
export type Found = { zip: string; districts: ZipDistricts; meta: DistrictsMeta | null; members: readonly SeatMember[] | null };

type Source = { name: string; url: string };

/** 行き先が同じ画面（/members）のとき、さがした語を消して一覧を出すための目印。 */
export const FROM_DISTRICT = { fromDistrict: true };

export function ZipResult({ found: { zip, districts, meta, members }, assemblies }: { found: Found; assemblies: readonly Assembly[] }) {
  const multiple = districts.sangiin.length > 1 || districts.shugiin.length > 1;
  const municipalities = districts.municipalities ?? [];
  return (
    <section className="zip__result" aria-label={`郵便番号 ${zip} の選挙区`}>
      <h3 className="zip__title">
        〒{zip.slice(0, 3)}-{zip.slice(3)}
      </h3>
      {multiple && <MultipleNote split={meta ? splitMunicipalitiesOf(districts, meta) : []} maps={districtMaps(prefecturesOf(districts), meta)} />}
      <DistrictRows by="郵便番号" districts={districts} meta={meta} members={members} assemblies={assemblies}>
        {municipalities.length > 0 && (
          <div className="zip__item">
            <dt>市区町村</dt>
            <dd>{municipalities.join("、")}</dd>
          </div>
        )}
      </DistrictRows>
    </section>
  );
}

const sourceIn = (meta: DistrictsMeta | null, name: string): Source | undefined => meta?.sources.find((s) => s.name.includes(name));

type Rows = Omit<Found, "zip"> & {
  by: "郵便番号" | "市区町村名";
  assemblies: readonly Assembly[];
  /** 小選挙区に入る区・町村（政令市や郡でさがしたとき） */
  areas?: (district: string) => string;
  children?: React.ReactNode;
};

export function DistrictRows({ by, districts, meta, members, assemblies, areas, children }: Rows) {
  const prefectures = prefecturesOf(districts);
  return (
    <>
      <dl className="zip__rows">
        {children}
        <DietRow label="参議院" house="sangiin" districts={districts.sangiin} members={members}>
          <Link to={membersByDistrictUrl("sangiin", SANGIIN_PROPORTIONAL)} state={FROM_DISTRICT}>
            比例代表（全国）の議員
          </Link>
        </DietRow>
        <DietRow label="衆議院" house="shugiin" districts={districts.shugiin} members={members} areas={areas}>
          {shugiinBlocksOf(prefectures).map((block) => (
            <Link key={block} to={membersByDistrictUrl("shugiin", `（比）${block}`)} state={FROM_DISTRICT}>
              比例代表（{block}）の議員
            </Link>
          ))}
        </DietRow>
        {prefectures.map((pref) => (
          <PrefecturalRow key={pref} pref={pref} by={by} assemblies={assemblies} />
        ))}
      </dl>
      <p className="note">
        出典：
        <SourceLink source={sourceIn(meta, "日本郵便")} label="日本郵便 郵便番号データ" />
        {meta ? `（${formatDate(meta.asOf.kenAll)} 更新）` : ""}・
        <SourceLink source={sourceIn(meta, "総務省")} label="総務省 衆議院小選挙区の区割り" />
        {meta ? `（${formatDate(meta.asOf.shugiinDistricts)} 施行）` : ""}・
        <SourceLink source={SHUGIIN_BLOCKS_SOURCE} label={SHUGIIN_BLOCKS_SOURCE.name} />
        。市区町村の単位で対応づけています。
      </p>
    </>
  );
}

type DistrictMap = { pref: string; url: string | undefined };

export const districtMaps = (prefectures: string[], meta: DistrictsMeta | null): DistrictMap[] => prefectures.map((pref) => ({ pref, url: sourceIn(meta, `（${pref}）`)?.url }));

function MultipleNote({ split, maps }: { split: string[]; maps: DistrictMap[] }) {
  return (
    <p className="note zip__maps">
      {ZIP_MULTIPLE}
      {split.length > 0 && `（${split.join("、")}は複数の小選挙区にまたがります）`}。
      <DistrictMapLinks maps={maps} />
    </p>
  );
}

/** 町名ごとの区割りは総務省の都道府県別の PDF にだけある。どの選挙区かは、そこで読む人が決める。 */
export function DistrictMapLinks({ maps }: { maps: DistrictMap[] }) {
  return maps.map(({ pref, url }) => url && (
    <a key={pref} href={url} target="_blank" rel="noopener noreferrer">
      {pref}の小選挙区の区域（総務省）
    </a>
  ));
}

type DietRowProps = { label: string; house: House; districts: string[]; members: Found["members"]; areas?: (district: string) => string; children: React.ReactNode };

function DietRow({ label, house, districts, members, areas, children }: DietRowProps) {
  return (
    <div className="zip__item">
      <dt>{label}</dt>
      <dd>
        {districts.map((district) => (
          <div key={district} className="zip__seat">
            <Link className="zip__district" to={membersByDistrictUrl(house, district)} state={FROM_DISTRICT}>
              {district}
            </Link>
            {areas && <span className="zip__areas">{areas(district)}</span>}
            {members && <SeatMembers members={members.filter((m) => m.house === house && m.district === district)} />}
          </div>
        ))}
        <div className="zip__seat">{children}</div>
      </dd>
    </div>
  );
}

function SeatMembers({ members }: { members: SeatMember[] }) {
  if (members.length === 0) return <span>いまの名簿に、この選挙区の議員は載っていません</span>;
  return (
    <ul className="zip__members">
      {members.map((m) => (
        <li key={m.id}>
          <Link to={`/members/${m.id}`}>{m.name}</Link>
          <span className="zip__group">{m.group}</span>
        </li>
      ))}
    </ul>
  );
}

/** 収録していない県のリンク先は、議員ごとの賛否をその議会が公開しているかの調査の行（/assemblies）。 */
function PrefecturalRow({ pref, by, assemblies }: { pref: string; by: Rows["by"]; assemblies: readonly Assembly[] }) {
  const id = disclosureForPrefecture(pref)?.assemblyId;
  const assembly = assemblies.find((a) => a.id === id);
  const kind = `${pref.slice(-1)}議会`;
  return (
    <div className="zip__item">
      <dt>{kind}</dt>
      <dd>
        {assembly ? (
          <div className="zip__seat">
            <Link className="zip__district" to={assemblyPath(assembly.id)}>
              {assembly.name}
            </Link>
            <p className="note">議員の一覧と、議案ごとの賛否があります。{kind}の選挙区は、{by}からは決められません。</p>
          </div>
        ) : (
          <div className="zip__seat">
            {pref}議会は、このサイトに収録していません。<Link to={`/assemblies#${id}`}>議員ごとの賛否の公開状況</Link>
          </div>
        )}
      </dd>
    </div>
  );
}

function SourceLink({ source, label }: { source: Source | undefined; label: string }) {
  return source ? (
    <a href={source.url} rel="noreferrer">
      {label}
    </a>
  ) : (
    label
  );
}
