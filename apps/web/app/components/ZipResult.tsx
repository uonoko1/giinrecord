/**
 * 郵便番号の検索結果。国会の両院と都道府県議会について、その地域の議員への道を並べる。
 * 対応が一次資料に無いもの（郵便番号 → 県議会の選挙区）は、決めずにそう書く。
 */
import { Link } from "react-router";
import type { Assembly, DistrictsMeta, House, ZipDistricts } from "@seiji-kiroku/shared";
import { assemblyPath, disclosureForPrefecture, isLocalMember } from "../lib/assemblies";
import type { MemberSummary } from "../lib/data-contract";
import { SANGIIN_PROPORTIONAL, SHUGIIN_BLOCKS_SOURCE, ZIP_MULTIPLE, membersByDistrictUrl, prefecturesOf, shugiinBlocksOf, splitMunicipalitiesOf } from "../lib/districts";
import { formatDate } from "../lib/format";

/** `members` が null なのは名簿を読めなかったとき。氏名は出さず、選挙区のリンクだけを出す。 */
export type Found = { zip: string; districts: ZipDistricts; meta: DistrictsMeta | null; members: readonly MemberSummary[] | null };

type Source = { name: string; url: string };

export function ZipResult({ found: { zip, districts, meta, members }, assemblies }: { found: Found; assemblies: readonly Assembly[] }) {
  const multiple = districts.sangiin.length > 1 || districts.shugiin.length > 1;
  const municipalities = districts.municipalities ?? [];
  const prefectures = prefecturesOf(districts);
  const source = (name: string) => meta?.sources.find((s) => s.name.includes(name));
  return (
    <section className="zip__result" aria-label={`郵便番号 ${zip} の選挙区`}>
      <h3 className="zip__title">
        〒{zip.slice(0, 3)}-{zip.slice(3)}
      </h3>
      {multiple && <MultipleNote split={meta ? splitMunicipalitiesOf(districts, meta) : []} maps={prefectures.map((pref) => ({ pref, url: source(`（${pref}）`)?.url }))} />}
      <dl className="zip__rows">
        {municipalities.length > 0 && (
          <div className="zip__item">
            <dt>市区町村</dt>
            <dd>{municipalities.join("、")}</dd>
          </div>
        )}
        <DietRow label="参議院" house="sangiin" districts={districts.sangiin} members={members}>
          <Link to={membersByDistrictUrl("sangiin", SANGIIN_PROPORTIONAL)}>比例代表（全国）の議員</Link>
        </DietRow>
        <DietRow label="衆議院" house="shugiin" districts={districts.shugiin} members={members}>
          {shugiinBlocksOf(prefectures).map((block) => (
            <Link key={block} to={membersByDistrictUrl("shugiin", `（比）${block}`)}>
              比例代表（{block}）の議員
            </Link>
          ))}
        </DietRow>
        {prefectures.map((pref) => (
          <PrefecturalRow key={pref} pref={pref} assemblies={assemblies} />
        ))}
      </dl>
      <p className="note">
        出典：
        <SourceLink source={source("日本郵便")} label="日本郵便 郵便番号データ" />
        {meta ? `（${formatDate(meta.asOf.kenAll)} 更新）` : ""}・
        <SourceLink source={source("総務省")} label="総務省 衆議院小選挙区の区割り" />
        {meta ? `（${formatDate(meta.asOf.shugiinDistricts)} 施行）` : ""}・
        <SourceLink source={SHUGIIN_BLOCKS_SOURCE} label={SHUGIIN_BLOCKS_SOURCE.name} />
        。市区町村の単位で対応づけています。
      </p>
    </section>
  );
}

/** 町名ごとの区割りは総務省の都道府県別の PDF にだけある。どの選挙区かは、そこで読む人が決める。 */
function MultipleNote({ split, maps }: { split: string[]; maps: { pref: string; url: string | undefined }[] }) {
  return (
    <p className="note zip__maps">
      {ZIP_MULTIPLE}
      {split.length > 0 && `（${split.join("、")}は複数の小選挙区にまたがります）`}。
      {maps.map(({ pref, url }) => url && (
        <a key={pref} href={url} target="_blank" rel="noopener noreferrer">
          {pref}の小選挙区の区域（総務省）
        </a>
      ))}
    </p>
  );
}

function DietRow({ label, house, districts, members, children }: { label: string; house: House; districts: string[]; members: Found["members"]; children: React.ReactNode }) {
  return (
    <div className="zip__item">
      <dt>{label}</dt>
      <dd>
        {districts.map((district) => (
          <div key={district} className="zip__seat">
            <Link className="zip__district" to={membersByDistrictUrl(house, district)}>
              {district}
            </Link>
            {members && <SeatMembers members={members.filter((m) => m.house === house && !isLocalMember(m) && m.current !== false && m.district === district)} />}
          </div>
        ))}
        <div className="zip__seat">{children}</div>
      </dd>
    </div>
  );
}

function SeatMembers({ members }: { members: MemberSummary[] }) {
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
function PrefecturalRow({ pref, assemblies }: { pref: string; assemblies: readonly Assembly[] }) {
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
            <p className="note">議員の一覧と、議案ごとの賛否があります。{kind}の選挙区は、郵便番号からは決められません。</p>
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
