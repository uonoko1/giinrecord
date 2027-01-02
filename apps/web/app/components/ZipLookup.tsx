/**
 * Home の郵便番号入力（Issue 112）。郵便番号の分割ファイル（lib/districts.ts）を実行時に fetch するのでクライアント専用。
 * 解決は市区町村の粒度。候補が複数なら全部並べ、どれかを選ばない（推定しない）。
 */
import { useEffect, useId } from "react";
import { Link } from "react-router";
import type { Assembly, DistrictsMeta, ZipDistricts } from "@seiji-kiroku/shared";
import { DISTRICT_MEMBERS_URL, type SeatMember, ZIP_NOT_FOUND, ZIP_NOT_FOUND_HINT, fetchDistrictsMeta, normalizeZip, readJsonOrNull, zipShardUrl } from "../lib/districts";
import { useKeptState } from "../lib/kept";
import { type Found, ZipResult } from "./ZipResult";

export const ZIP_INVALID = "郵便番号は7桁で入力してください";
export const ZIP_FETCH_FAILED = "取得に失敗しました";

export type ZipLookupFn = (zip: string) => Promise<ZipDistricts | null>;
export type DistrictsMetaLoader = () => Promise<DistrictsMeta | null>;
export type MembersLoader = () => Promise<readonly SeatMember[] | null>;

/** null は「見つからない」、例外は「取得に失敗しました」（readJsonOrNull の分け方、Issue 120）。 */
export async function fetchZipDistricts(zip: string): Promise<ZipDistricts | null> {
  const url = zipShardUrl(zip);
  const shard = await readJsonOrNull<Record<string, ZipDistricts>>(await fetch(url), url);
  return shard?.[zip] ?? null;
}

export async function fetchDistrictMembers(): Promise<SeatMember[] | null> {
  return readJsonOrNull<SeatMember[]>(await fetch(DISTRICT_MEMBERS_URL), DISTRICT_MEMBERS_URL);
}

type Props = { assemblies?: readonly Assembly[]; lookup?: ZipLookupFn; loadMeta?: DistrictsMetaLoader; loadMembers?: MembersLoader };

type State =
  | { status: "idle" }
  | { status: "loading"; zip: string }
  | { status: "message"; text: string }
  | ({ status: "found" } & Found);

export function ZipLookup({ assemblies = [], lookup = fetchZipDistricts, loadMeta = fetchDistrictsMeta, loadMembers = fetchDistrictMembers }: Props) {
  const [mounted, setMounted] = useKeptState("mounted", false);
  const [input, setInput] = useKeptState("zip", "");
  const [state, setState] = useKeptState<State>("zip result", { status: "idle" });
  const inputId = useId();

  useEffect(() => {
    setMounted(true);
    // 調べている途中で離れた。結果はもう届かない
    if (state.status === "loading") setState({ status: "idle" });
  }, []);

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
      const [districts, meta, members] = await Promise.all([lookup(zip), loadMeta().catch(() => null), loadMembers().catch(() => null)]);
      setState(districts === null ? { status: "message", text: ZIP_NOT_FOUND } : { status: "found", zip, districts, meta, members });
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
          {state.text === ZIP_NOT_FOUND && (
            <>
              。{ZIP_NOT_FOUND_HINT}住所の郵便番号でさがすか、<Link to="/members">議員一覧</Link>で選挙区を選んでください。
            </>
          )}
        </p>
      )}
      {state.status === "found" && <ZipResult found={state} assemblies={assemblies} />}
    </div>
  );
}
