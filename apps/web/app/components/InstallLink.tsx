import { useState } from "react";
import { useInstallPrompt } from "../lib/install-prompt";
import "../styles/pages.css";

export const INSTALL_LABEL = "ホーム画面に追加";
/** iOS Safari には beforeinstallprompt が無く prompt() を呼べないので、手順を案内するだけ。 */
export const IOS_HINT = "Safari の「共有」から「ホーム画面に追加」を選ぶと追加できます。";

/**
 * 判定はマウント後なので、プリレンダー HTML には何も出ない。非対応ブラウザ・インストール済みでも出さない。
 * 遷移先が無く prompt() を呼ぶだけなので <a> ではなく <button>。見た目はリンクに揃える（tokens のみ）。
 */
export function InstallLink() {
  const { state, install } = useInstallPrompt();
  const [hint, setHint] = useState(false);

  if (state.kind === "none") return null;

  const onClick = () => {
    if (state.kind === "ios") setHint(true);
    else void install();
  };

  return (
    <span className="install-link">
      <button type="button" className="install-link__button" onClick={onClick}>
        {INSTALL_LABEL}
      </button>
      {hint && (
        <span role="status" className="install-link__hint">
          {IOS_HINT}
        </span>
      )}
    </span>
  );
}
