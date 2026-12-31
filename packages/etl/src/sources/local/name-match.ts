/**
 * 地方議会の表決 PDF の氏名 → 名簿の突き合わせ（#636）。7 県が別々に書いていた規則を 1 か所にまとめた。
 *
 * 突合キー（localNameKey）は全県共通。畳む対象を増やす変更なので実データで安全を測った:
 *   - 本番 rollcalls の (nameText → memberId) 290 件を、統一前の県別規則で再現できること（対照: 差分 0 件）を確かめた上で、
 *     統一鍵で引き直して差分 0 件。
 *   - 名簿 285 名に新しい衝突は 0 件。キーが変わるのは宮城「髙橋 伸二」だけで、
 *     同じ議会の 高橋啓／高橋克也／高橋宗也 とは名で区別が付く。
 *
 * 国会（match-votes.ts の normalizeName）とは統一しない。寄せるとどちらかが壊れる:
 *   - 国会の表（髙﨑德濵邊邉）は地方に無い 濵邊邉 を含む。地方に入れると「渡邊」と「渡辺」が別人でも同じキーになる。
 *   - 地方の表の 𠮷（BMP 外）と ⾧（康熙部首 U+2FA7）は PDF の文字層由来。国会（HTML）にはぶれた記録が無い。
 *   - 国会は NFKC を掛けるが、地方の 290 件・285 名は NFKC で 1 文字も変わらない（実測）。効かない正規化は足さない。
 *   #569「迷ったら出さない側に倒す」に従い、国会は国会の実測で育てる。
 *
 * 完全一致が無いときの扱いは鳥取だけ分ける:
 *   - 鳥取以外: PDF の氏名はフルネーム。文字層から字が落ちる列があるので（奈良の外字「芦」・「均」、高知も）部分列一致に落とす。
 *   - 鳥取: PDF は「○○議員」＝姓だけ。部分列にすると「議員」の 2 字まで突き合わせ、前方一致で決まっていた 35 人全員が
 *     決まらなくなる（実測）。だから前方一致。
 *
 * 部分列一致が #569 を緩めていないこと: 鳥取以外 6 県 250 名の氏名から 1 文字落とした全 988 通りを引き直し、
 * 本人 975／決められない 13（宮城の高橋 3 名など、候補を並べて memberId は ""）／別人 0。
 */

/**
 * 字形違い（異体字）を寄せる表。人名用の別字（澤/沢・寛/寬・邊/辺 など）は寄せない——別人の記録を作る（#569）。
 * 足すときは、その字が実データでぶれた記録を根拠にする。
 *   髙 U+9AD9 / 﨑 U+FA11 / 𠮷 U+20BB7 / 德 U+5FB7 / ⾧ U+2FA7（NFKC でも 長 になる）
 *   隆 U+F9DC（熊本の PDF の「藤川隆夫」。名簿は U+9686 で書き、「正確には「隆」の「生」の上に「一」を加えたもの」と注記する。#781）
 */
const ITAIJI: Readonly<Record<string, string>> = { "髙": "高", "﨑": "崎", "𠮷": "吉", "德": "徳", "⾧": "長", "\u{F9DC}": "隆" };

/**
 * 氏名の突合キー。空白と異体字セレクタ（U+FE00–FE0F、U+E0100–E01EF）を除き、ITAIJI を寄せる。
 * 異体字セレクタは幅 0 で目に見えないのに文字列としては違う（#617）。
 * 符号位置ごとに畳むので、サロゲートペアの 𠮷 も 1 文字として寄る。
 */
export const localNameKey = (s: string): string =>
  [...s.replace(/[\s　]/g, "").replace(/[︀-️\u{E0100}-\u{E01EF}]/gu, "")].map((c) => ITAIJI[c] ?? c).join("");

/** 突き合わせに要る名簿の最小限（`LocalMember` はこれを満たす）。テストが本物の名簿を組み立てずに済む。 */
export interface RosterEntry {
  id: string;
  name: string;
}

/** `memberId` が "" なら ETL は選んでいない（候補は運用者が見る）。 */
export interface NameMatch {
  memberId: string;
  candidates: RosterEntry[];
}

const asCandidates = (ms: readonly RosterEntry[]): RosterEntry[] => ms.map((m) => ({ id: m.id, name: m.name }));
const decide = (hits: readonly RosterEntry[]): NameMatch => ({ memberId: hits.length === 1 ? hits[0].id : "", candidates: asCandidates(hits) });

