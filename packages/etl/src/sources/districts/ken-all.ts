import iconv from "iconv-lite";
import { fetchText } from "../../fetch.ts";
import { fetchBytes } from "./fetch.ts";
import { unzipEntry } from "./zip.ts";

/**
 * 日本郵便 郵便番号データ KEN_ALL。月末更新。
 * ページ URL は旧 /zipcode/dl/kogaki-zip.html から 301 で移った先。ページは UTF-8、
 * zip の中の KEN_ALL.CSV は Shift_JIS・CRLF。
 */
export const KEN_ALL_PAGE_URL = "https://www.post.japanpost.jp/service/search/zipcode/download/kogaki-zip.html";
export const KEN_ALL_ZIP_URL = "https://www.post.japanpost.jp/service/search/zipcode/download/kogaki/zip/ken_all.zip";

/**
 * KEN_ALL.CSV の 15 列（2026-07-31 更新分で確認）: 全国地方公共団体コード, 旧郵便番号, 郵便番号,
 * 都道府県カナ, 市区町村カナ, 町域カナ, 都道府県, 市区町村, 町域, フラグ×6。
 */
const COLUMN_COUNT = 15;
const COLUMN = { code: 0, zip: 2, prefKana: 3, cityKana: 4, pref: 6, city: 7, town: 8 } as const;

/** 1 行 = 郵便番号 × 町域。同じ郵便番号が複数の市区町村（町域）にまたがれば複数行になる。 */
export interface KenAllRow {
  /** 全国地方公共団体コード（5 桁）。 */
  code: string;
  /** 郵便番号 7 桁。 */
  zip: string;
  pref: string;
  /** 原文のまま（政令市は「札幌市中央区」、郡部は「虻田郡倶知安町」、島しょは「三宅島三宅村」）。 */
  city: string;
  /** 原文のまま（「以下に掲載がない場合」も含む）。 */
  town: string;
  /** 読み。原文は半角カナで、全角にするだけ（「ﾄｳｷｮｳﾄ」→「トウキョウト」）。 */
  prefKana: string;
  cityKana: string;
}

export function parseKenAll(csv: Buffer): KenAllRow[] {
  const text = iconv.decode(csv, "Shift_JIS");
  const rows: KenAllRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const cells = parseCsvLine(line);
    if (cells.length !== COLUMN_COUNT) {
      throw new Error(`KEN_ALL: expected ${COLUMN_COUNT} columns, got ${cells.length}: ${line.slice(0, 60)}`);
    }
    rows.push({
      code: cells[COLUMN.code],
      zip: cells[COLUMN.zip],
      pref: cells[COLUMN.pref],
      city: cells[COLUMN.city],
      town: cells[COLUMN.town],
      prefKana: cells[COLUMN.prefKana].normalize("NFKC"),
      cityKana: cells[COLUMN.cityKana].normalize("NFKC"),
    });
  }
  return rows;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** ページの「YYYY年M月D日更新」を ISO 日付で返す。無ければ失敗する（as-of を推定しない）。 */
export function parseKenAllUpdated(html: string): string {
  const m = html.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日更新/);
  if (!m) throw new Error("KEN_ALL: 「YYYY年M月D日更新」 not found on the download page (layout changed?)");
  return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
}

export async function fetchKenAll(): Promise<{ rows: KenAllRow[]; updated: string }> {
  const page = await fetchText(KEN_ALL_PAGE_URL, "utf-8", { noCache: true });
  const updated = parseKenAllUpdated(page);
  const zip = await fetchBytes(KEN_ALL_ZIP_URL, { noCache: true });
  return { rows: parseKenAll(unzipEntry(zip, "KEN_ALL.CSV")), updated };
}
