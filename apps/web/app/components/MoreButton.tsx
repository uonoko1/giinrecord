import { useEffect, useRef, useState } from "react";

/**
 * 折りたたみの「さらに表示」（Issue 393）。押すとボタンが消え、フォーカスが `<body>` に落ちて
 * 利用者が文書の先頭へ戻される（本番 `/members/` で実測: activeElement BUTTON → BODY、rows 229 → 997）。
 * そこで跡地に「続きを表示しました」を残してフォーカスを移す。続きの手前なので、そのまま読み進められる。
 * 跡地は `tabIndex={-1}` なのでタブ順には入らず、`.focus()` では受け取れる。
 *
 * ボタンと移り先を 1 つの部品にしたのは、呼び出し側がフォーカスを書き忘れないため
 * （直す前は 3 箇所すべてで書き忘れていた）。
 */
export function MoreButton({
  hidden,
  opened,
  unit,
  onExpand,
  className,
  controls,
}: {
  hidden: number;
  /** 続きを開いてあるか。戻ってきたときも跡地を出し、下にあるものの位置を変えない */
  opened: boolean;
  /** 「残り12件」の「件」。議員一覧は「名」 */
  unit: string;
  onExpand: () => void;
  /** 既存の CSS の接頭辞（members / rollcalls / member） */
  className: string;
  controls?: string;
}) {
  const doneRef = useRef<HTMLParagraphElement>(null);
  const [pressed, setPressed] = useState(false);

  // 依存配列が [pressed] だけなので、押した後の再描画で利用者が移したフォーカスを引き戻さない。
  useEffect(() => {
    if (pressed) doneRef.current?.focus();
  }, [pressed]);

  if (hidden <= 0) {
    if (!opened) return null;
    return (
      <p className={`${className}-more ${className}-more-done`} ref={doneRef} tabIndex={-1} role="status">
        続きを表示しました。
      </p>
    );
  }

  return (
    <p className={`${className}-more`}>
      <button
        type="button"
        className={`${className}-more-button`}
        aria-controls={controls}
        onClick={() => {
          setPressed(true);
          onExpand();
        }}
      >
        さらに表示（残り{hidden.toLocaleString("ja-JP")}
        {unit}）
      </button>
    </p>
  );
}
