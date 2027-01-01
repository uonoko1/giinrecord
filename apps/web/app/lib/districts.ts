/**
 * 郵便番号 → 選挙区（#112）。ブラウザとビルドスクリプトの両方で動くので Node API を使わない。
 * by-zip.json は約 10 MB でバンドルできないため、ビルド時に上3桁ごとに分割し（scripts/shard-districts.ts）、
 * 入力欄はその 1 ファイルだけを fetch する。解決は市区町村の粒度で、候補が複数なら全部並べる（推定しない）。
 */
import type { DistrictsMeta, House, ZipDistricts } from "@seiji-kiroku/shared";
import { DIET_ASSEMBLY_IDS, type MemberSummary } from "./data-contract";

export const ZIP_NOT_FOUND = "該当する郵便番号が見つかりません";
/** 会社・役所などの個別番号は KEN_ALL（住所の郵便番号）に無い。 */
export const ZIP_NOT_FOUND_HINT = "会社や役所などに割り当てられた個別の郵便番号は、使っている日本郵便のデータ（住所の郵便番号）に入っていません。";
export const ZIP_MULTIPLE = "この郵便番号は複数の選挙区にまたがります";

/** build/client 相対。nginx は /data/ を 1h キャッシュで配信する。 */
export const DISTRICTS_DATA_PATH = "data/districts";
export const DISTRICTS_META_URL = `/${DISTRICTS_DATA_PATH}/meta.json`;
export const DISTRICT_MEMBERS_URL = `/${DISTRICTS_DATA_PATH}/members.json`;

export const ZIP_PREFIX_LENGTH = 3;

/** ハイフン・長音・マイナス・ダッシュ類（見分けにくい字形を並べている）、空白、〒 */
const SEPARATORS = /[\s　〒\-‐‑‒–—−ー－]/g;

/** 7 桁にならなければ null（入力欄は送信せず、案内だけ出す）。 */
export function normalizeZip(input: string): string | null {
  const digits = input.normalize("NFKC").replace(SEPARATORS, "");
  return /^\d{7}$/.test(digits) ? digits : null;
}

export function zipPrefix(zip: string): string {
  return zip.slice(0, ZIP_PREFIX_LENGTH);
}

export function zipShardUrl(zip: string): string {
  return `/${DISTRICTS_DATA_PATH}/zip/${zipPrefix(zip)}.json`;
}

export function shardByZip(byZip: Record<string, ZipDistricts>): Map<string, Record<string, ZipDistricts>> {
  const shards = new Map<string, Record<string, ZipDistricts>>();
  for (const [zip, districts] of Object.entries(byZip)) {
    const prefix = zipPrefix(zip);
    const shard = shards.get(prefix);
    if (shard) shard[zip] = districts;
    else shards.set(prefix, { [zip]: districts });
  }
  return shards;
}

/** 選挙区名は名簿と同じ表記なので、変換せずに渡す。宮城県議会にも「宮城」選挙区があるので、院も渡す。 */
export function membersByDistrictUrl(house: House, district: string): string {
  return `/members?assembly=${DIET_ASSEMBLY_IDS[house]}&district=${encodeURIComponent(district)}`;
}

/** 参議院の比例代表（全国で 1 つ）の、名簿での選挙区名。 */
export const SANGIIN_PROPORTIONAL = "比例";

/** 郵便番号の結果に氏名を出す人。 */
export type SeatMember = Pick<MemberSummary, "id" | "name" | "group" | "house" | "district">;

/** 国会の、比例でない選挙区の現職。トップに名簿の全件（gzip 約 50KB）を読ませないために抜き出す（#441）。 */
export function seatMembers(members: readonly MemberSummary[]): SeatMember[] {
  return members
    .filter((m) => m.current !== false && (m.assemblyId ?? DIET_ASSEMBLY_IDS[m.house]) === DIET_ASSEMBLY_IDS[m.house] && !/^(比例|（比）)/.test(m.district))
    .map(({ id, name, group, house, district }) => ({ id, name, group, house, district }));
}

