import { getDocument } from "../pdfjs.ts";
import { CMAP_OPTIONS } from "../local/pdf-cmap.ts";

/**
 * Unicode 対応の無い外字（釜石市の「釜」、葛城市の「葛」、薩摩川内市の「薩」）は、pdfjs も pypdf も
 * 私用領域（U+E000–U+F8FF）のコードで出す。抽出器ごとの揺れを避けるため 〓 に置き換える。
 * resolve.ts は 〓 を任意の 1 文字として照合し、候補が 1 つに絞れなければ失敗する（推定しない）。
 */
export const GAIJI = "〓";

/** 総務省の区域 PDF は本文がテキストなので、OCR せず文字層を読む。行は hasEOL、ページは空行で区切る。 */
export async function extractPdfText(bytes: Buffer): Promise<string> {
  // CMAP_OPTIONS を渡さないと、predefined CMap を使うフォントの文字が例外なしで消える（#922）。
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    ...CMAP_OPTIONS,
  });
  const doc = await loadingTask.promise;
  let out = "";
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!("str" in item)) continue;
        out += item.str.replace(/[-]/g, GAIJI);
        if (item.hasEOL) out += "\n";
      }
      out += "\n";
    }
  } finally {
    // pdfjs 6.x では PDFDocumentProxy.destroy() が廃止され、後始末は loadingTask.destroy() で行う。
    await loadingTask.destroy();
  }
  return out;
}