/** a の文字が順序どおり b に現れるか。a は UTF-16 単位、b は符号位置で進む（このずれは false 側にしか働かない。isLossyName 参照）。 */
const isSubsequence = (a: string, b: string): boolean => {
  let i = 0;
  for (const c of b) if (i < a.length && c === a[i]) i++;
  return i === a.length;
};

/** 長さが同じで、ちょうど 1 文字だけ違うか。 */
const differsByOneChar = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.filter((c, i) => c !== b[i]).length === 1;

/** 完全一致が 1 人ならその人。0 人・2 人以上は選ばない。PDF がフルネームで字が落ちない議会向け（島根 #221）。 */
export function matchByExact(nameText: string, roster: readonly RosterEntry[]): NameMatch {
  const key = localNameKey(nameText);
  if (key === "") return { memberId: "", candidates: [] };
  return decide(roster.filter((m) => localNameKey(m.name) === key));
}

/**
 * 完全一致が 0 人のときだけ、名簿の氏名に PDF の氏名が部分列として含まれる議員で決める（高知 #220・奈良 #202）。
 * 完全一致が 2 人以上なら部分列に落とさない——割れているものを緩い規則で 1 人に絞ったように見せない。
 * 1 文字は部分列に落とさない——当たりすぎて別人に決まりうる。
 */
export function matchBySubsequence(nameText: string, roster: readonly RosterEntry[]): NameMatch {
  const exact = matchByExact(nameText, roster);
  const key = localNameKey(nameText);
  if (exact.candidates.length > 0 || [...key].length < 2) return exact;
  return decide(roster.filter((m) => isSubsequence(key, localNameKey(m.name))));
}

/** 「○○議員」が、この人の姓の途中までか（「森議員」と「森山 二郎」）。姓は途中で切って書かれないので、この人を指さない。 */
const cutsSurname = (nameText: string, name: string): boolean => {
  const text = localNameKey(nameText);
  const surname = localNameKey(name.trim().split(/[\s　]/)[0]);
  const written = text.replace(/議員$/, "");
  return written !== text && surname !== localNameKey(name) && written !== surname && surname.startsWith(written);
};

/** PDF の「○○議員」（同姓は「浜田一議員」のように名の 1 文字付き）を前方一致で引く（鳥取 #184。理由はファイル冒頭）。 */
export function matchBySurnamePrefix(nameText: string, roster: readonly RosterEntry[]): NameMatch {
  const key = localNameKey(nameText).replace(/議員$/, "");
  if (key === "") return { memberId: "", candidates: [] };
  const hits = roster.filter((m) => localNameKey(m.name).startsWith(key));
  const whole = hits.filter((m) => !cutsSurname(nameText, m.name));
  return decide(whole.length > 0 ? whole : hits);
}

/**
 * 氏名として現れうる文字（#680）。allowlist にするのは、化ける先を並べる denylist だと
 * `□` を名指ししても `◇` で化けた PDF を素通りするから。
 *
 * 範囲は本番の実測で決めた（2026-09-09）:
 *   - members/index.json の 1,057 名 → 異なり 672 文字。CJK 統合漢字 602／ひらがな 50／カタカナ 18／
 *     CJK 互換漢字 1（`隆` U+F9DC 系）／`々` 1。記号 0。
 *   - assemblies/{各県}/rollcalls/ の 45,054 票の nameText → 異なり 374 文字。漢字・かな以外は
 *     空白 25,662・`々` 777・異体字セレクタ U+E0100 453 の 3 種。記号 0。
 *   よって偽陽性 0 件。CJK 拡張 A・B（`𠮷`）と互換漢字は本番の氏名に実在するので含める。
 *
 * 康熙部首 `⾧` はここに書かない。localNameKey が ITAIJI で `長` に寄せた後に見るので、
 * 両方に書くと片方だけ増やしたときに食い違う。
 */
const NAME_CHAR = /[々぀-ゟ゠-ヿ㐀-䶿一-鿿豈-﫿\u{20000}-\u{2A6DF}ーー・\s　]/u;

/**
 * 氏名に混じった「名前になれない字」を出た順に、重複なしで返す。
 * 元の字は推定しない——`□` を `辻` と読むのは推定で、別人の記録を作る側（#569／#674）。
 * 異体字セレクタは localNameKey で先に落とす。目に見えない字を報告すると壊れていない氏名まで壊れて見える（#617）。
 */
