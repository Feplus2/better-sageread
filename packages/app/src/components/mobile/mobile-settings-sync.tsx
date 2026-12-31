import MobileOptionPickerSheet, {
  MobileBottomSheet,
  MobileOptionPickerButton,
} from "@/components/mobile/mobile-option-picker-sheet";
import MobileSageLoader from "@/components/mobile/mobile-sage-loader";
import {
  MobileSettingsPage,
  SettingsField,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
} from "@/components/mobile/mobile-settings-primitives";
import { applySyncResult } from "@/services/apply-sync-result";
import {
  type BackupInfo,
  type SnapshotInfo,
  type WebdavConfig,
  syncBackupNow,
  syncDeleteBackup,
  syncGetConfig,
  syncGetL2Status,
  syncListBackups,
  syncListL2Snapshots,
  syncRestore,
  syncRollback,
  syncRollbackL2,
  syncRunNow,
  syncSaveConfig,
  syncTestConnection,
} from "@/services/sync-service";
import { useQueryClient } from "@tanstack/react-query";
import { History, QrCode, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

const DEFAULT_CONFIG: WebdavConfig = {
  endpoint: "",
  username: "",
  password: "",
  remote_dir: "bettersageread/backups",
  auto_backup: "off",
  backup_keep: 10,
  l2_enabled: false,
  sync_frequency: "30s",
};
type Confirm = { kind: "restore" | "delete" | "rollback" | "snapshot"; name: string };

export default function MobileSyncSettings() {
  const queryClient = useQueryClient();
  const [config, setConfig] = useState<WebdavConfig>(DEFAULT_CONFIG);
  const [hasPassword, setHasPassword] = useState(false);
  const [status, setStatus] = useState<string>("尚未配置");
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([]);
  const [picker, setPicker] = useState<"frequency" | "backup" | "keep" | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const load = useCallback(async () => {
    const [stored, l2, backupList, snapshotList] = await Promise.all([
      syncGetConfig().catch(() => null),
      syncGetL2Status().catch(() => null),
      syncListBackups().catch(() => []),
      syncListL2Snapshots().catch(() => []),
    ]);
    if (stored) {
      setConfig(stored);
      setHasPassword(stored.has_password);
    }
    setStatus(l2?.last_result || (stored?.endpoint ? "WebDAV 已连接就绪" : "尚未配置同步服务"));
    setBackups(backupList);
    setSnapshots(snapshotList);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const patch = <K extends keyof WebdavConfig>(key: K, value: WebdavConfig[K]) =>
    setConfig((current) => ({ ...current, [key]: value }));
  const save = async (next = config) => {
    await syncSaveConfig(next);
    setConfig(next);
    await load();
    toast.success("同步配置已保存");
  };
  const test = async () => {
    setBusy(true);
    try {
      const message = await syncTestConnection(config);
      toast.success("连接成功", { description: message });
    } catch (error) {
      toast.error("连接失败", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };
  const runSync = async () => {
    setBusy(true);
    try {
      const result = await syncRunNow();
      await applySyncResult(result, queryClient);
      setStatus(result.message);
      toast.success("同步完成", { description: result.message });
    } catch (error) {
      toast.error("同步失败", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };
  const runBackup = async () => {
    setBusy(true);
    try {
      const result = await syncBackupNow();
      toast.success("备份完成", { description: result.message });
      await load();
    } catch (error) {
      toast.error("备份失败", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };
  const executeConfirm = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      if (confirm.kind === "restore") await syncRestore(confirm.name);
      if (confirm.kind === "delete") await syncDeleteBackup(confirm.name);
      if (confirm.kind === "rollback") await syncRollback();
      if (confirm.kind === "snapshot") await syncRollbackL2(confirm.name);
      toast.success(confirm.kind === "delete" ? "备份已删除" : "操作已完成，请按提示重启应用");
      setConfirm(null);
      await load();
    } catch (error) {
      toast.error("操作失败", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };
  const pickerTitle = picker === "frequency" ? "拉取频率" : picker === "backup" ? "自动备份频率" : "备份保留份数";
  const pickerOptions =
    picker === "frequency"
      ? [
          { value: "30s", label: "30 秒" },
          { value: "5min", label: "5 分钟" },
          { value: "30min", label: "30 分钟" },
          { value: "off", label: "关闭" },
        ]
      : picker === "backup"
        ? [
            { value: "off", label: "关闭" },
            { value: "hourly", label: "每小时" },
            { value: "daily", label: "每天" },
          ]
        : [3, 5, 10, 20, 50].map((value) => ({ value, label: `${value} 份` }));
  const pickerValue =
    picker === "frequency" ? config.sync_frequency : picker === "backup" ? config.auto_backup : config.backup_keep;

  return (
    <MobileSettingsPage title="同步与备份">
      <SettingsGroup label="快速对接电脑">
        <SettingsRow
          icon={<QrCode size={18} />}
          accentIcon
          title="扫码导入 / 配对电脑"
          subtitle="局域网内扫码配对桌面端，直接传书或同步配置"
          value="即将上线"
          onClick={() => toast.info("桌面端扫码传书即将上线")}
        />
      </SettingsGroup>
      <SettingsGroup label="WebDAV 连接" padded>
        <SettingsField
          label="服务器地址"
          value={config.endpoint}
          onChange={(value) => patch("endpoint", value)}
          inputMode="url"
          placeholder="https://dav.jianguoyun.com/dav/"
        />
        <SettingsField
          label="账号 / 用户名"
          value={config.username}
          onChange={(value) => patch("username", value)}
          inputMode="email"
          placeholder="name@example.com"
        />
        <SettingsField
          label="应用密码"
          type="password"
          value={config.password}
          onChange={(value) => {
            patch("password", value);
            setHasPassword(false);
          }}
          placeholder={hasPassword ? "已保存（••••，输入新密码可更新）" : "输入 WebDAV 应用密码"}
        />
        <SettingsField
          label="远程目录"
          value={config.remote_dir}
          onChange={(value) => patch("remote_dir", value)}
          placeholder="BetterSageRead"
        />
        <div className="m-settings-btn-row">
          <button
            type="button"
            className="m-settings-action-btn"
            disabled={busy || !config.endpoint}
            onClick={() => void test()}
          >
            测试连接
          </button>
          <button type="button" className="is-primary m-settings-action-btn" onClick={() => void save()}>
            保存设置
          </button>
        </div>
        {hasPassword ? (
          <button
            type="button"
            className="m-text-danger"
            onClick={() => {
              const next = { ...config, password: "" };
              void save(next);
            }}
          >
            清除已保存密码
          </button>
        ) : null}
      </SettingsGroup>
      <SettingsGroup label="自动同步">
        <SettingsRow
          icon={<RefreshCw size={17} />}
          accentIcon={config.l2_enabled}
          title="开启实时增量同步"
          subtitle="自动双向合并进度、标注、笔记与阅读统计"
          right={
            <SettingsSwitch
              checked={config.l2_enabled}
              onChange={(value) => {
                const next = { ...config, l2_enabled: value };
                void save(next);
              }}
              label="开启实时增量同步"
            />
          }
        />
      </SettingsGroup>
      <SettingsGroup padded footer={status}>
        <MobileOptionPickerButton
          label={`同步频率：${({ "30s": "30 秒", "5min": "5 分钟", "30min": "30 分钟", off: "仅手动" } as Record<string, string>)[config.sync_frequency] ?? config.sync_frequency}`}
          onClick={() => setPicker("frequency")}
        />
        <button
          type="button"
          className="is-primary m-settings-action-btn"
          disabled={busy || !config.endpoint}
          onClick={() => void runSync()}
        >
          {busy ? <MobileSageLoader compact label="正在同步" /> : "立即同步"}
        </button>
      </SettingsGroup>
      <SettingsGroup label="全量备份与时光机" padded>
        <MobileOptionPickerButton
          label={`自动备份：${({ off: "关闭", hourly: "每小时", daily: "每天" } as Record<string, string>)[config.auto_backup] ?? config.auto_backup}`}
          onClick={() => setPicker("backup")}
        />
        <MobileOptionPickerButton label={`云端保留份数：${config.backup_keep} 份`} onClick={() => setPicker("keep")} />
        <button
          type="button"
          className="m-settings-action-btn"
          disabled={busy || !config.endpoint}
          onClick={() => void runBackup()}
        >
          立即上传全量备份
        </button>
      </SettingsGroup>
      <SettingsGroup>
        <SettingsRow
          icon={<RotateCcw size={17} />}
          title="回滚上次恢复操作"
          subtitle="回到最近一次覆盖恢复之前的本地状态"
          onClick={() => setConfirm({ kind: "rollback", name: "上次恢复" })}
        />
      </SettingsGroup>
      <SettingsGroup
        label={`云端快照与备份 (${backups.length})`}
        headerRight={
          <button type="button" className="m-settings-inline-btn" disabled={busy} onClick={() => void load()}>
            刷新
          </button>
        }
      >
        {backups.map((backup) => (
          <div className="m-backup-row" key={backup.name}>
            <div>
              <strong>
                {new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(
                  backup.created_at,
                )}
              </strong>
              <span>
                {backup.device} · {backup.app_version} · {(backup.size / 1048576).toFixed(1)} MB
              </span>
            </div>
            <div>
              <button type="button" onClick={() => setConfirm({ kind: "restore", name: backup.name })}>
                恢复
              </button>
              <button
                type="button"
                className="is-del"
                onClick={() => setConfirm({ kind: "delete", name: backup.name })}
                aria-label="删除备份"
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ))}
        {!backups.length ? (
          <div style={{ padding: "14px" }}>
            <p className="m-muted-copy">暂无云端备份记录。</p>
          </div>
        ) : null}
      </SettingsGroup>
      <SettingsGroup label={`恢复前本地安全快照 (${snapshots.length})`}>
        {snapshots.map((snapshot) => (
          <SettingsRow
            key={snapshot.name}
            icon={<History size={17} />}
            title={new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" }).format(
              snapshot.created_at,
            )}
            subtitle={`${(snapshot.size / 1024).toFixed(1)} KB`}
            value="回滚"
            onClick={() => setConfirm({ kind: "snapshot", name: snapshot.name })}
          />
        ))}
        {!snapshots.length ? (
          <div style={{ padding: "14px" }}>
            <p className="m-muted-copy">暂无恢复前本地快照。</p>
          </div>
        ) : null}
      </SettingsGroup>
      <MobileOptionPickerSheet
        open={Boolean(picker)}
        title={pickerTitle}
        options={pickerOptions as any}
        value={pickerValue as any}
        onChange={(value) => {
          const next =
            picker === "frequency"
              ? { ...config, sync_frequency: value as string }
              : picker === "backup"
                ? { ...config, auto_backup: value as string }
                : { ...config, backup_keep: value as number };
          setConfig(next);
          void save(next);
        }}
        onClose={() => setPicker(null)}
      />
      <MobileBottomSheet
        open={Boolean(confirm)}
        title={
          confirm?.kind === "delete"
            ? "删除云端备份？"
            : confirm?.kind === "rollback"
              ? "回滚上次恢复操作？"
              : confirm?.kind === "snapshot"
                ? "恢复到此本地安全快照？"
                : "确认恢复到此备份？"
        }
        onClose={() => setConfirm(null)}
      >
        <div className="m-settings-form">
          <div className="m-import-guide">
            <strong>
              {confirm?.kind === "delete"
                ? "该备份将从云端永久移除"
                : confirm?.kind === "rollback"
                  ? "将还原到最近一次覆盖恢复前的本地状态"
                  : confirm?.kind === "snapshot"
                    ? "将使用恢复前自动保存的本地快照覆盖当前数据"
                    : "恢复前会自动保留一份本地安全快照"}
            </strong>
            <p>目标：{confirm?.name}</p>
          </div>
          <div className="m-settings-btn-row">
            <button type="button" className="m-settings-action-btn" onClick={() => setConfirm(null)}>
              取消
            </button>
            <button
              type="button"
              className="is-danger m-settings-action-btn"
              disabled={busy}
              onClick={() => void executeConfirm()}
            >
              {confirm?.kind === "delete" ? "删除备份" : confirm?.kind === "rollback" ? "确认回滚" : "确认恢复"}
            </button>
          </div>
        </div>
      </MobileBottomSheet>
    </MobileSettingsPage>
  );
}
