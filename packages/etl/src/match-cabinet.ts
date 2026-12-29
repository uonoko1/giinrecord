import type { House, Member, MemberDetail, MemberId, PastCabinetRole } from "@seiji-kiroku/shared";
import { indexByName, normalizeName, resolveMember, tenureVerified, type NameIndex, type RecordAt } from "./match-votes.ts";
import type { CabinetPost, CabinetPostKind } from "./sources/kantei-cabinet.ts";

/**
 * 首相官邸の閣僚等名簿を衆参の名簿に名寄せする（#1140。調査は #1135）。
 *
 * 決め方は 2 段で、どちらでも 1 人に決まらなければ紐づけない。名簿はその院のものだけを使う。
 * 1. 氏名 + 所属院。`resolveMember` をそのまま使う（正規化・在職確認・同姓同名を 2 か所に書かない）。
 *    実測 2026-09-30: 76 件中 71 件。
 * 2. ふりがな + 所属院。氏名の候補が 0 件のときだけ。在職を確認できた候補がちょうど 1 人なら採る。実測 5 件。
 *
 * 2 が要るのは、氏名が名簿に存在しない行があるため。
 * - 外字 4 件（葉梨 康弘 / 尾崎 正直 / 高木 啓 / 高橋 祐介）: 官邸は氏名を画像にしており、
 *   `<img … alt="はなし やすひろ" class="externalCharacter gaiji …">` の alt にはかなしか無い。漢字は取れない。
 * - 異体字 1 件: 官邸の `𠮷井 章`（U+20BB7）と参院名簿の `吉`（U+5409）は NFKC で吸収されない。
 *   `match-votes.ts` の `VARIANTS` に足す形は採らない。あの表は採決ページと参院名簿で実際にぶれる字だけで、
 *   足すと採決 38,096 件の名寄せまで動く。救済はここに閉じる。
 *
 * 2 は衝突しうる。`かな + 所属院` は 771 人中 1 組、伊藤 孝江 と 伊藤 孝恵（ともに参院・いとうたかえ）で衝突する。
 * 今回の 5 件は当たらないが、どちらかが入閣すればかなでは割れない。そのときは `unresolved` に置く。
 * 記録が出ないことより、別人の記録が出ることのほうが重い。後者は利用者から検出できない（#569）。
 *
 * 「0 件」と「数えていない」を区別するため（#757）、`tally` を返し、出力と突き合わせて検算する。
 */

/** 名寄せできた役職 1 行（1 人 × 1 役職。兼務があるので名簿の 1 行から複数出る）。役職名は原文のまま。 */
export interface MatchedCabinetRole {
  memberId: MemberId;
  /** 名簿の氏名の原文。外字の行は氏名が画像なので、代わりにふりがなが入る。 */
  nameText: string;
  kana: string;
  house: House;
  /** ページの区分（閣僚等 / 副大臣 / 大臣政務官）。 */
  kind: CabinetPostKind;
  /** 役職名の原文（例「内閣府特命担当大臣（金融）」「兼内閣府副大臣」）。 */
  role: string;
  /** 内閣の代（例 105）。取得した値をそのまま運ぶ。URL から読み直さない（#1152）。 */
  cabinet: number;
  /** 内閣の発足日（ISO）。ページごとに違う（閣僚 09-17 / 副大臣・政務官 09-18）。 */
  effectiveDate: string;
  /** 日付表記の原文（例「令和８年９月１７日発足」）。 */
  effectiveDateText: string;
  /** どちらのキーで決まったか。`kana` は氏名が名簿に無かった行。 */
  resolvedBy: "name" | "kana";
  /** 名簿ページの URL（役職 1 件ごとの一次資料）。 */
  sourceUrl: string;
  /** 終わった内閣の役職（#1141）と、いまの内閣を退任した人の役職だけに在る。 */
  past?: PastCabinetRole;
}

/** 名寄せできなかった名簿の行。誰か分からないので役職ごとには分けず、1 人 1 行。 */
export interface UnresolvedCabinetPost {
  kind: "cabinet";
  /** 氏名の原文。外字の行は名簿に漢字が無いので空文字列。 */
  nameText: string;
  kana: string;
  house: House;
  roles: string[];
  reason: "no-candidate" | "kana-ambiguous";
  /** `kana-ambiguous` のとき、かなで当たった候補。運用者が見るための記録で、結びつけではない。 */
  candidates?: MemberId[];
  sourceUrl: string;
}

