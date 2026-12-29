import { useEffect, useRef, type KeyboardEvent } from "react";

export const TABS = [
  { key: "all", label: "すべて" },
  { key: "vote", label: "採決" },
  { key: "bill", label: "提出法案" },
  { key: "speech", label: "発言" },
] as const;

export type TabKey = (typeof TABS)[number]["key"];

/** WAI-ARIA APG の Tabs: 矢印は端で反対側へ回り、Home / End は先頭 / 末尾へ。 */
function nextIndex(key: string, current: number, count: number): number | null {
  switch (key) {
    case "ArrowRight":
      return (current + 1) % count;
    case "ArrowLeft":
      return (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

export function Tabs({ value, onChange }: { value: TabKey; onChange: (key: TabKey) => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  const selectedIndex = TABS.findIndex((t) => t.key === value);

  // roving tabindex: キーで選択が動いたとき、フォーカスも選択中のタブへ移す（一覧の外にフォーカスがあれば奪わない）。
  useEffect(() => {
    const list = listRef.current;
    if (list?.contains(document.activeElement)) {
      (list.children[selectedIndex] as HTMLElement | undefined)?.focus();
    }
  }, [selectedIndex]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const target = nextIndex(e.key, selectedIndex, TABS.length);
    if (target === null) return;
    e.preventDefault();
    onChange(TABS[target].key);
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label="記録の種類"
      style={{ display: "flex", gap: 0, borderBottom: "1px solid var(--rule)", padding: "0 20px" }}
    >
      {TABS.map((t, i) => {
        const selected = i === selectedIndex;
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.key)}
            onKeyDown={onKeyDown}
            style={{
              appearance: "none",
              background: "none",
              border: 0,
              borderBottom: `2px solid ${selected ? "var(--brass)" : "transparent"}`,
              marginBottom: -1,
              padding: "10px 12px",
              color: selected ? "var(--ink)" : "var(--muted)",
              fontFamily: "var(--font-body)",
              fontSize: 14,
              fontWeight: selected ? 700 : 400,
              cursor: "pointer",
            }}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