export function nonNameCharacters(nameText: string): string[] {
  return [...new Set([...localNameKey(nameText)].filter((c) => !NAME_CHAR.test(c)))];
}

/**
 * PDF の氏名が、名簿の氏名から字が落ちた形か（#778）。localNameKey で畳んだ後で見るので、
 * true は「畳んでもなお名簿の字が PDF 側で足りない」という事実だけを言う。落ちた字は推定せず、票は本人に付けたまま。
 *
 * 「キーが違う」ではなく「部分列で、かつ短い」で判定する。部分列一致・完全一致の県では同じ結果だが、
 * 鳥取は PDF が姓だけで名簿と一致しないのが正常なので、「キーが違う」だと pref-31 の 35 人全員が鳴り、
 * 誰も見なくなる（2026-09-13 実測）。「議員」の 2 字は名簿に無いので部分列にならず鳴らない。
 * 鳥取の名の側の欠落は姓しか公表されていないので見えず、鳴らせない。
 *
 * 長さの検査は今のデータでは効いていない（等価変異。名簿 1,225 名の 1,499,386 組で外しても答えは変わらない）。
 * a !== b の後に残るのは長さの違う部分列だけで、isSubsequence の UTF-16／符号位置のずれは false 側にしか働かない。
 * しかも localNameKey 後に BMP 外の字が残る氏名は本番に 0 名（1,225 名で実測。唯一の `𠮷` は ITAIJI が `吉` に畳む）。
 * それでも残すのは、意味が「短くなった」だから。isSubsequence が符号位置で進むよう直っても、同じ長さで鳴らないように。
 */
export function isLossyName(nameText: string, rosterName: string): boolean {
  const a = localNameKey(nameText);
  const b = localNameKey(rosterName);
  if (a === "" || a === b) return false;
  return [...a].length < [...b].length && isSubsequence(a, b);
}

/** 票の氏名が、この人のものとも読めるか（姓だけの「○○議員」や、字の落ちた氏名を含む）。 */
export function mayMean(nameText: string, name: string): boolean {
  if (cutsSurname(nameText, name)) return false;
  const text = localNameKey(nameText).replace(/議員$/, "");
  return text === localNameKey(name) || isLossyName(text, name);
}

/**
 * 名簿の中で、この氏名とちょうど 1 文字だけ違う議員を出た順に返す（#711）。一次資料どうしの氏名の食い違いを名指しする。
 * 実例は佐賀の `猪村理恵子`（理 U+7406。令和8年6月版 PDF）と `猪村利恵子`（利 U+5229。令和6年2月版 PDF・議員一覧）。
 * 別の漢字なので localNameKey は畳まないし、畳んではいけない（#569）。
 *
 * 返り値を突き合わせに使ってはいけない。1 文字違いは同一人物の根拠にならない——本番の地方名簿 285 名に
 * 現職どうしの組が 3 組ある（宮城 `高橋 克也`/`高橋 宗也`、三重 `喜田 健児`/`津田 健児`、高知 `西森 美和`/`西森 雅和`。2026-09-09）。
 *
 * 2 文字以上の違いは別人でありうるので見ない。長さが違う場合は字が落ちた側の話で、matchBySubsequence が扱う。
 */
export function conflictingRosterNames(nameText: string, roster: readonly RosterEntry[]): RosterEntry[] {
  const key = [...localNameKey(nameText)];
  if (key.length === 0) return [];
  return asCandidates(roster.filter((m) => differsByOneChar(key, [...localNameKey(m.name)])));
}

/**
 * 名簿に寄せられなかった理由（`LocalUnmatchedName.reason`。#680／#711）。どれも unmatched.json に落ちるが、運用者の次の手が違う:
 *   - 名簿に無い議員 → `undefined`。名簿を直す
 *   - PDF の中で字が壊れている → `"brokenGlyph"`。文字層を疑う
 *   - 一次資料どうしが氏名で食い違う → `"sourceConflict"`。どちらが正しいかを議会に確かめる
 * brokenGlyph が先。壊れた氏名はたまたま名簿と 1 文字違いになりうる（`□村利恵子`）が、それは文字化けで問い合わせ先が違う。
 */
export function unmatchedReason(nameText: string, roster: readonly RosterEntry[] = []): "brokenGlyph" | "sourceConflict" | undefined {
  if (nonNameCharacters(nameText).length > 0) return "brokenGlyph";
  return conflictingRosterNames(nameText, roster).length > 0 ? "sourceConflict" : undefined;
}
