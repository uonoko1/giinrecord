/**
 * /members の純粋ロジック（ブラウザで動く。Node API は使わない）。
 * 評価や並び替えの「重み」は一切持たない。
 */
import type { Assembly, AssemblyId } from "@seiji-kiroku/shared";
import { DIET_ASSEMBLY_IDS, type MemberSummary } from "./data-contract";
import { foldGlyphs } from "./glyph-fold";
import { romajiKey, romajiPattern } from "./romaji";

/** 議員の所属議会。assemblyId が無い（#156 より前の）データは国会の院から `diet-{house}` を補う。 */
export function memberAssemblyId(m: Pick<MemberSummary, "house" | "assemblyId">): AssemblyId {
  return m.assemblyId ?? DIET_ASSEMBLY_IDS[m.house];
}

/** 空文字はすべての議会。 */
function inAssembly(m: MemberSummary, assemblyId: AssemblyId | "" | undefined): boolean {
  return !assemblyId || memberAssemblyId(m) === assemblyId;
}

export const KANA_ROWS = ["あ", "か", "さ", "た", "な", "は", "ま", "や", "ら", "わ"] as const;
export const OTHER_ROW = "その他";
export type KanaRow = (typeof KANA_ROWS)[number] | typeof OTHER_ROW;

const ROW_ORDER: readonly KanaRow[] = [...KANA_ROWS, OTHER_ROW];

/** 行に属する清音。「や」「わ」行は飛び石。 */
const ROW_CHARS: Record<(typeof KANA_ROWS)[number], string> = {
  あ: "あいうえお",
  か: "かきくけこ",
  さ: "さしすせそ",
  た: "たちつてと",
  な: "なにぬねの",
  は: "はひふへほ",
  ま: "まみむめも",
  や: "やゆよ",
  ら: "らりるれろ",
  わ: "わゐゑをん",
};

const SMALL_KANA = "ぁぃぅぇぉっゃゅょゎ";
const LARGE_KANA = "あいうえおつやゆよわ";

function katakanaToHiragana(s: string): string {
  return s.replace(/[ァ-ヶ]/g, (ch) => String.fromCodePoint((ch.codePointAt(0) ?? 0) - 0x60));
}

/** 先頭1文字を「ひらがな・清音・大書き」にする。濁点・半濁点は NFD で結合文字に分けてから捨てる。 */
function normalizeHead(ch: string): string {
  const base = katakanaToHiragana(ch.normalize("NFD").replace(/[゙゚]/g, ""));
  const i = SMALL_KANA.indexOf(base);
  return i >= 0 ? LARGE_KANA[i] : base;
}

export function kanaRow(kana: string): KanaRow {
  const first = [...kana][0];
  if (!first) return OTHER_ROW;
  const head = normalizeHead(first);
  return KANA_ROWS.find((row) => ROW_CHARS[row].includes(head)) ?? OTHER_ROW;
}

export interface KanaGroup {
  row: KanaRow;
  members: MemberSummary[];
}

const collator = new Intl.Collator("ja");

/** 五十音の行順にグループ化。行内はかな順。かなで始まらない議員は末尾の「その他」。 */
export function groupByKanaRow(members: MemberSummary[]): KanaGroup[] {
  const byRow = new Map<KanaRow, MemberSummary[]>();
  for (const m of members) {
    const row = kanaRow(m.kana);
    const list = byRow.get(row);
    if (list) list.push(m);
    else byRow.set(row, [m]);
  }
  return ROW_ORDER.flatMap((row) => {
    const list = byRow.get(row);
    return list ? [{ row, members: list.sort((a, b) => collator.compare(a.kana, b.kana)) }] : [];
  });
}

export interface MemberFilter {
  /** 議会（`assemblies/index.json` の id。国会は diet-sangiin / diet-shugiin）。未指定・空文字はすべての議会 */
  assemblyId?: AssemblyId | "";
  query?: string;
  group?: string;
  district?: string;
}

