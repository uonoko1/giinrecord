/**
 * 郵便番号 → 選挙区の解決（Issue #111）。
 * 入力: KEN_ALL の行、総務省 PDF の区域（別表第一）、北海道の振興局所管市町村。
 *
 * 推定しない:
 * - 市区町村の粒度で解決する。別表が市区を分割している（括弧で一部の区域を指定している）ときは、その市区の全郵便番号に
 *   候補の区を全部並べる。町丁目・番地で絞り込まない（KEN_ALL の町域と別表の区域の対応は一次資料に無い）。
 * - 別表の単位が KEN_ALL の市区町村 1 つに紐づかない、KEN_ALL の市区町村に区が 1 つも付かない、別表に無い都道府県がある —— いずれも失敗。
 * - 同じ郵便番号が複数の市区町村・都道府県にまたがる行（KEN_ALL に実在）は和集合。
 */
import type { KenAllRow } from "./ken-all.ts";
import { GAIJI } from "./pdf-text.ts";
import { splitTopLevel, type DistrictUnit, type PrefectureDistricts } from "./soumu-districts.ts";
import { RENAMED_MUNICIPALITIES, SANGIIN_MERGED_DISTRICTS, TOKYO_BRANCH_OFFICES } from "./static-areas.ts";

export interface ResolvedMunicipality {
  code: string;
  pref: string;
  city: string;
  /** KEN_ALL の読み（全角カタカナ）。 */
  prefKana: string;
  cityKana: string;
  /** 名簿表記、番号順。分割された市区は複数。 */
  shugiin: string[];
  split: boolean;
}
export interface ZipDistricts {
  sangiin: string[];
  shugiin: string[];
  /** 「東京都千代田区」の形。団体コード順。複数の市区町村にまたがる郵便番号は全部（#120）。 */
  municipalities: string[];
}
export interface ResolveResult {
  municipalities: ResolvedMunicipality[];
  byZip: Record<string, ZipDistricts>;
  splits: ResolvedMunicipality[];
}

export class DistrictResolveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DistrictResolveError";
  }
}

const prefShort = (pref: string) => (pref === "北海道" ? pref : pref.replace(/[都府県]$/, ""));
export const sangiinDistrict = (pref: string) => SANGIIN_MERGED_DISTRICTS[pref] ?? prefShort(pref);
export const shugiinDistrict = (pref: string, number: number) => `${prefShort(pref)}${number}`;

/** 互換漢字（塚 U+FA10）→ NFKC、ヶ/ヵ → ケ/カ、驒 → 騨。 */
const norm = (s: string) => s.normalize("NFKC").replace(/ヶ/g, "ケ").replace(/ヵ/g, "カ").replace(/驒/g, "騨");
/** 〓 は任意の 1 文字。 */
function eq(pattern: string, name: string): boolean {
  const a = [...pattern];
  const b = [...name];
  return a.length === b.length && a.every((c, i) => c === GAIJI || c === b[i]);
}
function endsWith(pattern: string, name: string): boolean {
  const n = [...name];
  const len = [...pattern].length;
  return n.length >= len && eq(pattern, n.slice(-len).join(""));
}
const stripGun = (name: string) => name.replace(/^.*?郡/, "");
const byCodeOrder = (a: { code: string }, b: { code: string }) => (a.code < b.code ? -1 : 1);

interface Muni extends Municipality { norm: string; districts: Set<number>; partial: boolean }
interface Expanded { name: string; partial: boolean }
export type Municipality = Pick<KenAllRow, "code" | "pref" | "city" | "prefKana" | "cityKana">;

