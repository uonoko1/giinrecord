/**
 * `data/` のうち明朝 700 で描く欄の字を集める（#477）。
 * ビルド済み HTML だけでは足りない。折りたたみとタブの向こう側は HTML に入らない
 * （詳しい表は `head-font-data-chars.test.ts` の冒頭）。
 */

/** 明朝 700 で描く欄だけを取り出した `data/` の要約。欄が無い（ETL 前・古いデータ）ときは読まない。 */
export interface HeadFontDataSource {
  /** 氏名と、`/members` の絞り込みが見出しにする会派・選挙区 */
  members?: { name?: string; group?: string; district?: string }[];
  /** `.member-position`：会議録の `speakerPosition` の原文 */
  speakerPositions?: string[];
  /**
   * `.rollcall-group-name`：`groups[]` に加えて `votes[].group` も入れる（#520）。
   * `unlistedGroups()` が票にしか無い会派名を同じクラスで描くので、`groups[]` だけでは
   * その会派名が黙ってシステム書体になる。
   */
  rollCallGroups?: string[];
  /** `.rollcall-group-name`：内閣総理大臣の指名のページは、投票先の氏名を見出しにする（議員とは限らない） */
  ballots?: string[];
  /** `.coverage-assembly__name`：ETL が県議会を足すたびに増える議会名 */
  assemblyNames?: string[];
  /** `.member-stamp`：地方議会の表決の原文 */
  localVoteMarks?: string[];
}

/**
 * 異体字セレクタ（SVS / IVS）は幅 0 で直前の字の字形を選ぶだけで、フォントにグリフが無い。
 * 集めると「`.txt` の字が woff2 に無い」検査が偽陽性で落ちる。青森（#750）の `櫛󠄁`
 * （U+6ADB U+E0101）で実際に落ちた。`櫛` 本体は入るので氏名は明朝で描ける。
 */
const VARIATION_SELECTOR = /[︀-️\u{E0100}-\u{E01EF}]/u;

export function dataHeadChars(source: HeadFontDataSource): Set<string> {
  const texts = [
    ...(source.members ?? []).flatMap((m) => [m.name, m.group, m.district]),
    ...(source.speakerPositions ?? []),
    ...(source.rollCallGroups ?? []),
    ...(source.ballots ?? []),
    ...(source.assemblyNames ?? []),
    ...(source.localVoteMarks ?? []),
  ];
  const out = new Set<string>();
  for (const text of texts) {
    if (typeof text !== "string") continue;
    for (const ch of text) if (!VARIATION_SELECTOR.test(ch)) out.add(ch);
  }
  return out;
}