/** 母数の内訳（#757）。`byName + byKana + unresolved === total`。人数で数える。 */
export interface CabinetMatchTally {
  /** 名簿から取れた人数（所属院のある行）。 */
  total: number;
  byName: number;
  byKana: number;
  unresolved: number;
}

/** かなで引く索引（`indexByName` と同じ形。かなは 1 人 1 つなので legalName の分岐は無い）。 */
export type KanaIndex = Map<string, Member[]>;

/**
 * キーは `normalizeName`。官邸は半角空白、名簿は全角空白で書くことがあり、空白の扱いを 2 か所に書かないため。
 * かなの無い議員は載せない（推定しない）。
 */
export function indexByKana(members: readonly Member[]): KanaIndex {
  const map: KanaIndex = new Map();
  for (const m of members) {
    if (m.kana === "") continue;
    const key = normalizeName(m.kana);
    map.set(key, [...(map.get(key) ?? []), m]);
  }
  return map;
}

/**
 * 名簿（`fetchCabinetPosts` の出力）を衆参の名簿に名寄せする。
 * 在職確認の `date` は各行の内閣発足日（ページごとに違う）。`session` は ETL の最新回次。
 */
export function matchCabinetPosts(
  posts: readonly CabinetPost[],
  members: readonly Member[],
  at: { session: number; cabinet: number; previous?: readonly MemberDetail[] },
): { entries: MatchedCabinetRole[]; unresolved: UnresolvedCabinetPost[]; tally: CabinetMatchTally } {
  const linked = new Set((at.previous ?? []).flatMap((m) => m.timeline.flatMap((e) => (e.kind === "cabinetRole" ? [linkKey(m.id, e.sourceUrl, e.date, e.role)] : []))));
  const indexes = new Map<House, HouseIndexes>();
  const indexesFor = (house: House): HouseIndexes => {
    let idx = indexes.get(house);
    if (idx === undefined) {
      const pool = members.filter((m) => m.house === house);
      idx = { name: indexByName(pool), kana: indexByKana(pool) };
      indexes.set(house, idx);
    }
    return idx;
  };

  const entries: MatchedCabinetRole[] = [];
  const unresolved: UnresolvedCabinetPost[] = [];
  const tally: CabinetMatchTally = { total: 0, byName: 0, byKana: 0, unresolved: 0 };

  for (const post of posts) {
    tally.total++;
    const idx = indexesFor(post.house);
    const inOffice = resolvePost(post, idx, { session: at.session, date: post.effectiveDate });
    const resolution = "reason" in inOffice ? resolveFormer(post, idx, linked) ?? inOffice : inOffice;
    if ("reason" in resolution) {
      tally.unresolved++;
      unresolved.push({
        kind: "cabinet",
        nameText: post.name ?? "",
        kana: post.kana,
        house: post.house,
        roles: [...post.roles],
        ...resolution,
        sourceUrl: post.sourceUrl,
      });
      continue;
    }
    if (resolution.by === "name") tally.byName++;
    else tally.byKana++;
    for (const role of post.roles) {
      entries.push({
        memberId: resolution.member.id,
        nameText: post.name ?? post.kana,
        kana: post.kana,
        house: post.house,
        kind: post.kind,
        role,
        cabinet: at.cabinet,
        effectiveDate: post.effectiveDate,
        effectiveDateText: post.effectiveDateText,
        resolvedBy: resolution.by,
        sourceUrl: post.sourceUrl,
        ...(post.past ? { past: post.past } : {}),
      });
    }
  }

  assertTallyConsistent(tally, entries, unresolved, posts.length);

  // 取得順に依存させない。
  entries.sort((a, b) => cmp(a.memberId, b.memberId) || cmp(a.kind, b.kind) || cmp(a.role, b.role));
  return { entries, unresolved, tally };
}

/**
 * 母数の検算（#757）。合わないまま返すと、取り落としが「0 件」に化ける。
 *
 * 数え方は 1 行ごとに足す作りなので、足し算が合うだけでは「行を読み飛ばす」「同じ行を 2 回数える」が
 * すり抜ける。だから出力そのものと突き合わせる。最後の人数の検査は、同じ議員に 2 回紐づくと人数が減って落ちるので、
 * 「別人の記録が出る」に直接効く。
 *
 * export しているのは、この検査自身をテストするため（変異で `throw` を消しても、外から呼ぶテストが無いと 1 件も落ちなかった）。
 */
