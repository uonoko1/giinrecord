/**
 * ハイドレーションが終わる前の操作を、終わったあとに React へ届ける。
 * React は終わった時点の DOM の値を「最初からの値」とみなすので、そのままでは onChange も onClick も呼ばれない。
 */
const KEY = "__giinrecordEarlyActions";

type Recorder = Set<HTMLElement> & { record: (e: Event) => void };
type EarlyWindow = Window & { [KEY]?: Recorder };

/** 押されたボタンと変えられた欄を、最後に触った順に覚える。反応が無くて何度も押したものは 1 回と数える。 */
export const earlyActionsInit = `(function(){var a=window.${KEY}=new Set;a.record=function(e){var t=e.type==="click"?e.target.closest("button"):e.target;if(t){a.delete(t);a.add(t)}};addEventListener("click",a.record);addEventListener("change",a.record)})();`;

type Choice = HTMLSelectElement | HTMLInputElement;

const isCheckable = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio");
const isChoice = (el: Element): el is Choice => el instanceof HTMLSelectElement || isCheckable(el);

/** コミットの直後、次の描画の前に呼ぶ。戻り値は、選択とボタンの操作をやり直す関数。 */
export function takeEarlyActions(): () => Promise<void> {
  const early = (window as EarlyWindow)[KEY];
  if (!early) return async () => {};
  delete (window as EarlyWindow)[KEY];
  removeEventListener("click", early.record);
  removeEventListener("change", early.record);

  const fields = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select")];
  // 操作をきっかけに準備が終わると、選択は React がこのあと受け取る。チェックは、付いたあとの値を最初の値とみなされて届かない。
  const current = window.event?.target;
  if (current instanceof Element && isCheckable(current)) early.add(current);
  for (const el of fields) if (isChoice(el) && !early.has(el) && el !== current) resetChoice(el);
  // effect の中で知らせると、React が state より先に欄を空へ戻す。
  queueMicrotask(() => {
    for (const el of fields) if (!isChoice(el) && el.value !== el.defaultValue) reportTyped(el);
  });

  const replays = [...early].flatMap((el) => (isChoice(el) ? [replayChoice(el)] : el instanceof HTMLButtonElement ? [() => el.click()] : []));
  return async () => {
    for (const replay of replays) {
      replay();
      // React はマイクロタスクで描き直す。次の操作は、描き直した画面に対して行う。
      await Promise.resolve();
    }
  };
}

/** 値を書き直すとカーソルと変換中の文字が壊れるので、React が覚えている前の値のほうを戻す。 */
function reportTyped(el: (HTMLInputElement | HTMLTextAreaElement) & { _valueTracker?: { setValue: (value: string) => void } }) {
  el._valueTracker?.setValue(el.defaultValue);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** 「戻る」でブラウザが復元しただけの選択は、URL と食い違うので戻す。 */
function resetChoice(el: Choice) {
  if (isCheckable(el)) {
    el.checked = el.defaultChecked;
    return;
  }
  const options = [...(el as HTMLSelectElement).options];
  const initial = options.find((o) => o.defaultSelected) ?? options[0];
  if (initial && !initial.selected) initial.selected = true;
}

function replayChoice(el: Choice): () => void {
  if (isCheckable(el)) {
    const { checked } = el;
    return () => {
      el.checked = !checked;
      el.click();
    };
  }
  const { value } = el;
  return () => {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
}
