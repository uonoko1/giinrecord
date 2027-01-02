import type { ReactNode } from "react";
import { useKeptState } from "../lib/kept";

/** 利用者が開け閉めした `<details>` を、戻ったときも同じにする。`name` は画面の中で重ならない名前。 */
export function KeptDetails({ name, open = false, className, children }: { name: string; open?: boolean; className?: string; children: ReactNode }) {
  const [shown, setShown] = useKeptState(`details ${name}`, open);
  return (
    <details className={className} open={shown} onToggle={(e) => setShown(e.currentTarget.open)}>
      {children}
    </details>
  );
}
