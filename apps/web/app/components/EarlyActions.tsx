import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { takeEarlyActions } from "../lib/early-actions";

export function EarlyActions() {
  const replay = useRef<() => Promise<void>>(undefined);
  const [mounted, setMounted] = useState(false);
  useLayoutEffect(() => {
    replay.current ??= takeEarlyActions();
  }, []);
  // 各画面はマウント後に URL を state へ写す。同じ描画で確定してからやり直す。
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (mounted) queueMicrotask(() => void replay.current?.());
  }, [mounted]);
  return null;
}
