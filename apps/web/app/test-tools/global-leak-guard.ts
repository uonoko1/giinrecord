/**
 * テストファイル間の状態漏れを、漏らしたテストの afterEach で名指しして落とす（Issue #512）。
 *
 * 漏れると落ちるのは後ろに並んだ無関係なファイルで、失敗メッセージから原因に辿り着けない。
 * 実測（#512）: `PoliciesSection.test.tsx` / `SiteFooter.test.tsx` が本物の `beforeinstallprompt` を
 * dispatch し、`useInstallPrompt` のリスナが保存した `window.__giinrecordInstallPrompt` を消さずに
 * 終わっていた（後始末は `vi.unstubAllGlobals()` だけだった）。
 *
 *     seed=3（PoliciesSection が先） → InstallLink.test.tsx が 1 failed
 *     seed=1,2,4,5,6（InstallLink が先） → 8 passed
 *
 * 「特定のキーが無いこと」ではなく「基準と同じであること」を見る。禁止リストは次に増える
 * 別のキーを取り逃がす（#333 の denylist の教訓）。差分はすべて挙げるので、知らない名前でも落ちる。
 */
import { afterEach, beforeAll, expect } from "vitest";

/** `// @vitest-environment node` のファイルでは何も見ない */
const HAS_DOM = typeof window !== "undefined" && typeof document !== "undefined";

/**
 * 見張りから外す `window` のキー。テストが置いたものは 1 つも入れない。
 *
 * `IS_REACT_ACT_ENVIRONMENT` は @testing-library/react の `act` 互換層が `render` のたびに
 * `globalThis` へ書くライブラリ自身のフラグで、後始末する API が無い（`asyncWrapper` が付け外しする）。
 * 漏れとして数えると、描画するテストが全部落ちる。
 *
 * この集合は `global-leak-guard.test.ts` が固定している（#484。通してよいものを広げたら落ちる）。
 */
export const IGNORED_WINDOW_KEYS: readonly string[] = ["IS_REACT_ACT_ENVIRONMENT"];

/**
 * 見張りから外す `navigator` のキー。テストが置いたものは 1 つも入れない。
 *
 * `clipboard` は @testing-library/user-event が `userEvent.setup()` で差し込むスタブ。
 * ライブラリの後始末は `globalThis.afterEach` / `afterAll` が在るときだけ登録される
 * （`dist/esm/utils/dataTransfer/Clipboard.js` 末尾）。このリポジトリは `globals: true` を使わないので
 * どちらも undefined で、一度も登録されない（実測）。外す関数はパッケージの入口から export されて
 * いない（実測: `dist/esm/index.js` に名前が無い）ので、呼びに行かない。
 *
 * スタブは中身ごと残る（`attachClipboardStubToView` は付いていれば早期 return する）。それでも
 * 害が無いのは、`app/` にクリップボードを読み書きするコードが 0 件だから（実測:
 * `navigator.clipboard` / `writeText` / `userEvent.copy`）。書くコードが入ったら、この allowlist を
 * 外して外し方を決め直すこと。
 *
 * この集合は `global-leak-guard.test.ts` が固定している（#484）。
 */
export const IGNORED_NAVIGATOR_KEYS: readonly string[] = ["clipboard"];

function ownKeys(o: object, ignored: readonly string[]): string[] {
  return [...Object.getOwnPropertyNames(o), ...Object.getOwnPropertySymbols(o).map(String)]
    .filter((k) => !ignored.includes(k))
    .sort();
}

/**
 * 要素の直下の子の数と、それぞれのタグ・id・class。`innerHTML` の全文は撮らない。
 *
 * 全文だと大きい一覧を描くテストで実費が跳ねる。実測（96KB の DOM、load 95.46）:
 *
 *     snapshot+diff  = 121.4 ms / テスト
 *       うち body.innerHTML の文字列化だけで 57.6 ms
 *       window/navigator の own キー列挙は合わせて 0.4 ms 未満
 *
 * `members.test.tsx` は 59 テストあり、もともと `testTimeout` 20000ms の近くで走っている（#538）。
 *
 * 見逃すのは構造を変えずにテキストだけ書き換えて残す形。後続のファイルは自分で描き直すので
 * 残ったテキストを読まず、順序依存を作らない。構造が残る形（`contrast.test.ts` がタブの DOM を
 * 敷いたまま終わる形）は必ず数に出る。落ちたときにどれが残ったか言えるよう、先頭 8 個は名前も出す。
 */
