import { MobileBottomSheet } from "@/components/mobile/mobile-option-picker-sheet";
import MobilePageShell from "@/components/mobile/mobile-page-shell";
import { secretDelete, secretHas, secretSet } from "@/services/secret-service";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";

export function MobileSettingsPage({
  title,
  children,
  action,
}: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <MobilePageShell title={title} action={action} contentClassName="m-settings-scroll">
      {children}
    </MobilePageShell>
  );
}

export function SettingsGroup({
  label,
  children,
  footer,
  padded = false,
  headerRight,
}: {
  label?: string;
  children: ReactNode;
  footer?: string;
  padded?: boolean;
  headerRight?: ReactNode;
}) {
  return (
    <section className="m-settings-group">
      {label ? (
        headerRight ? (
          <div className="m-settings-group-head-row">
            <h2>{label}</h2>
            {headerRight}
          </div>
        ) : (
          <h2>{label}</h2>
        )
      ) : null}
      <div className={`m-settings-card${padded ? " m-settings-card-pad" : ""}`}>{children}</div>
      {footer ? <p>{footer}</p> : null}
    </section>
  );
}

export function SettingsRow({
  icon,
  accentIcon = false,
  title,
  subtitle,
  value,
  valueColor,
  statusDot,
  onClick,
  danger = false,
  right,
}: {
  icon?: ReactNode;
  accentIcon?: boolean;
  title: string;
  subtitle?: string;
  value?: string;
  valueColor?: string;
  statusDot?: "ok" | "warn" | "idle";
  onClick?: () => void;
  danger?: boolean;
  right?: ReactNode;
}) {
  const content = (
    <>
      <span className="m-settings-row-left">
        {icon ? <span className={`m-settings-icon${accentIcon ? " is-accent" : ""}`}>{icon}</span> : null}
        <span className="m-settings-row-copy">
          <strong>{title}</strong>
          {subtitle ? <span>{subtitle}</span> : null}
        </span>
      </span>
      <span className="m-settings-row-right">
        {statusDot ? (
          <span
            className={`m-settings-status-dot${statusDot === "ok" ? " is-ok" : statusDot === "warn" ? " is-warn" : ""}`}
          />
        ) : null}
        {value ? <span style={valueColor ? { color: valueColor } : undefined}>{value}</span> : null}
        {right}
        {onClick && !right ? <ChevronRight size={16} /> : null}
      </span>
    </>
  );
  return onClick ? (
    <button type="button" className={`m-settings-row${danger ? " is-danger" : ""}`} onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className={`m-settings-row${danger ? " is-danger" : ""}`}>{content}</div>
  );
}

export function SettingsSwitch({
  checked,
  onChange,
  label,
}: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`m-settings-switch${checked ? " is-on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export function SettingsField({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  inputMode,
  inlineAction,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  inputMode?: "text" | "url" | "numeric" | "decimal" | "search" | "email" | "tel";
  inlineAction?: ReactNode;
}) {
  return (
    <label className="m-settings-field">
      <span>{label}</span>
      {inlineAction ? (
        <div className="m-settings-input-wrap">
          <input
            type={type}
            inputMode={inputMode}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder}
          />
          {inlineAction}
        </div>
      ) : (
        <input
          type={type}
          inputMode={inputMode}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
        />
      )}
    </label>
  );
}

export function SecretField({
  category,
  keyName,
  label,
  placeholder,
  onChanged,
  onSavedValue,
}: {
  category: string;
  keyName: string;
  label: string;
  placeholder?: string;
  onChanged?: (hasKey: boolean) => void;
  onSavedValue?: (value: string) => void;
}) {
  const [saved, setSaved] = useState(false);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  useEffect(() => {
    void secretHas(category, keyName)
      .then(setSaved)
      .catch(() => setSaved(false));
  }, [category, keyName]);

  const save = async () => {
    if (!value.trim()) return;
    setBusy(true);
    try {
      const secret = value.trim();
      await secretSet(category, keyName, secret);
      onSavedValue?.(secret);
      setValue("");
      setEditing(false);
      setSaved(true);
      onChanged?.(true);
      toast.success(`${label}已保存到本机安全存储`);
    } catch (error) {
      toast.error("密钥保存失败", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="m-secret-field">
      <span className="m-settings-field-label">{label}</span>
      {saved && !editing ? (
        <div className="m-secret-saved">
          <span>已保存 ·•••</span>
          <div>
            <button type="button" onClick={() => setEditing(true)}>
              更换
            </button>
            <button type="button" className="is-danger" onClick={() => setClearOpen(true)}>
              清除
            </button>
          </div>
        </div>
      ) : (
        <div className="m-secret-edit">
          <input
            type="password"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={placeholder ?? "输入密钥并点保存"}
            aria-label={label}
          />
          <button type="button" disabled={!value.trim() || busy} onClick={() => void save()}>
            保存
          </button>
          {saved ? (
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setValue("");
              }}
            >
              取消
            </button>
          ) : null}
        </div>
      )}
      <MobileBottomSheet open={clearOpen} title={`清除${label}`} onClose={() => setClearOpen(false)}>
        <p className="m-muted-copy">清除后将不再使用此设备的已存密钥，不影响书库内容。</p>
        <div className="m-settings-btn-row">
          <button type="button" className="m-secondary-action" onClick={() => setClearOpen(false)}>
            取消
          </button>
          <button
            type="button"
            className="is-danger m-settings-action-btn"
            onClick={() =>
              void (async () => {
                await secretDelete(category, keyName);
                onSavedValue?.("");
                setSaved(false);
                setClearOpen(false);
                onChanged?.(false);
                toast.success("密钥已清除");
              })()
            }
          >
            确认清除
          </button>
        </div>
      </MobileBottomSheet>
    </div>
  );
}
