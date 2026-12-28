/**
 * tsx で直に走るビルドスクリプトが Vite 専用の `import.meta.glob` を引き込んでいないかを、
 * ソースの AST で見る道具。テストからだけ使う。
 *
 * `apps/web/package.json` の `build` は `react-router build` のあと tsx でスクリプトを直に走らせる。
 * tsx には `import.meta.glob` が無いので、辿れるモジュールが 1 本でも `assemblies.ts` /
 * `dataset.ts` のような glob 持ちに繋がると `import.meta.glob is not a function` でビルドが落ちる（#441、#451）。
 *
 * #490 まで検査は `linked-counts.ts` 1 ファイルにしか当たらず、`data-files.ts` に
 * `export { isDietAssemblyId } from "./assemblies";` を足すとテスト 0 件落ちでビルドだけ落ちた。
 * 対象を手で並べると増えたときに漏れるので、入口（`scripts/*.ts`）から辿って集める。
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

type ImportKind = "副作用 import" | "default import" | "namespace import" | "値 import" | "値 export ... from" | "export * from";

const readUtf8 = (f: string): string => readFileSync(f, "utf8");

/** `getText(sf)` を呼ぶ関数はこれで読む。`setParentNodes` が false だと `getText` は空文字を返して検査が静かに黙る */
const parseWithParents = (code: string, fileName: string): ts.SourceFile => ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);

const forEachNode = (node: ts.Node, visit: (node: ts.Node) => void): void => {
  visit(node);
  ts.forEachChild(node, (child) => forEachNode(child, visit));
};

const isDynamicImport = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;

const textsWhere = (code: string, fileName: string, match: (node: ts.Node) => boolean): string[] => {
  const sf = parseWithParents(code, fileName);
  const found: string[] = [];
  forEachNode(sf, (node) => {
    if (match(node)) found.push(node.getText(sf));
  });
  return found;
};

/**
 * 文が実行時に引き込む import / export なら、その種類と指定子。引き込まなければ undefined。
 *
 * TypeScript が出力から消す形は数えない: 型だけ（`import type` / `export type` / 全部 `type` の `{ }`）と、
 * 束縛が空の `import {} from` / `export {} from`。#490 で `ts.transpileModule` に吐かせて確かめた:
 *
 *     import {} from "./assemblies"; export const x = 1;  →  export const x = 1;   （消える）
 *     import "./assemblies";                              →  import "./assemblies";（残る）
 *     import { type A, b } from "./assemblies"; ... = b;  →  import { b } from "./assemblies";（残る）
 *
 * 実害の無いものを落とすと正しい書き方ができなくなる。
 */
function runtimeImport(st: ts.Statement): { kind: ImportKind; specifier: ts.Expression } | undefined {
  if (ts.isImportDeclaration(st)) {
    const clause = st.importClause;
    const kind = ((): ImportKind | undefined => {
      if (!clause) return "副作用 import";
      if (clause.isTypeOnly) return undefined;
      if (clause.name) return "default import";
      const nb = clause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) return "namespace import";
      return nb?.elements.some((e) => !e.isTypeOnly) ? "値 import" : undefined;
    })();
    return kind && { kind, specifier: st.moduleSpecifier };
  }
  if (ts.isExportDeclaration(st) && st.moduleSpecifier && !st.isTypeOnly) {
    const clause = st.exportClause;
    if (!clause || ts.isNamespaceExport(clause)) return { kind: "export * from", specifier: st.moduleSpecifier };
    return clause.elements.some((e) => !e.isTypeOnly) ? { kind: "値 export ... from", specifier: st.moduleSpecifier } : undefined;
  }
  return undefined;
}

/**
 * ソースが読み込んだ時点で実行時に引き込むもの。
 *
 * `require()` / `import a = require()` は見ない。実測で `ERR_AMBIGUOUS_MODULE_SYNTAX` になり、
 * その場で止まるので静かには壊れない。
 */
export function valueImports(code: string, fileName = "x.ts"): { label: string; specifier: string }[] {
  const sf = parseWithParents(code, fileName);
  return sf.statements.flatMap((st) => {
    const found = runtimeImport(st);
    if (!found) return [];
    const { kind, specifier } = found;
    return [{ label: `${kind} ${specifier.getText(sf)}`, specifier: ts.isStringLiteralLike(specifier) ? specifier.text : "" }];
  });
}

/** 動的 import（`import(...)`）。静的 import と違い、呼ばれたときだけ落ちる */
export function dynamicImports(code: string, fileName = "x.ts"): string[] {
  return textsWhere(code, fileName, isDynamicImport);
}

/** `import.meta.glob` が式として書かれている箇所。AST なので、glob に触るなと書いた doc コメント自身は拾わない */
export function metaGlobs(code: string, fileName = "x.ts"): string[] {
  return textsWhere(code, fileName, (node) => ts.isPropertyAccessExpression(node) && node.name.text === "glob" && ts.isMetaProperty(node.expression));
}

/**
 * ソースが書いているモジュール指定子を、型だけ・動的・副作用を問わず全部集める（#500）。
 * `~/` のようにどの実行環境でも解決できない指定子は、型だけの import でも `tsc` を通り、
 * vitest / Vite ビルド / tsx のどれかで読み込みに失敗する。
 */
export function moduleSpecifiers(code: string, fileName = "x.ts"): string[] {
  // setParentNodes は立てない（#1242）。指定子は `.text` から直に取るので親リンクは要らない。
  // 同一プロセスで true / false を交互に 8 回ずつ回した median で 637ms 対 505ms（195 ファイル、load 28）。
  // 別プロセスで測ると先に走ったほうが必ず遅く出る（JIT の暖機）ので、その比較は使えない。
  // 答えは 195 ファイルと fixture 20 形で差 0 件。
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, false);
  const found: string[] = [];
  forEachNode(sf, (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    }
    const arg = isDynamicImport(node) ? node.arguments[0] : undefined;
    if (arg && ts.isStringLiteralLike(arg)) found.push(arg.text);
  });
  return found;
}

