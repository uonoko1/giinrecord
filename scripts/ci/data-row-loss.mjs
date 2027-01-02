// 公開済みのファイルの中で減った記録を数える（etl-auto-merge-gate.sh が呼ぶ。ファイルごと消えた分は門が数える）。
//   node scripts/ci/data-row-loss.mjs <base> <head> [data/]
//     exit 0 … 減っていない / exit 10 … 減っている（stdout に「減った: 種類 回次 …」） / ほか … 数えられなかった
import { execFileSync } from "node:child_process";

const [base, head, prefix = "data/"] = process.argv.slice(2);
if (!base || !head) {
  console.error("usage: data-row-loss.mjs <base> <head> [data/]");
  process.exit(2);
}
const NAMES_SHOWN = 20;
const LABELS = {
  vote: "採決", bill: "議案", stance: "会派の態度（推定）", question: "質問主意書", answer: "質問主意書の答弁", attendance: "委員会の出席",
  committeeRole: "委員会の役職", cabinetRole: "内閣の役職", speech: "発言", localVote: "地方議会の採決",
};

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 2 ** 30 });
const read = (ref, path) => JSON.parse(git("show", `${ref}:${path}`));

/** 議案の個票。無ければ undefined。 */
function readBill(ref, billId) {
  const path = `${prefix}bills/${billId.split("-")[0]}/${billId}.json`;
  return git("ls-tree", "--name-only", ref, "--", path) === "" ? undefined : read(ref, path);
}

const plain = (name) => name.replace(/\s/g, "");
const namesIn = (bill) => new Set([...(bill?.submitterNames ?? []), ...(bill?.supporterNames ?? [])].map(plain));

/** 衆議院の議案のページから、提出者・賛成者の氏名そのものが消えたか（入閣した人の名は消える）。 */
function isNameWithdrawn(row, member) {
  const now = readBill(head, row.billId);
  return now !== undefined && namesIn(readBill(base, row.billId)).has(plain(member.name)) && !namesIn(now).has(plain(member.name));
}

/**
 * 会派を移ったと今回分かった議員の、移ったあとかもしれない日の「会派の態度」か。
 * 対応表に無い会派へは、移籍か改称か分からないので当てない。
 */
function isAfterMove(row, before, after) {
  if (unknownGroup.has(after.id)) return false;
  const known = new Set((before.groupChanges ?? []).map((c) => JSON.stringify(c)));
  const found = (after.groupChanges ?? []).filter((c) => !known.has(JSON.stringify(c)));
  const stance = found.length === 0 ? undefined : readBill(head, row.billId)?.shugiinGroupStance;
  return stance !== undefined && found.some((c) => (stance.date ?? "9999") > (c.lastSeen ?? ""));
}

/** 消えるのが正しいと、公開データの中で確かめられる行の理由。 */
function whyGone(row, before, after) {
  if (row.kind === "bill" && isNameWithdrawn(row, before)) return "一次資料の提出者・賛成者から氏名が消えた";
  if (row.kind === "stance" && isAfterMove(row, before, after)) return "会派を移ったと分かった";
  return undefined;
}

/**
 * 行が属する期間。分けないと、新しい会期や次の内閣で増えた行が、前の期間の減りを隠す。
 * 県議会の会期は id（`pref-39-2026-12`）で見る。会期の名前は、県が書き方を変えると変わる。
 */
function periodOf(e) {
  if (e.session !== undefined) return ` 第${e.session}回`;
  if (e.cabinet !== undefined) return ` 第${e.cabinet}代内閣`;
  return e.kind === "localVote" ? ` ${/^(.*?)-\d{8}-/.exec(e.rollCallId)?.[1] ?? e.sessionLabel}` : "";
}

