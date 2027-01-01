/**
 * 書体は、画面の準備（ハイドレーション）が終わってから読み、そろってから 1 度で替える。
 * ファイルは一覧のページで 60〜70 個あり、届くたびに替えると、そのつど画面全体を計算し直して準備と操作を待たせる（docs/ops/fonts.md）。
 */
export const FONTS_CSS_HREF = "/fonts/fonts.css";

/** 準備が終わらないときは、そろうのを待たずに使う。link の直後に置く。 */
export const fontsFallbackInit = `(function(l){addEventListener("load",function(){setTimeout(function(){var m=l.sheet&&l.sheet.media;if(m&&m.mediaText==="print")m.mediaText="all"},5000)})})(document.currentScript.previousElementSibling);`;

/** 行の高さは、空白の字を持つ latin のファイルで決まる。U+0020 は別のファイルにも在って余計に読むので、latin だけに在る空白を使う。 */
const THIN_SPACE = "\u2009";

/** 画面に出ている文字を、書体の指定ごとに集める。隠れている文字の書体は、ブラウザも読まない。 */
function shownTextByFont(): Map<string, string> {
  const fonts = new Map<string, string>();
  const collect = (el: Element | null, text: string) => {
    if (!el || el.checkVisibility?.() === false) return;
    const { fontWeight, fontFamily } = getComputedStyle(el);
    const font = `${fontWeight} 16px ${fontFamily}`;
    fonts.set(font, (fonts.get(font) ?? THIN_SPACE) + text);
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  // 閉じた select も、幅を決めるために選択肢の書体を全部使う。
  for (let node = walker.nextNode(); node; node = walker.nextNode()) collect(node.parentElement?.closest("select") ?? node.parentElement, node.nodeValue ?? "");
  for (const input of document.querySelectorAll("input")) collect(input, input.placeholder);
  return fonts;
}

/** link は media="print" で届く。そのあいだ、ブラウザは書体のファイルを読まない。属性を書き換えると一覧を読み直すので、sheet のほうを替える。 */
export async function applyWebFonts(link: HTMLLinkElement): Promise<void> {
  if (!link.sheet) await new Promise((resolve) => link.addEventListener("load", resolve, { once: true }));
  const media = link.sheet?.media;
  if (media?.mediaText !== "print") return;
  const fonts = shownTextByFont();
  const { dataset } = document.documentElement;
  dataset.fonts = "loading";
  media.mediaText = "all";
  await Promise.allSettled([...fonts].map(([font, text]) => document.fonts.load(font, text)));
  delete dataset.fonts;
}
