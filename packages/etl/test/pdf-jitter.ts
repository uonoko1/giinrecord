import { readFileSync } from "node:fs";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * pdfjs が返す文字の座標に、丸め誤差ほどのずれを足す（#1024）。
 *
 * パーサの内側ではなく pdfjs のページに掛けるので、`getTextContent` を読む 9 県も、
 * オペレータ列から文字を起こす高知・三重も、本番と同じ道を通る。
 */
export type Nudge = (value: number) => number;

/** 同じ種なら同じ列になる擬似乱数（0 以上 1 未満） */
function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

const view = new DataView(new ArrayBuffer(8));
/** 隣の倍精度の値。`up` が偽なら小さい側 */
function adjacentDouble(v: number, up: boolean): number {
  if (v === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
  view.setFloat64(0, v);
  view.setBigInt64(0, view.getBigInt64(0) + (up === v > 0 ? 1n : -1n));
  return view.getFloat64(0);
}

/** 1 ulp だけ、上・下・そのままのどれかにずらす */
export function byUlp(seed: number): Nudge {
  const next = random(seed);
  return (v) => {
    const r = next();
    return r < 1 / 3 ? v : adjacentDouble(v, r < 2 / 3);
  };
}

/** ±`size` pt の範囲でずらす */
export function byPoints(size: number, seed: number): Nudge {
  const next = random(seed);
  return (v) => v + (next() * 2 - 1) * size;
}

type Matrix = number[];
interface PageProto {
  getTextContent(...args: unknown[]): Promise<{ items: { transform?: Matrix }[] }>;
  getOperatorList(...args: unknown[]): Promise<{ fnArray: number[]; argsArray: unknown[] }>;
}

let nudge: Nudge | undefined;
let patched = false;

async function patchPages(anyPdf: Buffer): Promise<void> {
  if (patched) return;
  const task = getDocument({ data: new Uint8Array(anyPdf), verbosity: 0 });
  const proto = Object.getPrototypeOf(await (await task.promise).getPage(1)) as PageProto;
  await task.destroy();
  const { getTextContent, getOperatorList } = proto;
  proto.getTextContent = async function (...args) {
    const content = await getTextContent.apply(this, args);
    const n = nudge;
    if (!n) return content;
    const items = content.items.map((it) => (it.transform ? { ...it, transform: moved(it.transform, n) } : it));
    return { ...content, items };
  };
  proto.getOperatorList = async function (...args) {
    const ops = await getOperatorList.apply(this, args);
    const n = nudge;
    if (!n) return ops;
    const argsArray = ops.argsArray.map((a, k) => nudgedArgs(ops.fnArray[k], a, n));
    return { fnArray: ops.fnArray, argsArray };
  };
  patched = true;
}

const moved = (m: ArrayLike<number>, n: Nudge): Matrix => [m[0], m[1], m[2], m[3], n(m[4]), n(m[5])];

/** 文字の位置を決める命令だけをずらす。罫線（`cm` と path）は動かさない */
function nudgedArgs(fn: number, args: unknown, n: Nudge): unknown {
  if (fn === OPS.setTextMatrix) return (args as unknown[]).length === 1 ? [moved((args as [Matrix])[0], n)] : moved(args as Matrix, n);
  const a = args as Matrix;
  if (fn === OPS.moveText || fn === OPS.setLeadingMoveText) return [n(a[0]), n(a[1])];
  return args;
}

/** `file` を読む間だけ座標をずらす。`by` が無ければ元の座標のまま */
export async function withJitter<T>(file: URL, by: Nudge | undefined, parse: (bytes: Buffer) => Promise<T>): Promise<T> {
  const bytes = readFileSync(file);
  await patchPages(bytes);
  nudge = by;
  try {
    return await parse(bytes);
  } finally {
    nudge = undefined;
  }
}
