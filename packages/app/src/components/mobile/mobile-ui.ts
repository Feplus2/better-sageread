export const MOBILE_ACCENT_PRESETS = [
  {
    id: "amber",
    label: "琥珀金",
    light: "#B87A14",
    lightSoft: "rgba(184, 122, 20, 0.12)",
    dark: "#E5A93B",
    darkSoft: "rgba(229, 169, 59, 0.17)",
    lightFg: "#FFFFFF",
    darkFg: "#141416",
  },
  {
    id: "indigo",
    label: "靛青蓝",
    light: "#3B5CCC",
    lightSoft: "rgba(59, 92, 204, 0.11)",
    dark: "#7C9BFF",
    darkSoft: "rgba(124, 155, 255, 0.18)",
    lightFg: "#FFFFFF",
    darkFg: "#111113",
  },
  {
    id: "pine",
    label: "松石绿",
    light: "#2D6A4F",
    lightSoft: "rgba(45, 106, 79, 0.12)",
    dark: "#52B788",
    darkSoft: "rgba(82, 183, 136, 0.17)",
    lightFg: "#FFFFFF",
    darkFg: "#111113",
  },
  {
    id: "terracotta",
    label: "赤陶橘",
    light: "#B54834",
    lightSoft: "rgba(181, 72, 52, 0.11)",
    dark: "#E07A65",
    darkSoft: "rgba(224, 122, 101, 0.17)",
    lightFg: "#FFFFFF",
    darkFg: "#111113",
  },
  {
    id: "plum",
    label: "梅子紫",
    light: "#6D4C9E",
    lightSoft: "rgba(109, 76, 158, 0.12)",
    dark: "#A78BFA",
    darkSoft: "rgba(167, 139, 250, 0.18)",
    lightFg: "#FFFFFF",
    darkFg: "#111113",
  },
] as const;

export type MobileAccentId = (typeof MOBILE_ACCENT_PRESETS)[number]["id"] | "custom";

export function clampMobileFontSize(value: number): number {
  return Math.max(14, Math.min(22, Math.round(value)));
}

export function insertTextAtSelection(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  insertion: string,
): { value: string; selectionStart: number; selectionEnd: number } {
  const start = Math.max(0, Math.min(value.length, selectionStart));
  const end = Math.max(start, Math.min(value.length, selectionEnd));
  const cursor = start + insertion.length;
  return {
    value: `${value.slice(0, start)}${insertion}${value.slice(end)}`,
    selectionStart: cursor,
    selectionEnd: cursor,
  };
}

export function resolveMobileAccent(accentId: MobileAccentId, customAccent: string, dark: boolean) {
  if (accentId === "custom") {
    return {
      accent: customAccent,
      accentSoft: dark ? `${customAccent}2d` : `${customAccent}1f`,
      accentForeground: "#FFFFFF",
    };
  }
  const preset = MOBILE_ACCENT_PRESETS.find((item) => item.id === accentId) ?? MOBILE_ACCENT_PRESETS[0];
  return {
    accent: dark ? preset.dark : preset.light,
    accentSoft: dark ? preset.darkSoft : preset.lightSoft,
    accentForeground: dark ? preset.darkFg : preset.lightFg,
  };
}
