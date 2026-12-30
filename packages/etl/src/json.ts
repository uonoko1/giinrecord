/**
 * `data/` の JSON 書式（docs/DATA_CONTRACT.md）: キーは再帰的に辞書順、インデント 1、末尾改行。
 *
 * `JSON.stringify` の replacer で `Object.fromEntries(sorted)` を返す形は使えない。
 * `Object.fromEntries`（と `JSON.parse`）は整数様キー（`"1000000"`）を数値昇順に並べ直すので、
 * 並べた結果が捨てられる。だから object だけ自前で直列化する。
 * 同じ理由で `text === stableJson(JSON.parse(text))` は両辺が同じ壊れ方をして恒真になり、検査にならない。
 */
export function stableJson(value: unknown): string {
  const text = keysInOrder(value) ? JSON.stringify(value, null, 1) : undefined;
  return (text ?? write(value, "")) + "\n";
}

/** もう辞書順に並んでいるか。並んでいれば `JSON.stringify` の出力がそのまま正しい（公開済みの `data/` はほぼ全部これ）。 */
function keysInOrder(v: unknown): boolean {
  if (v === null || typeof v !== "object") return true;
  if (Array.isArray(v)) return v.every(keysInOrder);
  if (typeof (v as { toJSON?: unknown }).toJSON === "function") return false;
  let last: string | undefined;
  for (const [k, e] of Object.entries(v)) {
    if ((last !== undefined && !(last < k)) || !keysInOrder(e)) return false;
    last = k;
  }
  return true;
}

const byKey = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

/** スカラ・エスケープは `JSON.stringify` に任せる（自前で書くとエスケープを取りこぼす）。 */
function write(value: unknown, indent: string): string {
  const v = toJson(value);
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  const inner = indent + " ";
  if (Array.isArray(v)) {
    if (v.length === 0) return "[]";
    return `[\n${v.map((e) => inner + writeElement(e, inner)).join(",\n")}\n${indent}]`;
  }
  const entries = Object.entries(v as Record<string, unknown>)
    .map(([k, e]) => [k, toJson(e)] as const)
    .filter(([, e]) => serializable(e))
    .sort(byKey);
  if (entries.length === 0) return "{}";
  return `{\n${entries.map(([k, e]) => `${inner}${JSON.stringify(k)}: ${write(e, inner)}`).join(",\n")}\n${indent}}`;
}

/** 配列の中では、直列化できない値は落とさず `null` にする（`JSON.stringify` と同じ）。 */
const writeElement = (e: unknown, indent: string) => (serializable(toJson(e)) ? write(e, indent) : "null");

const serializable = (v: unknown) => v !== undefined && typeof v !== "function" && typeof v !== "symbol";

function toJson(value: unknown): unknown {
  if (value !== null && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return (value as { toJSON: () => unknown }).toJSON();
  }
  return value;
}

/**
 * JSON のテキストで、object のキーが辞書順の厳密増加になっていない箇所を列挙する。空なら合格。
 *
 * `JSON.parse` を通さない: パースした時点で整数様キーが数値昇順に化け、並びを観測できなくなる。
 * `stableJson` も呼ばないので、`stableJson` の出力をこれで照合しても恒真にならない。
 */
export function jsonKeyOrderViolations(text: string): string[] {
  const violations: string[] = [];
  /** 入れ子ごとの直前のキー。配列の枠と、まだキーを読んでいない object では undefined。 */
  const prev: (string | undefined)[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "{" || c === "[") {
      prev.push(undefined);
      i++;
    } else if (c === "}" || c === "]") {
      prev.pop();
      i++;
    } else if (c === '"') {
      const end = stringEnd(text, i);
      let k = end;
      while (k < text.length && /\s/.test(text[k])) k++;
      if (text[k] !== ":") {
        i = end;
        continue;
      }
      const value = unescaped(text, i, end);
      const last = prev[prev.length - 1];
      if (last !== undefined && !(last < value)) violations.push(`keys out of order: "${last}" before "${value}"`);
      prev[prev.length - 1] = value;
      i = k + 1;
    } else {
      i++;
    }
  }
  return violations;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };

/** `at` の `"` から始まる文字列リテラルの、閉じ引用符の次の位置。 */
function stringEnd(text: string, at: number): number {
  let quote = text.indexOf('"', at + 1);
  while (quote !== -1) {
    let slashes = 0;
    while (text[quote - 1 - slashes] === "\\") slashes++;
    if (slashes % 2 === 0) return quote + 1;
    quote = text.indexOf('"', quote + 1);
  }
  return text.length;
}

/** `at` から `end` までの文字列リテラルの中身（エスケープを解いたもの）。 */
function unescaped(text: string, at: number, end: number): string {
  const raw = text.slice(at + 1, end - 1);
  if (!raw.includes("\\")) return raw;
  return raw.replace(/\\(?:u([0-9a-fA-F]{4})|(.))/gs, (_, hex: string | undefined, c: string) => (hex ? String.fromCharCode(parseInt(hex, 16)) : ESCAPES[c] ?? c));
}