/** 全国地方公共団体コードで一意にする。同じコードに別名か別の読みがあれば失敗。 */
export function municipalitiesOf(rows: Municipality[]): Municipality[] {
  const byCode = new Map<string, Municipality>();
  for (const { code, pref, city, prefKana, cityKana } of rows) {
    const r = { code, pref, city, prefKana, cityKana };
    const m = byCode.get(code);
    if (!m) byCode.set(code, r);
    else if (m.city !== r.city || m.pref !== r.pref) throw new DistrictResolveError(`KEN_ALL: code ${r.code} has two names: ${m.pref}${m.city} / ${r.pref}${r.city}`);
    else if (m.cityKana !== r.cityKana || m.prefKana !== r.prefKana) throw new DistrictResolveError(`KEN_ALL: code ${r.code} has two readings: ${m.prefKana}${m.cityKana} / ${r.prefKana}${r.cityKana}`);
  }
  return [...byCode.values()].sort(byCodeOrder);
}

export function resolveDistricts(rows: KenAllRow[], prefectures: PrefectureDistricts[], hokkaidoBureaus: Map<string, string[]>, municipalities = municipalitiesOf(rows)): ResolveResult {
  const resolved = resolveMunicipalities(municipalities, prefectures, hokkaidoBureaus);
  return { municipalities: resolved, byZip: zipDistricts(rows, resolved), splits: resolved.filter((m) => m.split) };
}

export function resolveMunicipalities(municipalities: Municipality[], prefectures: PrefectureDistricts[], hokkaidoBureaus: Map<string, string[]>): ResolvedMunicipality[] {
  const byCode = new Map<string, Muni>(municipalities.map((r) => [r.code, { ...r, norm: norm(r.city), districts: new Set(), partial: false }]));
  const byPref = new Map<string, Muni[]>();
  for (const m of byCode.values()) byPref.set(m.pref, [...(byPref.get(m.pref) ?? []), m]);

  const prefTable = new Map(prefectures.map((p) => [p.pref, p]));
  for (const pref of byPref.keys()) if (!prefTable.has(pref)) throw new DistrictResolveError(`no district table for ${pref}`);

  for (const { pref, districts } of prefectures) {
    const munis = byPref.get(pref) ?? [];
    for (const { number, units } of districts) {
      for (const u of units) {
        for (const { name, partial } of expandUnit(u, pref, munis, hokkaidoBureaus)) {
          for (const m of findMunis(name, `第${number}区 「${u.raw}」`, pref, munis)) {
            m.districts.add(number);
            if (partial) m.partial = true;
          }
        }
      }
    }
  }

  return [...byCode.values()].sort(byCodeOrder).map((m) => {
    if (!m.districts.size) throw new DistrictResolveError(`${m.pref}${m.city} (${m.code}) has no district in the table`);
    if (m.partial && m.districts.size < 2) throw new DistrictResolveError(`${m.pref}${m.city} (${m.code}) is listed as a partial area but appears in only one district`);
    const numbers = [...m.districts].sort((a, b) => a - b);
    return { code: m.code, pref: m.pref, city: m.city, prefKana: m.prefKana, cityKana: m.cityKana, shugiin: numbers.map((n) => shugiinDistrict(m.pref, n)), split: numbers.length > 1 };
  });
}