/**
 * 照合用の正規化。NFKC（半角カナ→全角、全角英数→半角）→ カタカナ→ひらがな → 空白と異体字セレクタ（幅 0）の除去。
 * 入力側と氏名・かな側の両方に同じ関数をかける。
 */
export function normalizeForSearch(s: string): string {
  return katakanaToHiragana(s.normalize("NFKC")).replace(/[\s\p{Variation_Selector}]+/gu, "");
}

export const plainKey = (s: string): string => normalizeForSearch(s).toLowerCase();
const searchKey = (s: string): string => foldGlyphs(plainKey(s));

interface MemberText {
  /** 氏名とふりがな */
  names: string[];
  /** 姓と名の片方だけをかなにしたもの */
  mixed: string[];
  /** 名→姓の順。間に空白を入れる */
  reversed: string[];
  romaji: string;
}

const textCache = new WeakMap<MemberSummary, MemberText>();

/** 議員 1 人の照合する文字。打つたびに全員ぶんを作り直さない。 */
function foldedTexts(m: MemberSummary): MemberText {
  const cached = textCache.get(m);
  if (cached) return cached;
  const [name, kana] = [m.name, m.kana].map((s) => s.split(/\s+/));
  const mixed = name.length === 2 && kana.length === 2 ? [name[0] + kana[1], kana[0] + name[1]] : [];
  const reversed = [name, kana].filter((words) => words.length === 2).map(([family, given]) => `${searchKey(given)} ${searchKey(family)}`);
  const text = { names: [m.name, m.kana].map(searchKey), mixed: mixed.map(searchKey), reversed, romaji: romajiKey(katakanaToHiragana(m.kana.normalize("NFKC"))) };
  textCache.set(m, text);
  return text;
}

const HONORIFIC = /^(.+?)(?:さん|様|氏|先生|(?:衆議院|参議院|衆院|参院|国会|県議会|県会)?議員|県議|総理|首相|(?:総理|副)?大臣|政務官)$/u;
/** 日本語入力の途中で、かなになる前のローマ字（「ふじk」の k）。後読みは iOS 16.3 以前に無く、書くとページ全体が動かない。 */
const UNCONVERTED = /([ぁ-んー\p{Script=Han}])[a-z]{1,3}$/u;

/** 敬称を外した語。付いていなければ undefined。 */
export const withoutHonorific = (query: string): string | undefined => HONORIFIC.exec(normalizeForSearch(query))?.[1];

const hasTerm = (m: MemberSummary, term: string): boolean => foldedTexts(m).names.some((name) => name.includes(term));

/** 入力そのままでは 1 人も一致しないときの読み方: ローマ字、変換の途中、敬称付き、姓と名の片方だけがかな、名→姓の順。 */
function widerMatcher(query: string): (m: MemberSummary) => boolean {
  const romaji = romajiPattern(query.normalize("NFKC"));
  if (romaji) return (m) => romaji.test(foldedTexts(m).romaji);
  const term = searchKey(withoutHonorific(query) ?? query).replace(UNCONVERTED, "$1");
  // 空白の無い「あきし」を「あき し（らさか）」と読まないよう、途中まででよいのは、名と姓を空白で分けた語だけ。
  const spaced = query.trim().split(/\s+/).map(searchKey).join(" ");
  const isReversed = (name: string) => name.replace(" ", "") === term || name.startsWith(spaced);
  return (m) => hasTerm(m, term) || foldedTexts(m).mixed.some((name) => name.startsWith(term)) || foldedTexts(m).reversed.some(isReversed);
}

/**
 * 入力どおりに一致する人が `roster` にいれば、その一致だけを返す。いなければ読み方を広げる。
 * 現職と元職を分けて数える画面では、両方を含む名簿を渡す（別々に決めると、元職を足したときに現職が消える）。
 */
export function filterMembers(members: readonly MemberSummary[], filter: MemberFilter, roster = members): MemberSummary[] {
  const scoped = members.filter(
    (m) => inAssembly(m, filter.assemblyId) && (!filter.group || m.group === filter.group) && (!filter.district || m.district === filter.district),
  );
  const query = filter.query ?? "";
  const asTyped = (m: MemberSummary) => hasTerm(m, searchKey(query));
  return scoped.filter(roster.some(asTyped) ? asTyped : widerMatcher(query));
}