/** 「種類 期間」ごとの行の数。 */
function tally(rows) {
  const out = new Map();
  for (const e of rows) {
    const key = `${LABELS[e.kind] ?? e.kind}${periodOf(e)}`;
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return out;
}

/** 答弁は質問の行の中に在るので、行が残ったまま答弁だけ消えても分かるように、別の 1 行として数える。 */
const rowsOf = (file) => (file.timeline ?? file.speeches ?? []).flatMap((e) => (e.answerDate ? [e, { kind: "answer", session: e.session }] : [e]));
/** 発言のファイルには氏名が無い。 */
const nameOf = (file) => file.name ?? read(head, `${prefix}members/${file.id}.json`).name;

function memberLosses(path) {
  const [before, after] = [read(base, path), read(head, path)];
  const kept = new Set(rowsOf(after).map((e) => `${e.kind} ${e.billId}`));
  const guarded = [];
  const gone = [];
  for (const row of rowsOf(before)) {
    const why = kept.has(`${row.kind} ${row.billId}`) ? undefined : whyGone(row, before, after);
    if (why === undefined) guarded.push(row);
    else gone.push([row, why]);
  }
  for (const why of new Set(gone.map(([, w]) => w))) {
    for (const [key, n] of tally(gone.filter(([, w]) => w === why).map(([row]) => row))) console.log(`止めない: ${before.name} の${key} ${n} 件（${why}）`);
  }
  const now = tally(rowsOf(after));
  return [...tally(guarded)].map(([key, n]) => ({ key, n, left: now.get(key) ?? 0 })).filter(({ n, left }) => left < n)
    .map(({ key, n, left }) => ({ key, who: `${nameOf(before)} ${n} → ${left}`, lost: n - left }));
}

/**
 * 採決と議案の個票で数えない欄。提出者・賛成者の氏名と会派は一次資料の側で減る（入閣した人の名は消える）。
 * `memberId` は議員の行で数える。`resultRaw` と `resultAbsent` は `result` の注記。
 */
const NOT_COUNTED = new Set([
  "submitterNames", "supporterNames", "submitters", "supporters", "submitterGroups", "memberId", "resultRaw", "resultAbsent",
]);
/** 読めなかった欄の原文が、読めた値に替わったか。替わらずに消えたら減り。 */
const isReadNow = (field, after) => {
  const readAs = field === "countsRaw" ? "counts.yes" : field.replace(/\.(noteText|unknownText)$/, ".committee");
  return readAs !== field && after.has(readAs);
};
/** 「閉会中審査」は、次の国会で審議が始まると消える（packages/etl/src/sessions.ts の pendingEnded と同じ）。 */
const NOT_A_VALUE = new Set([null, "", "不明", "閉会中審査"]);

/** 値の在る欄の数を、欄ごとに `out` へ足す。配列の中は 1 つの欄（`votes[].value`）にまとめる。 */
function countValues(value, field, out) {
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (Array.isArray(value)) countValues(child, `${field}[]`, out);
      else if (!NOT_COUNTED.has(key)) countValues(child, field === "" ? key : `${field}.${key}`, out);
    }
  } else if (!NOT_A_VALUE.has(value)) {
    out.set(field, (out.get(field) ?? 0) + 1);
  }
  return out;
}

/** 採決・議案の個票 1 つの中で、値の在る欄が減ったか（賛否が「不明」に変わった、公表の人数が消えた、など）。 */
function valueLosses(path) {
  const [before, after] = [base, head].map((ref) => countValues(read(ref, path), "", new Map()));
  const [, folder, id] = /^(.*)\/([^/]*)\.json$/.exec(path.slice(prefix.length));
  return [...before].map(([field, n]) => ({ field, n, left: after.get(field) ?? 0 }))
    .filter(({ field, n, left }) => left < n && !isReadNow(field, after))
    .map(({ field, n, left }) => ({ key: `${folder} の ${field}`, who: `${id} ${n} → ${left}`, lost: n - left }));
}

function districtLosses(path) {
  const size = (ref) => Object.keys(read(ref, path)).length;
  const [before, after] = [size(base), size(head)];
  return after < before ? [{ key: `選挙区の表 ${path}`, who: `${before} → ${after}`, lost: before - after }] : [];
}

const changed = git("diff", "-z", "--name-only", "--no-renames", "--diff-filter=M", base, head, "--", prefix).split("\0").filter(Boolean)
  .map((path) => [path, path.slice(prefix.length)]);
const memberFiles = changed.filter(([, rel]) => /^members\/(?!index\.json$|by-assembly\.json$)/.test(rel)).map(([path]) => path);
const districtFiles = changed.filter(([, rel]) => /^districts\/(by-zip|municipalities)\.json$/.test(rel)).map(([path]) => path);
const recordFiles = changed.filter(([, rel]) => /^(rollcalls|bills|assemblies\/[^/]+\/rollcalls)\/[^/]+\/[^/]+\.json$/.test(rel)).map(([path]) => path);
const unknownGroup = memberFiles.length === 0 ? new Set()
  : new Set(read(head, `${prefix}unmatched-groups.json`).flatMap((g) => g.memberIds));

const losses = new Map();
for (const loss of [...memberFiles.flatMap(memberLosses), ...recordFiles.flatMap(valueLosses), ...districtFiles.flatMap(districtLosses)]) {
  losses.set(loss.key, [...(losses.get(loss.key) ?? []), loss]);
}
for (const [key, rows] of losses) {
  const more = rows.length > NAMES_SHOWN ? `、ほか ${rows.length - NAMES_SHOWN} 件` : "";
  console.log(`減った: ${key} ${rows.reduce((n, r) => n + r.lost, 0)} 件（${rows.slice(0, NAMES_SHOWN).map((r) => r.who).join("、")}${more}）`);
}
if (losses.size) process.exitCode = 10;
