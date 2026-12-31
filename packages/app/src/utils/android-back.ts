import { resolveMobileRouteBack, sortMobileBackHandlers } from "@/components/mobile/mobile-back-stack";
import { useAppSettingsStore } from "@/store/app-settings-store";
import { useLayoutStore } from "@/store/layout-store";
import { invoke } from "@tauri-apps/api/core";
import { isMobile } from "./mobile";

export type MobileBackHandler = () => boolean | Promise<boolean>;

type RegisteredBackHandler = {
  priority: number;
  handle: MobileBackHandler;
};

const backHandlers = new Map<number, RegisteredBackHandler>();
let nextBackHandlerId = 0;

export function registerMobileBackHandler(priority: number, handle: MobileBackHandler): () => void {
  const id = ++nextBackHandlerId;
  backHandlers.set(id, { priority, handle });
  return () => {
    backHandlers.delete(id);
  };
}

export type MobileNavigationOrigin = "providersOrigin" | "providerDetailOrigin" | "statisticsOrigin" | "trashOrigin";

export function setMobileNavigationOrigin(kind: MobileNavigationOrigin, path: string | null): void {
  if (typeof window === "undefined") return;
  const key = `better-sageread:mobile:${kind}`;
  if (path) window.sessionStorage.setItem(key, path);
  else window.sessionStorage.removeItem(key);
}

function getMobileNavigationOrigin(kind: MobileNavigationOrigin): string | null {
  if (typeof window === "undefined") return null;
  return window.sessionStorage.getItem(`better-sageread:mobile:${kind}`);
}

function currentMobilePath(): string {
  const hash = window.location.hash.replace(/^#/, "");
  return hash.split("?")[0] || "/";
}

export function installAndroidBackHandler() {
  if (!isMobile) return;
  window.__androidBack = async () => {
    const handlers = sortMobileBackHandlers([...backHandlers.values()]);
    for (const handler of handlers) {
      try {
        if (await handler.handle()) return;
      } catch (error) {
        console.error("移动端返回处理器失败:", error);
      }
    }

    const ev = new CustomEvent("android-back", { detail: { handled: false } });
    window.dispatchEvent(ev);
    if (ev.detail.handled) return;

    const appSettings = useAppSettingsStore.getState();
    if (appSettings.isSettingsDialogOpen) {
      appSettings.toggleSettingsDialog();
      return;
    }

    const layout = useLayoutStore.getState();
    if (!layout.isHomeActive) {
      layout.navigateToHome();
      return;
    }

    const action = resolveMobileRouteBack(currentMobilePath(), {
      providersOrigin: getMobileNavigationOrigin("providersOrigin"),
      providerDetailOrigin: getMobileNavigationOrigin("providerDetailOrigin"),
      statisticsOrigin: getMobileNavigationOrigin("statisticsOrigin"),
      trashOrigin: getMobileNavigationOrigin("trashOrigin"),
    });
    if (action.kind === "exit") {
      await invoke("mobile_exit_app").catch(() => {});
      return;
    }
    const restoreReader = action.path.match(/^(reader|paper):(.+)$/);
    if (restoreReader) {
      window.dispatchEvent(
        new CustomEvent("mobile-restore-ai", {
          detail: { scope: restoreReader[1], bookId: restoreReader[2] },
        }),
      );
      return;
    }
    window.location.hash = `#${action.path}`;
  };
}

declare global {
  interface Window {
    __androidBack?: () => void | Promise<void>;
  }
}
