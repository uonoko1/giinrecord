/**
 * Home の郵便番号入力（Issue 112）。郵便番号の分割ファイル（lib/districts.ts）を実行時に fetch するのでクライアント専用。
 * 解決は市区町村の粒度。候補が複数なら全部並べ、どれかを選ばない（推定しない）。
 */
import { useEffect, useId, useState } from "react";
import { Link } from "react-router";
import type { DistrictsMeta, ZipDistricts } from "@seiji-kiroku/shared";
import { DISTRICTS_META_URL, ZIP_MULTIPLE, ZIP_NOT_FOUND, membersByDistrictUrl, normalizeZip, readJsonOrNull, splitMunicipalitiesOf, zipShardUrl } from "../lib/districts";
import { formatDate } from "../lib/format";

export const ZIP_INVALID = "郵便番号は7桁で入力してください";
export const ZIP_FETCH_FAILED = "取得に失敗しました";

export type ZipLookupFn = (zip: string) => Promise<ZipDistricts | null>;
export type DistrictsMetaLoader = () => Promise<DistrictsMeta | null>;

/** null は「見つからない」、例外は「取得に失敗しました」（readJsonOrNull の分け方、Issue 120）。 */
export async function fetchZipDistricts(zip: string): Promise<ZipDistricts | null> {
  const url = zipShardUrl(zip);
  const shard = await readJsonOrNull<Record<string, ZipDistricts>>(await fetch(url), url);
  return shard?.[zip] ?? null;
}

export async function fetchDistrictsMeta(): Promise<DistrictsMeta | null> {
  return readJsonOrNull<DistrictsMeta>(await fetch(DISTRICTS_META_URL), DISTRICTS_META_URL);
}

type Found = { zip: string; districts: ZipDistricts; meta: DistrictsMeta | null };

type State =
  | { status: "idle" }
  | { status: "loading"; zip: string }
  | { status: "message"; text: string }
  | ({ status: "found" } & Found);

export function ZipLookup({ lookup = fetchZipDistricts, loadMeta = fetchDistrictsMeta }: { lookup?: ZipLookupFn; loadMeta?: DistrictsMetaLoader }) {
  const [mounted, setMounted] = useState(false);
  const [input, setInput] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  const inputId = useId();

  useEffect(() => setMounted(true), []);

  // プリレンダーされた HTML（JS 無し）では入口だけ。議員一覧の絞り込みは JS が要るので、選挙区ごとに並ぶ議会のページへ送る
  if (!mounted) {
    return (
      <Link className="entry__link" to="/assemblies">
        選挙区からさがす
        <span className="entry__sub">　議会のページに、選挙区ごとの議員の一覧</span>
      </Link>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const zip = normalizeZip(input);
    if (zip === null) {
      setState({ status: "message", text: ZIP_INVALID });
      return;
    }
    setState({ status: "loading", zip });
    try {
      const [districts, meta] = await Promise.all([lookup(zip), loadMeta().catch(() => null)]);
      setState(districts === null ? { status: "message", text: ZIP_NOT_FOUND } : { status: "found", zip, districts, meta });
    } catch {
      setState({ status: "message", text: ZIP_FETCH_FAILED });
    }
  }

  return (
    <div className="zip">
      <form className="zip__form" onSubmit={submit}>
        <label className="zip__label" htmlFor={inputId}>
          郵便番号から選挙区をさがす
        </label>
        <div className="zip__row">
          <input
            id={inputId}
            className="zip__input"
            type="text"
            inputMode="numeric"
            autoComplete="postal-code"
            placeholder="例：100-0001"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit" className="zip__button">
            選挙区をさがす
          </button>
        </div>
      </form>
      {state.status === "loading" && (
        <p className="note" role="status">
          検索中…
        </p>
      )}
      {state.status === "message" && (
        <p className="note" role="status">
          {state.text}
        </p>
      )}
      {state.status === "found" && <ZipResult zip={state.zip} districts={state.districts} meta={state.meta} />}
    </div>
  );
}

function DistrictLinks({ names }: { names: string[] }) {
  return (
    <span className="zip__links">
      {names.map((name) => (
        <Link key={name} className="zip__district" to={membersByDistrictUrl(name)}>
          {name}
        </Link>
      ))}
    </span>
  );
}

function SourceLink({ source, label }: { source: DistrictsMeta["sources"][number] | undefined; label: string }) {
  return source ? (
    <a href={source.url} rel="noreferrer">
      {label}
    </a>
  ) : (
    label
  );
}

function ZipResult({ zip, districts, meta }: Found) {
  const multiple = districts.sangiin.length > 1 || districts.shugiin.length > 1;
  const municipalities = districts.municipalities ?? [];
  const split = meta ? splitMunicipalitiesOf(districts, meta) : [];
  const source = (name: string) => meta?.sources.find((s) => s.name.includes(name));
  return (
    <section className="zip__result" aria-label={`郵便番号 ${zip} の選挙区`}>
      <h3 className="zip__title">
        〒{zip.slice(0, 3)}-{zip.slice(3)}
      </h3>
      <dl className="zip__rows">
        {municipalities.length > 0 && (
          <div className="zip__item">
            <dt>市区町村</dt>
            <dd>{municipalities.join("、")}</dd>
          </div>
        )}
        <div className="zip__item">
          <dt>参議院</dt>
          <dd>
            <DistrictLinks names={districts.sangiin} />
          </dd>
        </div>
        <div className="zip__item">
          <dt>衆議院</dt>
          <dd>
            <DistrictLinks names={districts.shugiin} />
          </dd>
        </div>
      </dl>
      {multiple && (
        <p className="note">
          {ZIP_MULTIPLE}
          {split.length > 0 ? `（${split.join("、")}は複数の小選挙区にまたがります）` : ""}。候補：
          {[...districts.sangiin, ...districts.shugiin].join("、")}
        </p>
      )}
      <p className="note">
        出典：
        <SourceLink source={source("日本郵便")} label="日本郵便 郵便番号データ" />
        {meta ? `（${formatDate(meta.asOf.kenAll)} 更新）` : ""}・
        <SourceLink source={source("総務省")} label="総務省 衆議院小選挙区の区割り" />
        {meta ? `（${formatDate(meta.asOf.shugiinDistricts)} 施行）` : ""}
        。市区町村の単位で対応づけています。
      </p>
    </section>
  );
}