function shapeOf(el: HTMLElement): string {
  const kids = Array.from(el.children).map((c) => {
    const cls = String(c.getAttribute("class") ?? "").trim();
    return `${c.tagName.toLowerCase()}${c.id ? `#${c.id}` : ""}${cls ? `.${cls.split(/\s+/).join(".")}` : ""}`;
  });
  return kids.length === 0 ? "" : `${kids.length} 要素: ${kids.slice(0, 8).join(", ")}${kids.length > 8 ? " …" : ""}`;
}

function storageDump(s: Storage): string {
  const keys = Array.from({ length: s.length }, (_, i) => s.key(i)).filter((k) => k !== null);
  return JSON.stringify(Object.fromEntries(keys.sort().map((k) => [k, s.getItem(k) ?? ""])));
}

export function snapshotGlobals() {
  return {
    windowKeys: ownKeys(window, IGNORED_WINDOW_KEYS),
    // `Object.defineProperty(navigator, …)` は navigator 自身に own プロパティを生やし、
    // `vi.unstubAllGlobals()` では戻らない（`standalone` など）。
    navigatorKeys: ownKeys(navigator, IGNORED_NAVIGATOR_KEYS),
    documentElementAttrs: Array.from(document.documentElement.attributes, (a) => `${a.name}=${a.value}`).sort(),
    bodyShape: shapeOf(document.body),
    headShape: shapeOf(document.head),
    localStorage: storageDump(localStorage),
    sessionStorage: storageDump(sessionStorage),
    userAgent: navigator.userAgent,
  };
}

type Snapshot = ReturnType<typeof snapshotGlobals>;

const LIST_FIELDS = [
  ["windowKeys", "window に増えた", "window から消えた"],
  ["navigatorKeys", "navigator に増えた", "navigator から消えた"],
  ["documentElementAttrs", "<html> に増えた属性", "<html> から消えた属性"],
] as const satisfies readonly (readonly [keyof Snapshot, string, string])[];

const SHAPE_FIELDS = [
  ["bodyShape", "document.body"],
  ["headShape", "document.head"],
] as const satisfies readonly (readonly [keyof Snapshot, string])[];

const VALUE_FIELDS = [
  ["localStorage", "localStorage"],
  ["sessionStorage", "sessionStorage"],
  ["userAgent", "navigator.userAgent"],
] as const satisfies readonly (readonly [keyof Snapshot, string])[];

/**
 * 差を人が読める行にして返す。差が無ければ空配列。
 * 「何件違う」ではなく「どれが違う」を出す（#485）。
 */
export function describeDrift(before: Snapshot, after: Snapshot): string[] {
  const out: string[] = [];
  for (const [field, addedLabel, removedLabel] of LIST_FIELDS) {
    for (const k of after[field].filter((k) => !before[field].includes(k))) out.push(`${addedLabel}: ${k}`);
    for (const k of before[field].filter((k) => !after[field].includes(k))) out.push(`${removedLabel}: ${k}`);
  }
  for (const [field, label] of SHAPE_FIELDS) {
    if (before[field] !== after[field]) out.push(`${label} が残っている（${before[field] || "空"} → ${after[field] || "空"}）`);
  }
  for (const [field, label] of VALUE_FIELDS) {
    if (before[field] !== after[field]) out.push(`${label}: ${before[field]} → ${after[field]}`);
  }
  return out;
}

const HINT =
  "テストが後始末していないグローバル状態があります。" +
  "そのテスト（または describe）の afterEach で元に戻してください。" +
  "残すと、実行順が変わったときに**別のファイル**が落ちます（#512）。";

/**
 * `setupFiles` から呼ぶ。
 *
 * 基準は beforeAll で採る。トップレベルで採ると、テストファイルの import 副作用
 * （import は beforeAll より先に走る）と前後してしまう。jsdom の環境はファイルごとに作り直されない
 * ことがある（`singleFork` など）ので、前のファイルの残骸が基準に混ざりうる。混ざったらそれは
 * 前のファイルの後始末漏れである。
 *
 * @param cleanup 各テストの後に呼ぶ後始末（RTL の `cleanup`）。基準を採る前には呼ばない
 *   （描画物は基準に入れない）。
 */
export function installGlobalLeakGuard(cleanup: () => void): void {
  if (!HAS_DOM) {
    afterEach(() => cleanup());
    return;
  }
  let pristine: Snapshot | null = null;
  beforeAll(() => {
    pristine = snapshotGlobals();
  });
  afterEach(() => {
    cleanup();
    if (pristine === null) return;
    expect(describeDrift(pristine, snapshotGlobals()), HINT).toEqual([]);
  });
}