/** 氏名で見つかった人のうち、入力どおりの字では一致せず、字体を寄せて初めて一致した人数。 */
export function countGlyphVariants(hits: readonly MemberSummary[], query: string): number {
  const typed = plainKey(withoutHonorific(query) ?? query);
  return hits.filter((m) => hasTerm(m, foldGlyphs(typed)) && ![m.name, m.kana].some((s) => plainKey(s).includes(typed))).length;
}

/** 1 字の打ち間違い（別の字・抜け・余分）までなら true。 */
function withinOneEdit(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(long.length === short.length ? i + 1 : i) === long.slice(i + 1);
}

/**
 * 氏名かふりがなの全体が、入力と 1 字だけちがう人。本人とは限らないので、一致が 1 人も無いときに限り、一致とは分けて出す。
 * 短い語は、ちがう姓まで並ぶので出さない（漢字まじりで 3 字、かなだけで 4 字から）。
 */
export function nearMembers(members: readonly MemberSummary[], query: string): MemberSummary[] {
  const q = searchKey(withoutHonorific(query) ?? query);
  return q.length < (/\p{Script=Han}/u.test(q) ? 3 : 4) ? [] : members.filter((m) => [...foldedTexts(m).names, ...foldedTexts(m).mixed].some((name) => withinOneEdit(name, q)));
}

/** 氏名の欄に入れた語を、氏名でない欄で照合したもの。`term` は実際に照合した語（入力そのものとは限らない）。 */
export interface FieldMatch {
  field: "assembly" | "district" | "group";
  term: string;
  /** 含む、ではなく、その名前の選挙区だけ（「東京1」に「東京10」を入れない） */
  exact?: boolean;
}

export const fieldMatchLabel = ({ field, term, exact }: FieldMatch): string =>
  exact ? `選挙区「${term}」` : `${{ assembly: "議会名", district: "選挙区名", group: "会派名" }[field]}に「${term}」を含む`;

/** 名簿の会派名には使われない党の略称・正式名 → 会派名に使われる語。 */
const GROUP_TERMS: Readonly<Record<string, string>> = {
  自民: "自由民主",
  自民党: "自由民主党",
  立民: "立憲民主",
  立憲民主党: "立憲民主",
  中道改革連合: "中道",
  社民: "社会民主",
  社民党: "社会民主党",
};

/** 選挙区名・会派名・議会名は種類が少ないので、1 度だけ揃える。 */
const fieldKeys = new Map<string, string>();
function fieldKey(s: string): string {
  const known = fieldKeys.get(s) ?? searchKey(s);
  fieldKeys.set(s, known);
  return known;
}

/** 鹿嶋市（茨城県）と鹿島市（佐賀県）は別の市なので、選挙区をさがすときは「鹿嶋」の字体を寄せない。 */
const placeKey = (term: string): string => (term.includes("鹿嶋") ? plainKey(term) : searchKey(term));

/** 「郡山市」で「大和郡山市」を出さない。市区町村の名前は、選挙区名の区切りから始まるものだけを一致とする。 */
function includesPlace(district: string, place: string): boolean {
  const at = district.indexOf(place);
  return at === 0 || (at > 0 && (!/[市町村郡]$/.test(place) || "・市町村郡".includes(district[at - 1])));
}

export function filterByField(members: readonly MemberSummary[], { field, term, exact }: FieldMatch, assemblyNames: ReadonlyMap<string, string>): MemberSummary[] {
  const q = searchKey(term);
  const matches: Record<FieldMatch["field"], (m: MemberSummary) => boolean> = {
    assembly: (m) => fieldKey(assemblyNames.get(memberAssemblyId(m)) ?? "").includes(q),
    district: (m) => (exact ? fieldKey(m.district) === q : includesPlace(fieldKey(m.district), placeKey(term))),
    group: (m) => fieldKey(m.group).includes(q),
  };
  return members.filter(matches[field]);
}

const KANJI_DIGITS = "〇一二三四五六七八九";

