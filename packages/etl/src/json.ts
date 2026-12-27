/**
 * `data/` の JSON 書式（docs/DATA_CONTRACT.md）: キーは再帰的に辞書順、インデント 1、末尾改行。
 *
 * `JSON.stringify` の replacer で `Object.fromEntries(sorted)` を返す形は使えない。
 * `Object.fromEntries`（と `JSON.parse`）は整数様キー（`"1000000"`）を数値昇順に並べ直すので、
 * 並べた結果が捨てられる。だから object だけ自前で直列化する。
 * 同じ理由で `text === stableJson(JSON.parse(text))` は両辺が同じ壊れ方をして恒真になり、検査にならない。
 */
export function stableJson(value: unknown): string {
  return write(value, "") + "\n";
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
      const { value, end } = readString(text, i);
      let k = end;
      while (k < text.length && /\s/.test(text[k])) k++;
      if (text[k] !== ":") {
        i = end;
        continue;
      }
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

/** `at` の `"` から始まる文字列リテラルの中身（エスケープを解いたもの）と、閉じ引用符の次の位置。 */
function readString(text: string, at: number): { value: string; end: number } {
  let value = "";
  let j = at + 1;
  while (j < text.length) {
    const c = text[j];
    if (c === '"') return { value, end: j + 1 };
    if (c === "\\") {
      const e = text[j + 1];
      if (e === "u") {
        value += String.fromCharCode(parseInt(text.slice(j + 2, j + 6), 16));
        j += 6;
      } else {
        value += ESCAPES[e] ?? e;
        j += 2;
      }
      continue;
    }
    value += c;
    j++;
  }
  return { value, end: text.length };
}
