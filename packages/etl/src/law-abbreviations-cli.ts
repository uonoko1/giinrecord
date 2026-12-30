import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { LawAbbreviations } from "@seiji-kiroku/shared";
import { fetchText } from "./fetch.ts";
import { stableJson } from "./json.ts";
import { fetchLawNames } from "./sources/egov-laws.ts";

/**
 * 法律の略称と旧名称を data/laws/abbreviations.json に書く。日次の ETL からは呼ばない（docs/ops/etl.md）。
 * Usage: pnpm etl:law-abbreviations
 */
const DIR = fileURLToPath(new URL("../../../data/laws/", import.meta.url));

const fetchedAt = new Date().toISOString();
const laws = await fetchLawNames((url) => fetchText(url, "utf-8", { noCache: true }), fetchedAt.slice(0, 10));
const file: LawAbbreviations = {
  source: {
    name: "法令API Version 2（e-Gov法令検索）",
    url: "https://laws.e-gov.go.jp/api/2/swagger-ui/",
    license: "公共データ利用規約（第1.0版）",
    licenseUrl: "https://www.digital.go.jp/resources/open_data/public_data_license_v1.0",
    note: "法令APIの法律の一覧から、法令ID・法令名（改正前の名称を含む）・法令略称を抜き出して議員レコードが作成",
    fetchedAt,
  },
  laws,
};
await mkdir(DIR, { recursive: true });
await writeFile(`${DIR}abbreviations.json`, stableJson(file));
console.log(`laws: ${laws.length}, with abbreviations: ${laws.filter((l) => l.abbreviations.length > 0).length}, renamed: ${laws.filter((l) => l.formerTitles).length}`);