/** 相対指定子をファイルに直す。パッケージ名などは辿らず null */
export function resolveRelative(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

/** 入口から値として辿り着いたモジュール */
export type Reached = {
  /** 絶対パス */
  file: string;
  /** 入口 → ... → このファイル。絶対パス */
  via: string[];
};

/**
 * 入口から値として引き込まれるものだけを幅優先で辿る。型だけの import は実行時に存在しないので辿らない。
 * 入口自身は結果に含めない。
 */
export function reachableFrom(entries: string[], readFile: (f: string) => string = readUtf8): Reached[] {
  const entrySet = new Set(entries);
  const seen = new Map<string, Reached>();
  const queue: Reached[] = entries.map((file) => ({ file, via: [file] }));
  for (const current of queue) {
    for (const { specifier } of valueImports(readFile(current.file), current.file)) {
      const resolved = resolveRelative(current.file, specifier);
      if (!resolved || entrySet.has(resolved) || seen.has(resolved)) continue;
      const next: Reached = { file: resolved, via: [...current.via, resolved] };
      seen.set(resolved, next);
      queue.push(next);
    }
  }
  // コードポイント順。`localeCompare` はロケールで並びが変わる（#244）
  return [...seen.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** 入口から深さ優先で辿り、`find` が当たる最初のモジュール。入口は tsx が直に走らせるので `find` に掛けない */
function firstReaching(entry: string, find: (source: string, file: string) => unknown[], readFile: (f: string) => string): Reached | undefined {
  const visited = new Set([entry]);
  const stack: Reached[] = [{ file: entry, via: [entry] }];
  for (let current = stack.pop(); current; current = stack.pop()) {
    if (current.file !== entry && find(readFile(current.file), current.file).length > 0) return current;
    for (const { specifier } of valueImports(readFile(current.file), current.file)) {
      const resolved = resolveRelative(current.file, specifier);
      if (!resolved || visited.has(resolved)) continue;
      visited.add(resolved);
      stack.push({ file: resolved, via: [...current.via, resolved] });
    }
  }
  return undefined;
}

/**
 * 入口ごとに、`find` が当たるソースに辿り着くかだけを答える（#514）。モジュールの一覧は作らない。
 *
 * 検査が `reachableFrom` の一覧を変数に受けて件数・顔ぶれ・無罪判決を突き合わせていると、その変数を
 * `.filter((r) => !r.file.includes("assemblies"))` で 1 行絞るだけで基準ごと痩せ、
 * 本物の違反を植えたまま 6/6 緑になった（実測）。返すのは入口の名前なので、
 * モジュールのパスに対する述語が引っ掛かる場所が無い。入口を絞れば `package.json` との突き合わせが捕まえる（#490）。
 *
 * 探索は `reachableFrom` と独立に書く。同じ実装を呼び直すと、1 箇所壊しただけで両方黙る。
 */
export function entriesReaching(
  entries: string[],
  find: (source: string, file: string) => unknown[],
  readFile: (f: string) => string = readUtf8,
): { entry: string; hit: string; via: string[] }[] {
  return entries.flatMap((entry) => {
    const found = firstReaching(entry, find, readFile);
    return found ? [{ entry, hit: found.file, via: found.via }] : [];
  });
}

/**
 * ファイル群の指定子を、同じ内容を 2 度パースせずに集める（#1242）。
 *
 * `no-path-alias.test.ts` の 2 つの `it` が同じ 195 ファイルをそれぞれ走査し、`apps/web` を触っていない枝で
 * 共有の `testTimeout: 20000` を超えて落ちた（2026-10-07、2 人が独立に）。vitest の worker 内、load 28〜43 での内訳:
 *
 *     tsconfig の解析と走査                      54ms
 *     readFileSync x195（1.25MB）                22ms
 *     ts.createSourceFile x195（1 回目）      1,754ms
 *     ts.createSourceFile x195（2 回目）      1,148ms   ← 同じものをもう一度
 *
 * I/O は 22ms しか無いので、#538 の `Promise.all` による並列化は効かない。
 *
 * `beforeAll` や module scope に上げないのは、`testTimeout` が `collect`（import 時）に効かず、
 * 誰も見ていない予算に荷重が移るだけだから（#520 / #556）。`no-path-alias.test.ts` は走査を `it` の中に置き、
 * 読んだ顔ぶれをその場で tsconfig と突き合わせてループ内の `continue` で絞る変異を捕まえている。
 * だから走査は各 `it` が自分でやり、パースだけを共有する。
 *
 * キーは内容そのもの。名前や mtime でキャッシュすると、`~/` を足したのに古い答えで緑になる。
 */
type ScanSources = {
  (files: string[], readFile?: (f: string) => string): Map<string, string[]>;
  /** 実際にパースした回数。時間は負荷で 3 倍以上ぶれるので回数で見る */
  parsed: number;
};

const specifierMemo = new Map<string, string[]>();

const memoizedSpecifiers = (code: string, file: string): string[] => {
  const cached = specifierMemo.get(code);
  if (cached) return cached;
  const specs = moduleSpecifiers(code, file);
  scanSources.parsed += 1;
  specifierMemo.set(code, specs);
  return specs;
};

export const scanSources: ScanSources = Object.assign(
  (files: string[], readFile: (f: string) => string = readUtf8): Map<string, string[]> =>
    new Map(files.map((file): [string, string[]] => [file, memoizedSpecifiers(readFile(file), file)])),
  { parsed: 0 },
);