/** 一〜九十九。算用数字はそのまま。 */
function districtNumber(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  const [ones, tens = "〇"] = s.split("十").reverse();
  return KANJI_DIGITS.indexOf(tens || "一") * 10 + KANJI_DIGITS.indexOf(ones || "〇");
}

/** 衆議院の選挙区の言い方（東京都第5区、東京五区、比例東京ブロック）を、名簿の書き方（東京5、（比）東京）にする。 */
function shugiinDistrict(query: string): string | undefined {
  const q = query.replace(/^(?:衆議院|衆院)/, "");
  const single = /^(北海道|.{2,3}?)[都府県]?第?(\d{1,2}|[一二三四五六七八九十]{1,3}(?=区))区?$/.exec(q);
  if (single) return `${single[1]}${districtNumber(single[2])}`;
  const block = /^比例(?:代表|区)?(.+?)都?(?:ぶろっく)?$/.exec(q) ?? /^(.+?)都?(?:比例(?:代表|区)?|ぶろっく)$/.exec(q);
  return block ? `（比）${block[1]}` : undefined;
}

/**
 * 入力が議会名・選挙区名・会派名に含まれる人数。氏名の結果とは混ぜず、欄ごとに分けて返す
 * （「山口」は氏名が 4 名、選挙区が 5 名で、別の人たち）。
 */
export function otherFieldMatches(
  members: readonly MemberSummary[],
  query: string,
  assemblyNames: ReadonlyMap<string, string>,
): (FieldMatch & { count: number })[] {
  const q = normalizeForSearch(query);
  if ([...q].length < 2) return [];
  const district = shugiinDistrict(q);
  // 名簿の選挙区名は「東京」「比例」で、「東京都」「東京選挙区」「比例代表」とは書かない。
  const candidates: FieldMatch[] = [
    { field: "assembly", term: q },
    { field: "district", term: q },
    ...(district ? [{ field: "district", term: district, exact: true } as const] : []),
    { field: "district", term: q.replace(/^(.{2,}?)[都府県]?(?:選挙区)?$/, "$1") },
    ...(/^比例(?:代表|区)?$/.test(q) ? (["比例", "（比）"] as const).map((term) => ({ field: "district", term }) as const) : []),
    { field: "group", term: q },
    { field: "group", term: GROUP_TERMS[q] ?? q },
  ];
  const found = candidates.map((c) => ({ ...c, count: filterByField(members, c, assemblyNames).length })).filter((c) => c.count > 0);
  // 末尾を外した語は元の語の人を全員含むので、人数が同じなら同じ一覧になる。
  return found.filter((c, i) => !found.slice(0, i).some((d) => d.field === c.field && d.count === c.count && d.term.includes(c.term)));
}

/** 2028-07-25 → 〜2028.07 */
export function formatTermEnd(iso: string | undefined): string | undefined {
  const m = iso && /^(\d{4})-(\d{2})/.exec(iso);
  return m ? `〜${m[1]}.${m[2]}` : undefined;
}

/**
 * #239: /members の絞り込みは URL のクエリ（?assembly=&group=&district=&former=1）に持つ。
 * 見出し・説明・title・OGP はこの値から作るので、ページの文言と表示内容が必ず一致する。
 * 識別子（pref-32 / diet-sangiin など）は現行のまま使う（#240 で別途調査）。
 */
export interface MembersScope {
  /** 空文字はすべての議会 */
  assemblyId: AssemblyId | "";
  /** assemblies/index.json の原文。未選択・未知の id は undefined */
  assemblyName: string | undefined;
  group: string;
  district: string;
  /** 元職（最新回次の名簿に載っていない人）も一覧に出すか。既定は現職のみ */
  includeFormer: boolean;
}

type ScopeWording = Pick<MembersScope, "assemblyName" | "group" | "district" | "includeFormer">;

