import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stableJson } from "./json.ts";
import type { Unmatched } from "./match-votes.ts";
import type { UnmatchedSpeech } from "./match-speeches.ts";
import type { UnmatchedBillProposer } from "./match-bills.ts";
import type { UnmatchedShugiinBillName } from "./match-shugiin-bills.ts";
import type { UnmatchedQuestionSubmitter } from "./match-questions.ts";
import type { UnmatchedAttendee } from "./match-attendance.ts";
import type { UnmatchedCommitteeMember } from "./match-committee.ts";

/** `unmatched.json` / `unmatched/{session}.json` の1行（名寄せできなかった氏名表記）。 */
export type UnmatchedRow =
  | Unmatched | UnmatchedSpeech | UnmatchedBillProposer | UnmatchedShugiinBillName | UnmatchedQuestionSubmitter | UnmatchedAttendee | UnmatchedCommitteeMember;

export const UNMATCHED_DIR = "unmatched";

/**
 * 回次は id の先頭（Issue #219）: `rollCallId` = `{回次}-MMDD-vNNN`、`billId` = `{提出回次}-{種別}-{番号}`、
 * `questionId` = `{回次}-{house}-{番号}`。発言（`speechId`）と委員会（`meetingId`）は NDL の会議録 id で回次を含まないので引けない。
 * 発言は Issue 370 で行に `session` を持ったが、それでも分けない: `unmatched.json` は Web のビルドがコピーして /coverage が読む
 * 唯一のファイルで、回次別ファイルへ移すと /coverage から見えなくなる。件数も小さい（301 行）ので回次を推定して分けない。
 */
export function sessionOfUnmatched(row: UnmatchedRow): number | undefined {
  const id = "rollCallId" in row ? row.rollCallId : "billId" in row ? row.billId : "questionId" in row ? row.questionId : undefined;
  if (id === undefined) return undefined;
  const head = id.split("-")[0];
  return /^\d+$/.test(head) ? Number(head) : undefined;
}

/** 回次で引けない行は rest に残す（1行も落とさない。docs/ops/guards.md がこの逐語を守りの在処として引く）。 */
export function shardUnmatched(rows: readonly UnmatchedRow[]): { bySession: Map<number, UnmatchedRow[]>; rest: UnmatchedRow[] } {
  const bySession = new Map<number, UnmatchedRow[]>();
  const rest: UnmatchedRow[] = [];
  for (const row of rows) {
    const session = sessionOfUnmatched(row);
    if (session === undefined) { rest.push(row); continue; }
    const list = bySession.get(session);
    if (list) list.push(row);
    else bySession.set(session, [row]);
  }
  return { bySession, rest };
}

/**
 * 第142〜199回は全票が未突合なので、単一ファイルでは百万行規模になる（spike #217 の 5 節）。回次で分ければ
 * バックフィルの差分もその回次のファイルだけになる。前回の回次別ファイルは先に消す（未突合が無くなった回次を残さない）。
 * `unmatched.json` は 0 件でも書く（`OPS_DATA_FILES` として Web のビルドがコピーし、運用者と監視が読む）。
 */
export async function writeUnmatched(dir: string, rows: readonly UnmatchedRow[]): Promise<void> {
  const { bySession, rest } = shardUnmatched(rows);
  await rm(join(dir, UNMATCHED_DIR), { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "unmatched.json"), stableJson(rest));
  if (bySession.size === 0) return;
  await mkdir(join(dir, UNMATCHED_DIR), { recursive: true });
  for (const [session, list] of [...bySession].sort((a, b) => a[0] - b[0])) {
    await writeFile(join(dir, UNMATCHED_DIR, `${session}.json`), stableJson(list));
  }
}

/**
 * `validateDataset` が空 `memberId` の票を照合するので、#219 より前の出力（回次別ファイルが無く票が `unmatched.json` に在る）
 * も読めなければならない。置き場所は信用せず、行の中身（`rollCallId` など）だけで突き合わせる。
 */
export async function readUnmatched(dir: string): Promise<UnmatchedRow[]> {
  const out = await readRows(join(dir, "unmatched.json"));
  const names = await readdir(join(dir, UNMATCHED_DIR)).catch((): string[] => []);
  for (const name of names.filter((f) => f.endsWith(".json")).sort()) out.push(...(await readRows(join(dir, UNMATCHED_DIR, name))));
  return out;
}

async function readRows(file: string): Promise<UnmatchedRow[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf-8"));
    return Array.isArray(parsed) ? (parsed as UnmatchedRow[]) : [];
  } catch { return []; }
}