export function assertTallyConsistent(
  tally: CabinetMatchTally,
  entries: readonly MatchedCabinetRole[],
  unresolved: readonly UnresolvedCabinetPost[],
  inputRows: number,
): void {
  const sum = tally.byName + tally.byKana + tally.unresolved;
  if (sum !== tally.total) throw new Error(`cabinet tally mismatch: ${sum} !== total ${tally.total} (byName=${tally.byName} byKana=${tally.byKana} unresolved=${tally.unresolved})`);
  if (tally.total !== inputRows) throw new Error(`cabinet tally mismatch: total ${tally.total} !== input rows ${inputRows}（行を読み飛ばしている）`);
  if (unresolved.length !== tally.unresolved) throw new Error(`cabinet tally mismatch: unresolved rows ${unresolved.length} !== tally.unresolved ${tally.unresolved}`);
  // 退任した役職と、いまの役職の両方を持つ人は、名簿でも 2 行になる。
  const people = new Set(entries.map((e) => `${e.memberId} ${e.past?.periodText ?? ""}`)).size;
  if (people !== tally.byName + tally.byKana) throw new Error(`cabinet tally mismatch: resolved people ${people} !== byName+byKana ${tally.byName + tally.byKana}（同じ議員に 2 回紐づいた可能性）`);
}

interface HouseIndexes {
  name: NameIndex;
  kana: KanaIndex;
}

type Resolution =
  | { member: Member; by: MatchedCabinetRole["resolvedBy"] }
  | Pick<UnresolvedCabinetPost, "reason" | "candidates">;

/**
 * かなに落ちるのは氏名の候補が 0 件のときだけ。氏名が名簿に在るのに同姓同名で絞れなかった行は、
 * かなでも割れない。かなが 1 人に当たっても、氏名で当たった別の候補を消す根拠にはならない。
 */
function resolvePost(post: CabinetPost, idx: HouseIndexes, at: RecordAt): Resolution {
  if (post.name !== undefined) {
    const byName = resolveMember(idx.name, post.name, undefined, at);
    if (byName !== undefined) return { member: byName, by: "name" };
    if ((idx.name.get(normalizeName(post.name)) ?? []).length > 0) return { reason: "no-candidate" };
  }
  // `resolveMember` と同じく、在職を確認できた候補だけを数える（#230）。
  const kanaHits = (idx.kana.get(normalizeName(post.kana)) ?? []).filter((m) => tenureVerified(m, at));
  if (kanaHits.length === 1) return { member: kanaHits[0], by: "kana" };
  if (kanaHits.length > 1) return { reason: "kana-ambiguous", candidates: kanaHits.map((m) => m.id) };
  return { reason: "no-candidate" };
}

/**
 * 議員でなくなった人は最新の回次の在職を確かめられない。同じ名簿の同じ役職が前回出力でその人に付いていれば、
 * 在職中に確かめた結びつきなので残す（#1045）。1 行は 1 人なので、役職が増減しても 1 つ同じなら同じ人の行である。
 */
function resolveFormer(post: CabinetPost, idx: HouseIndexes, linked: ReadonlySet<string>): { member: Member; by: MatchedCabinetRole["resolvedBy"] } | undefined {
  const held = (hits: readonly Member[] = []): Member[] => hits.filter((m) =>
    m.current === false && post.roles.some((role) => linked.has(linkKey(m.id, post.sourceUrl, post.effectiveDate, role))));
  const byName = post.name === undefined ? [] : held(idx.name.get(normalizeName(post.name)));
  if (byName.length === 1) return { member: byName[0], by: "name" };
  const byKana = held(idx.kana.get(normalizeName(post.kana)));
  return byKana.length === 1 ? { member: byKana[0], by: "kana" } : undefined;
}

const linkKey = (id: MemberId, sourceUrl: string, date: string, role: string): string => JSON.stringify([id, sourceUrl, date, role]);

/** コードポイント順。`localeCompare` は実行環境のロケールで日本語の並びが変わるので使わない（`match-committee.ts` と同じ）。 */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
