import { create } from "zustand";
import { persist } from "zustand/middleware";
import { type MobileAccentId, clampMobileFontSize } from "./mobile-ui";

export type MobilePaperTint = "default" | "warm" | "mist";

interface MobileUiState {
  accentId: MobileAccentId;
  customAccent: string;
  fontSize: number;
  paperTint: MobilePaperTint;
  offlineKeepRecent: boolean;
  setAccentId: (accentId: MobileAccentId) => void;
  setCustomAccent: (color: string) => void;
  setFontSize: (fontSize: number) => void;
  setPaperTint: (paperTint: MobilePaperTint) => void;
  setOfflineKeepRecent: (offlineKeepRecent: boolean) => void;
}

export const useMobileUiStore = create<MobileUiState>()(
  persist(
    (set) => ({
      accentId: "amber",
      customAccent: "#3B5CCC",
      fontSize: 16,
      paperTint: "default",
      offlineKeepRecent: true,
      setAccentId: (accentId) => set({ accentId }),
      setCustomAccent: (customAccent) => {
        if (/^#[0-9a-f]{6}$/i.test(customAccent)) set({ customAccent });
      },
      setFontSize: (fontSize) => set({ fontSize: clampMobileFontSize(fontSize) }),
      setPaperTint: (paperTint) => set({ paperTint }),
      setOfflineKeepRecent: (offlineKeepRecent) => set({ offlineKeepRecent }),
    }),
    { name: "better-sageread:mobile-ui" },
  ),
);
