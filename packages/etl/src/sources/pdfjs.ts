import { getDocument as open } from "pdfjs-dist/legacy/build/pdf.mjs";

export { OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

export type GetDocument = typeof open;

let current: GetDocument = open;

export const getDocument: GetDocument = (src) => current(src);

/** 同じ PDF を何度も読むテストが、読んだ結果を使い回すための差し替え口（`test/pdf-once.ts`）。 */
export function setGetDocumentForTest(replace: (open: GetDocument) => GetDocument): void {
  current = replace(open);
}
