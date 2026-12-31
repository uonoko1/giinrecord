/**
 * `data/` から明朝 700 で描かれる欄を読み出す（#477）。Node 専用（ビルド時と検査でしか動かない）。
 *
 * サブセットを作る側（`scripts/font-subset.ts`）と覆えているかの検査（`font-subset-coverage.test.ts`）が
 * 同じ欄を読むために 1 か所に置く。片方だけに欄が増えると、検査は緑のままサブセットが足りなくなる。
 * 欄とクラスの対応は `HeadFontDataSource` の各欄に書いてある。
 * HTML に焼き込まれない欄があるので `data/` から拾う。発言の役職は議員ページの発言タブで後から読まれ（#242）、
 * `/members` の氏名は 200 件で折りたたまれる。
 * 源が痩せたら `head-font-data-source.test.ts` が鳴る（#520 のレビューで、欄を 1 つ潰しても全部緑だった穴）。
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { HeadFontDataSource } from "./head-font-data-chars";

/** 無いファイル（親がファイルである場合を含む）は `null`。壊れた JSON は投げる。 */
function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw err;
  }
}

function listDir(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** `dataDir`（既定は `data/`）を舐めて、明朝 700 で描かれる欄だけを集める。無い欄は空。 */
export function readHeadFontDataSource(dataDir: string): HeadFontDataSource {
  return readHeadFontDataSourceByPath(dataDir);
}

/**
 * 経路ごとに分けて返す版（検査用）。`rollCallGroups` は `groups[]` と `votes[].group` の 2 経路を別々に返す（#485）。
 * 合算の下限だけでは、片方が死んでももう片方で閾値を超えて素通りする（PR #520 の再レビューで実際に素通りした）。
 */
export function readHeadFontDataSourceByPath(dataDir: string): HeadFontDataSource & { rollCallGroupsFromGroups: string[]; rollCallGroupsFromVotes: string[] } {
  const at = (...segments: string[]) => path.join(dataDir, ...segments);
  const members = readJson<{ name?: string; group?: string; district?: string }[]>(at("members", "index.json")) ?? [];

  const rollCallGroupsFromGroups: string[] = [];
  const rollCallGroupsFromVotes: string[] = [];
  for (const session of listDir(at("rollcalls"))) {
    if (!session.isDirectory()) continue;
    for (const f of listDir(at("rollcalls", session.name))) {
      if (!f.isFile() || !f.name.endsWith(".json")) continue;
      const rc = readJson<{ groups?: { group?: string }[]; votes?: { group?: string }[] }>(at("rollcalls", session.name, f.name));
      for (const g of rc?.groups ?? []) if (g.group) rollCallGroupsFromGroups.push(g.group);
      for (const v of rc?.votes ?? []) if (v.group) rollCallGroupsFromVotes.push(v.group);
    }
  }

  const ballots = (readJson<{ tallies: { ballot: string }[] }[]>(at("nominations.json")) ?? []).flatMap((n) => n.tallies.map((t) => t.ballot));

  const speakerPositions: string[] = [];
  const localVoteMarks: string[] = [];
  for (const e of listDir(at("members"))) {
    if (e.isDirectory()) {
      for (const s of readJson<{ speeches?: { position?: string }[] }>(at("members", e.name, "speeches.json"))?.speeches ?? []) {
        if (s.position) speakerPositions.push(s.position);
      }
    } else if (e.name.endsWith(".json") && e.name !== "index.json" && e.name !== "by-assembly.json") {
      for (const t of readJson<{ timeline?: { kind?: string; vote?: { raw?: string } }[] }>(at("members", e.name))?.timeline ?? []) {
        if (t.kind === "localVote" && t.vote?.raw) localVoteMarks.push(t.vote.raw);
      }
    }
  }

  const assemblyNames = (readJson<{ name?: string }[]>(at("assemblies", "index.json")) ?? []).flatMap((a) => (a.name ? [a.name] : []));

  return { members, speakerPositions, rollCallGroups: [...rollCallGroupsFromGroups, ...rollCallGroupsFromVotes], localVoteMarks, ballots, assemblyNames, rollCallGroupsFromGroups, rollCallGroupsFromVotes };
}
