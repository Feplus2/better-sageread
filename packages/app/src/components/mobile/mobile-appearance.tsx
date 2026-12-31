import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import { SettingsGroup } from "@/components/mobile/mobile-settings-primitives";
import { MOBILE_ACCENT_PRESETS } from "@/components/mobile/mobile-ui";
import { useMobileUiStore } from "@/components/mobile/mobile-ui-store";
import { useThemeStore } from "@/store/theme-store";
import type { CSSProperties } from "react";

export function MobileAppearanceControls({ variant = "page" }: { variant?: "page" | "sheet" }) {
  const { themeMode, isDarkMode, setThemeMode } = useThemeStore();
  const { accentId, customAccent, fontSize, setAccentId, setCustomAccent, setFontSize } = useMobileUiStore();

  const swatches = (
    <div className="m-accent-swatches">
      {MOBILE_ACCENT_PRESETS.map((preset) => (
        <button
          key={preset.id}
          type="button"
          className={`m-swatch-dot${accentId === preset.id ? " is-active" : ""}`}
          style={{ "--swatch": isDarkMode ? preset.dark : preset.light } as CSSProperties}
          onClick={() => setAccentId(preset.id)}
          aria-label={preset.label}
        />
      ))}
      <label className="m-custom-color-label">
        自定义
        <input
          type="color"
          value={customAccent}
          onChange={(event) => {
            setCustomAccent(event.target.value);
            setAccentId("custom");
          }}
          aria-label="自定义主题色"
        />
      </label>
    </div>
  );

  const stepper = (
    <div className="m-stepper">
      <button
        type="button"
        onClick={() => setFontSize(fontSize - 1)}
        disabled={fontSize <= 14}
        aria-label="减小全局字号"
      >
        −
      </button>
      <span>{fontSize}px</span>
      <button
        type="button"
        onClick={() => setFontSize(fontSize + 1)}
        disabled={fontSize >= 22}
        aria-label="增大全局字号"
      >
        +
      </button>
    </div>
  );

  if (variant === "sheet") {
    const activeTheme = themeMode === "auto" ? (isDarkMode ? "dark" : "light") : themeMode;
    return (
      <div className="m-appearance-controls">
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-tertiary)", marginBottom: 6 }}>明暗模式</div>
          <div className="is-two m-choice-pills">
            <button
              type="button"
              className={`m-choice-pill${activeTheme === "light" ? " is-active" : ""}`}
              onClick={() => setThemeMode("light")}
            >
              浅色纸感
            </button>
            <button
              type="button"
              className={`m-choice-pill${activeTheme === "dark" ? " is-active" : ""}`}
              onClick={() => setThemeMode("dark")}
            >
              深炭夜读
            </button>
          </div>
        </div>
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-tertiary)", marginBottom: 6 }}>主题强调色</div>
          {swatches}
        </div>
        <div
          className="m-font-stepper-row"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            paddingTop: 6,
            borderTop: "0.5px solid var(--hairline)",
          }}
        >
          <div>
            <div style={{ fontSize: 14 }}>全局界面字号</div>
            <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginTop: 2 }}>
              同步作用于首页、书库、笔记与 AI 对话
            </div>
          </div>
          {stepper}
        </div>
      </div>
    );
  }

  return (
    <div className="m-appearance-controls">
      <div className="m-appearance-preview">
        <strong>即时效果预览</strong>
        <span>
          界面文字会跟随{" "}
          <em style={{ color: "var(--accent)", fontWeight: 650, fontStyle: "normal" }}>{fontSize}px 全局字号</em>{" "}
          与主题强调色实时缩放，阅读器正文字号则单独在「排版」中控制，互不干扰。
        </span>
      </div>
      <SettingsGroup label="明暗模式" padded>
        <div className="m-choice-pills">
          {(
            [
              ["auto", "跟随系统"],
              ["light", "浅色纸感"],
              ["dark", "深炭夜读"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`m-choice-pill${themeMode === value ? " is-active" : ""}`}
              onClick={() => setThemeMode(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </SettingsGroup>
      <SettingsGroup label="主题强调色" padded>
        {swatches}
      </SettingsGroup>
      <SettingsGroup label="字体大小">
        <div className="m-settings-row">
          <div className="m-settings-row-copy">
            <strong>全局界面字号</strong>
            <span>作用于首页、书库、设置与 AI 对话（14–22px）</span>
          </div>
          {stepper}
        </div>
      </SettingsGroup>
    </div>
  );
}

export default function MobileAppearanceQuickSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <MobileBottomSheet open={open} title="外观与主题" onClose={onClose}>
      <MobileAppearanceControls variant="sheet" />
    </MobileBottomSheet>
  );
}