/**
 * <h1>・<title> の文言。いま表示している一覧そのものを指す。条件は選ばれたものだけを名簿の表記のまま並べる。
 *
 * 「国会議員」とは書かない（地方議会の議員も含む）。「すべての議会」「全国」とも書かない: 収録しているのは
 * 一部の議会で、全国の都道府県・市区町村を網羅してはいない。/coverage（「収録範囲」）と同じ語彙に揃える。
 *
 * 既定は現職のみを出すので「現職議員」と言い切り、元職を含めるときは（元職を含む）を添える。
 * どちらの軸も見出しに出るので、見出しといま並んでいる議員の集合は常に一致する。
 */
export function membersHeading(scope: ScopeWording): string {
  const labels = [scope.assemblyName, scope.group, scope.district].filter((v): v is string => Boolean(v));
  const where = labels.length === 0 ? "収録している議会" : labels.join("・");
  return scope.includeFormer ? `${where}の議員（元職を含む）` : `${where}の現職議員`;
}

/** リード文・<meta name="description">・OGP の説明。見出しと同じ条件を並べる。評価語は入れない。 */
export function membersDescription(scope: ScopeWording): string {
  return `${membersHeading(scope)}を五十音順に。氏名・ふりがな・議会・会派・選挙区でさがせます。`;
}

/**
 * URL のクエリ → 絞り込み。**実データに存在する値だけを受け付け、知らない値は無視する**（＝「すべて」）。
 *
 * 照合しないと `?group=存在しない会派` が h1・<title>・og:title にそのまま載り、「存在しない会派の議員」という
 * 見出しの下に「該当する議員はいません」が出る。会派・選挙区を照合する名簿は、議会と元職で絞ったあとの集合
 * （＝ select に実際に並ぶ選択肢）。
 */
export function membersScopeFromQuery(params: URLSearchParams, assemblies: readonly Assembly[], roster: readonly MemberSummary[] = []): MembersScope {
  const assembly = assemblies.find((a) => a.id === params.get("assembly"));
  const assemblyId = assembly?.id ?? "";
  const includeFormer = params.get("former") === "1";
  const candidates = roster.filter((m) => inAssembly(m, assemblyId) && (includeFormer || m.current !== false));
  const existing = (value: string | null, pick: (m: MemberSummary) => string): string => (value && candidates.some((m) => pick(m) === value) ? value : "");
  return {
    assemblyId,
    assemblyName: assembly?.name,
    group: existing(params.get("group"), (m) => m.group),
    district: existing(params.get("district"), (m) => m.district),
    includeFormer,
  };
}

/** 絞り込み → URL のクエリ文字列（"?" は付けない）。選ばれていないものは書かないので、初期状態は `/members` のまま。 */
export function membersQueryString(scope: Pick<MembersScope, "assemblyId" | "group" | "district" | "includeFormer">): string {
  const params = new URLSearchParams();
  if (scope.assemblyId) params.set("assembly", scope.assemblyId);
  if (scope.group) params.set("group", scope.group);
  if (scope.district) params.set("district", scope.district);
  if (scope.includeFormer) params.set("former", "1");
  return params.toString();
}

/**
 * 一覧の初期表示は先頭 N 名まで（#340）。現職 997 名を一度に描くと DOM 5,619・高さ 71,410px（スマホで 85 画面）。
 * 読み込みも検索も速く壊れてはいないが、ページの説明どおり五十音順に眺めて探すと延々とスクロールすることになる。
 *
 * 行の途中で切ると見出しだけの空グループが出るので、行の区切りは保つ。N を超えた行はまるごと落とす。
 * ただし先頭の行は N より大きくても出す（何も出ないのを避ける）。
 */
export const MEMBERS_FOLD = 200;

export function foldKanaGroups(groups: KanaGroup[], limit: number): { groups: KanaGroup[]; hidden: number } {
  const total = groups.reduce((n, g) => n + g.members.length, 0);
  if (total <= limit) return { groups, hidden: 0 };

  const kept: KanaGroup[] = [];
  let shown = 0;
  for (const g of groups) {
    if (shown > 0 && shown + g.members.length > limit) break;
    kept.push(g);
    shown += g.members.length;
    if (shown >= limit) break;
  }
  return { groups: kept, hidden: total - shown };
}
