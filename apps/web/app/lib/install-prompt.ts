import { useCallback, useEffect, useState } from "react";

/**
 * PWA のインストール案内を自動では出さない。Chrome/Edge は manifest を見つけると
 * `beforeinstallprompt` を出し、既定で mini-infobar を表示する。head のインラインスクリプトが
 * ハイドレーション前にそれを preventDefault して window に置き、ボタンを押したときだけ prompt() する。
 * Service Worker は入れない（オフラインは対象外）。
 */

export const INSTALL_PROMPT_KEY = "__giinrecordInstallPrompt";
/** ハイドレーション後に捕捉したことをインラインスクリプトが知らせるイベント */
export const INSTALL_PROMPT_EVENT = "giinrecord:installprompt";

/** Chrome/Edge の非標準イベント。TS の lib.dom に型が無い */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

type InstallWindow = Window & { [INSTALL_PROMPT_KEY]?: BeforeInstallPromptEvent };

/** 1 文で外部通信なし */
export const installPromptInit = `window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.${INSTALL_PROMPT_KEY}=e;window.dispatchEvent(new Event(${JSON.stringify(INSTALL_PROMPT_EVENT)}))});`;

export type InstallState =
  /** 非対応・インストール済み・イベント未着 → 何も出さない */
  | { kind: "none" }
  /** 押すと prompt() */
  | { kind: "native" }
  /** iOS Safari は beforeinstallprompt を出さない → 押すと手順を出す */
  | { kind: "ios" };

function isStandalone(): boolean {
  try {
    if (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) return true;
  } catch {
    /* matchMedia が投げる環境がある */
  }
  return (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function isIOS(): boolean {
  return /iP(hone|ad|od)/.test(navigator.userAgent);
}

function installWindow(): InstallWindow {
  return window as InstallWindow;
}

/** SSR・プリレンダーでは常に none（判定はマウント後の effect だけで行う） */
export function useInstallPrompt(): { state: InstallState; install: () => Promise<void> } {
  const [state, setState] = useState<InstallState>({ kind: "none" });

  const forget = useCallback(() => {
    delete installWindow()[INSTALL_PROMPT_KEY];
    setState({ kind: "none" });
  }, []);

  useEffect(() => {
    if (isStandalone()) return;
    const w = installWindow();
    const captured = () => setState({ kind: "native" });
    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      w[INSTALL_PROMPT_KEY] = e as BeforeInstallPromptEvent;
      captured();
    };

    if (w[INSTALL_PROMPT_KEY]) captured();
    else if (isIOS()) setState({ kind: "ios" });

    window.addEventListener(INSTALL_PROMPT_EVENT, captured);
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", forget);
    return () => {
      window.removeEventListener(INSTALL_PROMPT_EVENT, captured);
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", forget);
    };
  }, [forget]);

  const install = useCallback(async () => {
    const e = installWindow()[INSTALL_PROMPT_KEY];
    if (!e) return;
    await e.prompt();
    const { outcome } = await e.userChoice;
    if (outcome === "accepted") forget();
  }, [forget]);

  return { state, install };
}