/** 別表の 1 単位を、KEN_ALL で引ける市区町村名に開く。 */
function expandUnit(u: DistrictUnit, pref: string, munis: Muni[], hokkaidoBureaus: Map<string, string[]>): Expanded[] {
  if (/振興局管内$/.test(u.name)) {
    const bureau = u.name.replace(/^北海道/, "").replace(/管内$/, "");
    const list = hokkaidoBureaus.get(bureau);
    if (!list) throw new DistrictResolveError(`${pref}: bureau 「${bureau}」 not in the Hokkaido bureau table (${[...hokkaidoBureaus.keys()].join(", ")})`);
    // 市は別表に直接載るので、振興局管内は町村だけ
    return list.filter((n) => /[町村]$/.test(n)).map((name) => ({ name, partial: false }));
  }
  if (/支庁管内$/.test(u.name)) {
    const list = TOKYO_BRANCH_OFFICES.areas[u.name];
    if (!list) throw new DistrictResolveError(`${pref}: 「${u.name}」 not in the Tokyo branch office table`);
    return list.map((name) => ({ name, partial: false }));
  }
  if (/郡$/.test(u.name)) {
    if (u.area === undefined) {
      const all = munis.filter((m) => m.norm.startsWith(norm(u.name)));
      if (!all.length) throw new DistrictResolveError(`${pref}: 「${u.name}」 has no municipality in KEN_ALL`);
      return all.map((m) => ({ name: m.city, partial: false }));
    }
    // 郡（町村、…）は町村の列挙。町村の後にさらに括弧があればその町村の一部
    return splitTopLevel(u.area).map((item) => {
      const m = /^([^（(]+)(?:[（(](.*)[）)])?$/.exec(item);
      if (!m) throw new DistrictResolveError(`${pref}: cannot parse 「${item}」 in 「${u.raw}」`);
      return { name: u.name + m[1], partial: m[2] !== undefined };
    });
  }
  return [{ name: u.name, partial: u.area !== undefined }];
}

/** 完全一致 → 区の再編前の名前（再編後の区すべて）→ 郡を除いた町村名の完全一致 → 末尾一致（三宅島三宅村）。各段で 1 つに決まらなければ失敗。 */
function findMunis(name: string, context: string, pref: string, munis: Muni[]): Muni[] {
  const n = norm(name);
  const exact = munis.filter((m) => eq(n, m.norm));
  if (exact.length) return [unique(name, exact, context, pref)];
  const renamed = RENAMED_MUNICIPALITIES.find((r) => r.pref === pref)?.former ?? {};
  if (renamed[name]) return renamed[name].map((r) => ({ ...unique(r.name, munis.filter((m) => eq(norm(r.name), m.norm)), `${context} (再編後 ${r.name})`, pref) }));
  const town = munis.filter((m) => /[町村]$/.test(n) && eq(n, stripGun(m.norm)));
  if (town.length) return [unique(name, town, context, pref)];
  return [unique(name, munis.filter((m) => endsWith(n, m.norm)), context, pref)];
}

function unique(pattern: string, cands: Muni[], context: string, pref: string): Muni {
  if (cands.length === 1) return cands[0];
  if (cands.length === 0) throw new DistrictResolveError(`${pref} ${context}: 「${pattern}」 matches no municipality in KEN_ALL`);
  throw new DistrictResolveError(`${pref} ${context}: 「${pattern}」 is ambiguous: ${cands.map((c) => c.city).join(" / ")}`);
}

export function zipDistricts(rows: KenAllRow[], municipalities: ResolvedMunicipality[]): Record<string, ZipDistricts> {
  const byCode = new Map(municipalities.map((m) => [m.code, m]));
  const sets = new Map<string, { sangiin: Set<string>; shugiin: Set<string>; codes: Set<string> }>();
  for (const r of rows) {
    const m = byCode.get(r.code);
    if (!m) throw new DistrictResolveError(`KEN_ALL: ${r.pref}${r.city} (${r.code}) is not in the resolved municipalities`);
    let s = sets.get(r.zip);
    if (!s) { s = { sangiin: new Set(), shugiin: new Set(), codes: new Set() }; sets.set(r.zip, s); }
    s.sangiin.add(sangiinDistrict(r.pref));
    for (const d of m.shugiin) s.shugiin.add(d);
    s.codes.add(r.code);
  }
  const byZip: Record<string, ZipDistricts> = {};
  for (const [zip, s] of [...sets].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const names = [...s.codes].sort().map((code) => { const m = byCode.get(code)!; return `${m.pref}${m.city}`; });
    byZip[zip] = { sangiin: [...s.sangiin].sort(), shugiin: [...s.shugiin].sort(byDistrictNumber), municipalities: names };
  }
  return byZip;
}

const byDistrictNumber = (a: string, b: string) => {
  const [pa, na] = [a.replace(/\d+$/, ""), Number(a.match(/\d+$/)?.[0])];
  const [pb, nb] = [b.replace(/\d+$/, ""), Number(b.match(/\d+$/)?.[0])];
  return pa === pb ? na - nb : pa < pb ? -1 : 1;
};
