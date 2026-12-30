import { createHash } from "node:crypto";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { setGetDocumentForTest } from "../src/sources/pdfjs.ts";

/**
 * import すると、そのテストのプロセスの中では、中身と読み方が同じ PDF を pdfjs に 1 度しか読ませない。
 *
 * 使い回すのは pdfjs の出力だけで、行・列・票を組み立てる側は毎回動く。
 * 出力は凍らせて渡すので、読む側が書き換えると例外になる。
 */
const opened = new Map<string, Promise<PDFDocumentProxy>>();

setGetDocumentForTest((open) => (src) => {
  const { data, ...how } = src as { data: Uint8Array };
  const key = `${createHash("sha1").update(data).digest("hex")} ${JSON.stringify(how)}`;
  let promise = opened.get(key);
  if (!promise) {
    promise = open(src).promise.then(readEachPageOnce);
    opened.set(key, promise);
  }
  // 閉じると次の読み手が使えない。プロセスが終わるまで開いておく
  return { promise, destroy: async () => {} } as PDFDocumentLoadingTask;
});

type Read = (this: object, ...args: unknown[]) => Promise<unknown>;
type PageProto = Record<"getTextContent" | "getOperatorList", Read>;
const patched = new WeakSet<PageProto>();

async function readEachPageOnce(doc: PDFDocumentProxy): Promise<PDFDocumentProxy> {
  const proto = Object.getPrototypeOf(await doc.getPage(1)) as PageProto;
  if (patched.has(proto)) return doc;
  patched.add(proto);
  for (const name of ["getTextContent", "getOperatorList"] as const) {
    const read = proto[name];
    const seen = new WeakMap<object, Promise<unknown>>();
    proto[name] = function (...args) {
      if (args.length > 0) return read.apply(this, args);
      const result = seen.get(this) ?? read.call(this).then(frozen);
      seen.set(this, result);
      return result;
    };
  }
  return doc;
}

function frozen<T>(value: T): T {
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value) || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const inner of Object.values(value)) frozen(inner);
  return value;
}
