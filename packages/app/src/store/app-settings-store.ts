import { tauriStorageKey } from "@/constants/tauri-storage";
import { tauriStorage } from "@/lib/tauri-storage";
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_CJK_VIEW_SETTINGS,
  DEFAULT_READSETTINGS,
  DEFAULT_SYSTEM_SETTINGS,
  DEFAULT_VIEW_CONFIG,
  SYSTEM_SETTINGS_VERSION,
} from "@/services/constants";
import type { SystemSettings } from "@/types/settings";
import { isCJKEnv } from "@/utils/misc";
import { create } from "zustand";
import { createJSONStorage, persist, subscribeWithSelector } from "zustand/middleware";

interface AppSettingsState {
  isSettingsDialogOpen: boolean;
  settings: SystemSettings;
  toggleSettingsDialog: () => void;
  setSettings: (settings: SystemSettings) => void;
}

/** 论文正文字体栈：CJK 环境中文优先，否则西文优先（与 globalViewSettings 默认字体同源） */
export function buildPaperFontFamily(serif: string, cjk: string): string {
  return isCJKEnv() ? `${cjk}, ${serif}, serif` : `${serif}, ${cjk}, serif`;
}

export const useAppSettingsStore = create<AppSettingsState>()(
  subscribeWithSelector(
    persist(
      (set) => ({
        isSettingsDialogOpen: false,
        settings: {
          ...DEFAULT_SYSTEM_SETTINGS,
          version: SYSTEM_SETTINGS_VERSION,
          globalReadSettings: DEFAULT_READSETTINGS,
          globalViewSettings: {
            ...DEFAULT_BOOK_LAYOUT,
            ...DEFAULT_BOOK_STYLE,
            ...DEFAULT_BOOK_FONT,
            ...(isCJKEnv() ? DEFAULT_CJK_VIEW_SETTINGS : {}),
            ...DEFAULT_VIEW_CONFIG,
          },
        } as SystemSettings,
        toggleSettingsDialog: () => set((state) => ({ isSettingsDialogOpen: !state.isSettingsDialogOpen })),
        setSettings: (settings: SystemSettings) => set({ settings }),
      }),
      {
        name: tauriStorageKey.appSettings,
        storage: createJSONStorage(() => tauriStorage),
        partialize: (state) => ({
          settings: state.settings,
        }),
        // 旧版 payload 可能残留 isSettingsDialogOpen:true：恢复时一律收起，防启动即弹层盖住首页
        merge: (persisted, current) => ({
          ...current,
          ...(persisted as Partial<AppSettingsState>),
          isSettingsDialogOpen: false,
        }),
      },
    ),
  ),
);