export const SHUGIIN_BLOCKS_SOURCE = { name: "公職選挙法 別表第二", url: "https://laws.e-gov.go.jp/law/325AC1000000100" };

/** 衆議院の比例代表の選挙区（公職選挙法 別表第二）。名簿の選挙区名は「（比）東北」。 */
export const SHUGIIN_BLOCKS: Readonly<Record<string, readonly string[]>> = {
  北海道: ["北海道"],
  東北: ["青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県"],
  北関東: ["茨城県", "栃木県", "群馬県", "埼玉県"],
  南関東: ["千葉県", "神奈川県", "山梨県"],
  東京: ["東京都"],
  北陸信越: ["新潟県", "富山県", "石川県", "福井県", "長野県"],
  東海: ["岐阜県", "静岡県", "愛知県", "三重県"],
  近畿: ["滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県"],
  中国: ["鳥取県", "島根県", "岡山県", "広島県", "山口県"],
  四国: ["徳島県", "香川県", "愛媛県", "高知県"],
  九州: ["福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"],
};

const PREFECTURES = Object.values(SHUGIIN_BLOCKS).flat();

/** 市区町村名（「宮城県仙台市青葉区」）の先頭の都道府県。県をまたぐ郵便番号では 2 つになる。 */
export function prefecturesOf({ municipalities = [] }: ZipDistricts): string[] {
  return PREFECTURES.filter((pref) => municipalities.some((name) => name.startsWith(pref)));
}

export function shugiinBlocksOf(prefectures: readonly string[]): string[] {
  return Object.keys(SHUGIIN_BLOCKS).filter((block) => SHUGIIN_BLOCKS[block]!.some((pref) => prefectures.includes(pref)));
}

type SplitMunicipality = DistrictsMeta["splitMunicipalities"][number];

const municipalityName = (m: SplitMunicipality): string => `${m.pref}${m.city}`;

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join("\0") === [...b].sort().join("\0");
}

/**
 * 小選挙区の候補の集合と一致する分割市区町村。by-zip.json に市区町村名が無い（#120 より前の月次 ETL の出力）
 * ときの名前の手がかりはこれだけ。1 件に絞れなければ（都道府県をまたぐ郵便番号など）null。
 */
export function splitMunicipalityFor(districts: ZipDistricts, meta: DistrictsMeta): SplitMunicipality | null {
  if (districts.shugiin.length < 2) return null;
  const hits = meta.splitMunicipalities.filter((m) => sameSet(m.shugiin, districts.shugiin));
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

/**
 * この郵便番号の市区町村のうち分割市区町村の名前（「東京都中央区」）。by-zip.json の市区町村名と突き合わせれば
 * 札幌市厚別区＋清田区のような分割でない市区の和集合を除けるので、名前があればそちらを使う。
 */
export function splitMunicipalitiesOf(districts: ZipDistricts, meta: DistrictsMeta): string[] {
  if (districts.shugiin.length < 2) return [];
  if (districts.municipalities) {
    const splitNames = new Set(meta.splitMunicipalities.map(municipalityName));
    return districts.municipalities.filter((name) => splitNames.has(name));
  }
  const one = splitMunicipalityFor(districts, meta);
  return one ? [municipalityName(one)] : [];
}

/**
 * 404・JSON でない 200（プリレンダーの SPA フォールバックが index.html を返す）・壊れた本文は「無い」として null。
 * それ以外の非 2xx は取得失敗として例外（#120）。
 */
export async function readJsonOrNull<T>(res: Response, url: string): Promise<T | null> {
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  if (!/\bjson\b/i.test(res.headers.get("content-type") ?? "")) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function fetchDistrictsMeta(): Promise<DistrictsMeta | null> {
  return readJsonOrNull<DistrictsMeta>(await fetch(DISTRICTS_META_URL), DISTRICTS_META_URL);
}
