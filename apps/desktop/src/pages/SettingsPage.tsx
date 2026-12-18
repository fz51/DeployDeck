import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Download,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Minus,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Smartphone,
  Sun,
  Terminal,
  Upload,
  Wrench,
  XCircle,
} from "lucide-react";
import {
  api,
  checkDesktopUpdate,
  copyToClipboard,
  getCachedEngineInfo,
  pickDirectory,
  reloadEmbeddedServer,
  revealPathInOs,
  saveTextFileWithDialog,
  type UpdateCheckStatus,
} from "../lib/api";
import type { AppSettings, LocalToolchainReport, PairingInfo } from "../lib/types";

interface Props {
  settings: AppSettings | null;
  onSettingsChanged: (next: AppSettings) => void;
  onThemeChange?: (nextTheme: string) => void;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

const THEME_OPTIONS = [
  { value: "dark", label: "深色 Obsidian", icon: Moon },
  { value: "light", label: "浅色 Daylight", icon: Sun },
  { value: "system", label: "跟随系统", icon: Monitor },
] as const;

const TERM_FONT_MIN = 11;
const TERM_FONT_MAX = 18;
const TERM_FONT_DEFAULT = 13;
const TERM_FONT_STORAGE_KEY = "dd_term_font_size";

function readTerminalFontSize(): number {
  try {
    const raw = localStorage.getItem(TERM_FONT_STORAGE_KEY);
    const parsed = raw ? parseInt(raw, 10) : NaN;
    if (Number.isFinite(parsed) && parsed >= TERM_FONT_MIN && parsed <= TERM_FONT_MAX) {
      return parsed;
    }
  } catch {
    // ignore storage access errors
  }
  return TERM_FONT_DEFAULT;
}

export const SettingsPage: React.FC<Props> = ({
  settings,
  onSettingsChanged,
  onThemeChange,
  onToast,
}) => {
  const [form, setForm] = useState<AppSettings | null>(settings);
  const [termFontSize, setTermFontSize] = useState<number>(readTerminalFontSize);
  const [saving, setSaving] = useState(false);
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [toolchain, setToolchain] = useState<LocalToolchainReport | null>(null);
  const [loadingToolchain, setLoadingToolchain] = useState(false);

  // Auto-updater state
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckStatus | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<string>("");

  const loadToolchain = async (refresh = false) => {
    setLoadingToolchain(true);
    try {
      const res = await api.getToolchain(refresh);
      setToolchain(res.toolchain);
      if (refresh) onToast("本机构建工具链与 PATH 已重新扫描");
    } catch (e: any) {
      if (refresh) onToast(`扫描失败: ${e.message}`, "err");
    } finally {
      setLoadingToolchain(false);
    }
  };

  useEffect(() => {
    setForm((prev) => {
      if (!prev) return settings;
      if (!settings) return null;
      return prev.theme === settings.theme ? prev : { ...prev, theme: settings.theme };
    });
  }, [settings]);

  const updateTermFontSize = (next: number) => {
    const clamped = Math.min(TERM_FONT_MAX, Math.max(TERM_FONT_MIN, Math.round(next)));
    setTermFontSize(clamped);
    try {
      localStorage.setItem(TERM_FONT_STORAGE_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
    window.dispatchEvent(
      new CustomEvent("dd-terminal-prefs-changed", { detail: { fontSize: clamped } })
    );
  };

  useEffect(() => {
    loadToolchain(false);
  }, []);

  useEffect(() => {
    api
      .getPairingInfo()
      .then(setPairing)
      .catch(() => {});
  }, [settings?.remote_api.enabled, settings?.remote_api.token]);

  if (!form) return null;
  const engineInfo = getCachedEngineInfo();

  const handleSave = async () => {
    setSaving(true);
    try {
      const prevRemote = settings?.remote_api;
      const saved = await api.updateSettings(form);
      setForm(saved);
      onSettingsChanged(saved);

      // 若修改了远程/移动端监听开关或端口，热重载内嵌 Axum 监听
      if (
        prevRemote &&
        (prevRemote.enabled !== saved.remote_api.enabled ||
          prevRemote.bind_host !== saved.remote_api.bind_host ||
          prevRemote.port !== saved.remote_api.port)
      ) {
        await reloadEmbeddedServer();
        const p = await api.getPairingInfo();
        setPairing(p);
      }
      onToast("软件设置已保存");
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateInfo(null);
    try {
      const res = await checkDesktopUpdate();
      setUpdateInfo(res);
      if (!res.available) {
        onToast(`当前已是最新版本 v${res.currentVersion}`);
      }
    } catch (e: any) {
      onToast(`检查更新失败: ${e.message || String(e)}`, "err");
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateInfo?.install) return;
    setInstallingUpdate(true);
    try {
      await updateInfo.install((downloaded, total) => {
        if (total && total > 0) {
          setDownloadProgress(`${Math.round((downloaded * 100) / total)}%`);
        } else {
          setDownloadProgress(`${(downloaded / (1024 * 1024)).toFixed(1)} MB`);
        }
      });
    } catch (e: any) {
      onToast(`安装更新失败: ${e.message || String(e)}`, "err");
      setInstallingUpdate(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const bundle = await api.exportBackup(false);
      const saved = await saveTextFileWithDialog(
        `deploydeck-backup-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(bundle, null, 2),
        "导出脱敏配置备份"
      );
      if (saved) {
        onToast("已导出脱敏配置备份文件（不含明文密码）");
      }
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleImportBackup = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await api.importBackup(parsed);
      const refreshed = await api.getSettings();
      setForm(refreshed);
      onSettingsChanged(refreshed);
      onToast("配置备份导入成功，请刷新页面或切换空间查看");
    } catch (e: any) {
      onToast(`导入失败: ${e.message}`, "err");
    } finally {
      ev.target.value = "";
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 pb-10">
      <div className="flex items-center justify-between border-b border-subtle pb-3.5">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight text-primary">软件设置</h2>
          <p className="mt-0.5 text-xs text-muted">
            外观主题、目录存储、SSH 与外部终端、自动更新及移动端接入配置
          </p>
        </div>
        <button
          disabled={saving}
          onClick={handleSave}
          className="hex-btn-primary px-3.5 py-1.5"
        >
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
          保存设置
        </button>
      </div>

      {/* 1. General & Appearance */}
      <section className="surface-card rounded-lg border p-4 space-y-4 text-xs">
        <h3 className="text-[13px] font-semibold text-primary">常规与外观</h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-muted">界面主题</label>
            <div className="surface-elevated inline-flex h-[34px] w-full items-center rounded-md border p-0.5 gap-0.5">
              {THEME_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = form.theme === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setForm({ ...form, theme: opt.value });
                      onThemeChange?.(opt.value);
                    }}
                    className={`flex h-full flex-1 items-center justify-center gap-1.5 rounded-[5px] px-2.5 text-[11px] font-medium transition-colors cursor-pointer ${
                      active
                        ? "surface-card text-primary shadow-xs"
                        : "text-muted hover:text-primary"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-muted">
              全局统一控制界面与所有 SSH 终端配色，切换后即时生效
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-muted">全局终端字体大小</label>
              <div className="flex items-center gap-2">
                {termFontSize !== TERM_FONT_DEFAULT && (
                  <button
                    type="button"
                    onClick={() => updateTermFontSize(TERM_FONT_DEFAULT)}
                    className="text-[10px] text-accent hover:underline cursor-pointer"
                  >
                    恢复默认
                  </button>
                )}
                <span className="hex-badge hex-badge-accent font-mono">{termFontSize}px</span>
              </div>
            </div>
            <div className="flex h-[34px] items-center gap-2">
              <button
                type="button"
                aria-label="减小终端字体"
                disabled={termFontSize <= TERM_FONT_MIN}
                onClick={() => updateTermFontSize(termFontSize - 1)}
                className="hex-btn-ghost h-[34px] w-[34px] shrink-0 p-0"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <input
                type="range"
                aria-label="全局终端字体大小"
                min={TERM_FONT_MIN}
                max={TERM_FONT_MAX}
                step={1}
                value={termFontSize}
                onChange={(e) => updateTermFontSize(Number(e.target.value))}
                className="flex-1 cursor-pointer"
              />
              <button
                type="button"
                aria-label="增大终端字体"
                disabled={termFontSize >= TERM_FONT_MAX}
                onClick={() => updateTermFontSize(termFontSize + 1)}
                className="hex-btn-ghost h-[34px] w-[34px] shrink-0 p-0"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            <div
              className="surface-code truncate rounded-md border px-2.5 py-1.5 font-mono text-secondary"
              style={{ fontSize: `${termFontSize}px`, lineHeight: 1.4 }}
            >
              <span className="text-[var(--status-ok-text)]">deploy@prod-01</span>
              <span className="text-muted">:</span>
              <span className="text-accent">~</span>
              <span className="text-muted">$</span> systemctl status nginx
            </div>
          </div>
        </div>

        <div className="border-t border-subtle pt-3">
          <label className="inline-flex items-center gap-2 text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={form.minimize_to_tray}
              onChange={(e) => setForm({ ...form, minimize_to_tray: e.target.checked })}
            />
            关闭主窗口时最小化到系统托盘（不中断后台发布任务）
          </label>
        </div>
      </section>

      {/* 1.5 Local Build Toolchain Diagnostic */}
      <section className="surface-card rounded-lg border p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-[13px] font-semibold text-primary">
              <Wrench className="h-4 w-4 text-[var(--status-warn)]" />
              本机构建工具链自检（自动继承登录 Shell PATH）
            </div>
            <p className="mt-0.5 text-[11px] text-muted">
              解决桌面端双击启动时找不到{" "}
              <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[10px]">
                pnpm
              </code>{" "}
              /{" "}
              <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[10px]">
                mvn
              </code>{" "}
              /{" "}
              <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[10px]">
                node
              </code>{" "}
              的问题
            </p>
          </div>
          <button
            disabled={loadingToolchain}
            onClick={() => loadToolchain(true)}
            className="hex-btn-ghost py-1"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingToolchain ? "animate-spin" : ""}`} />
            重新扫描
          </button>
        </div>

        {toolchain ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {toolchain.tools.map((t) => (
                <div
                  key={t.name}
                  className={`rounded-md border p-2.5 ${
                    t.found
                      ? "border-[var(--status-ok-border)] bg-[var(--status-ok-soft)]"
                      : "surface-elevated border-subtle"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-primary">{t.name}</span>
                    {t.found ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-muted opacity-70" />
                    )}
                  </div>
                  <div
                    className="mt-1 truncate font-mono text-[10px] text-secondary"
                    title={t.version || "未检测到"}
                  >
                    {t.found ? t.version || "已就绪" : "未检测到"}
                  </div>
                  {t.path && (
                    <div
                      className="mt-0.5 truncate font-mono text-[10px] text-muted"
                      title={t.path}
                    >
                      {t.path}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="surface-code rounded-md border p-2.5 font-mono text-[10px] text-muted space-y-1">
              <div>
                Shell: <span className="text-secondary">{toolchain.shell}</span>
                {toolchain.java_home ? (
                  <>
                    {" · "}JAVA_HOME: <span className="text-secondary">{toolchain.java_home}</span>
                  </>
                ) : null}
              </div>
              <div className="truncate" title={toolchain.path}>
                PATH: {toolchain.path}
              </div>
            </div>
          </>
        ) : (
          <div className="py-4 text-center text-muted">正在扫描本机构建环境...</div>
        )}
      </section>

      {/* 2. Storage & Backup */}
      <section className="surface-card rounded-lg border p-4 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-primary">
          <HardDrive className="h-4 w-4 text-[var(--accent-text)]" />
          目录存储与配置备份
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] text-muted">本地数据与加密保险库目录</label>
            <div className="flex gap-2">
              <input
                readOnly
                value={form.data_dir}
                className="hex-input flex-1 font-mono text-muted opacity-85"
              />
              <button
                onClick={() => revealPathInOs(form.data_dir)}
                className="hex-btn-ghost"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                打开
              </button>
            </div>
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] text-muted">本地离线发布包归档目录</label>
            <div className="flex gap-2">
              <input
                value={form.packages_dir}
                onChange={(e) => setForm({ ...form, packages_dir: e.target.value })}
                className="hex-input flex-1 font-mono"
              />
              <button
                onClick={async () => {
                  const dir = await pickDirectory("选择离线包存储目录");
                  if (dir) setForm({ ...form, packages_dir: dir });
                }}
                className="hex-btn-ghost"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                浏览
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-muted">默认保留本地离线包份数</label>
            <input
              type="number"
              min={1}
              value={form.default_keep_local_packages}
              onChange={(e) =>
                setForm({ ...form, default_keep_local_packages: Number(e.target.value) || 2 })
              }
              className="hex-input w-full font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted">默认保留远端历史版本数</label>
            <input
              type="number"
              min={1}
              value={form.default_keep_remote_releases}
              onChange={(e) =>
                setForm({ ...form, default_keep_remote_releases: Number(e.target.value) || 5 })
              }
              className="hex-input w-full font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2 border-t border-subtle pt-3">
          <button onClick={handleExportBackup} className="hex-btn-ghost">
            <Download className="h-3.5 w-3.5" />
            导出配置备份 JSON（脱敏）
          </button>
          <label className="hex-btn-ghost">
            <Upload className="h-3.5 w-3.5" />
            导入配置备份
            <input type="file" accept=".json" onChange={handleImportBackup} className="hidden" />
          </label>
        </div>
      </section>

      {/* 3. SSH, Terminal & Network Proxy */}
      <section className="surface-card rounded-lg border p-4 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-primary">
          <Terminal className="h-4 w-4 text-[var(--status-ok)]" />
          SSH、外部终端与网络代理
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-[11px] text-muted">SSH 连接超时（秒）</label>
            <input
              type="number"
              min={3}
              value={form.ssh_timeout_sec}
              onChange={(e) => setForm({ ...form, ssh_timeout_sec: Number(e.target.value) || 15 })}
              className="hex-input w-full font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted">SSH 心跳保活（秒）</label>
            <input
              type="number"
              min={5}
              value={form.ssh_keepalive_sec}
              onChange={(e) =>
                setForm({ ...form, ssh_keepalive_sec: Number(e.target.value) || 30 })
              }
              className="hex-input w-full font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted">首选外部终端</label>
            <select
              value={form.external_terminal}
              onChange={(e) => setForm({ ...form, external_terminal: e.target.value })}
              className="hex-input w-full"
            >
              <option value="auto">自动检测（推荐）</option>
              <option value="iterm">macOS iTerm2</option>
              <option value="warp">macOS Warp</option>
              <option value="terminal">macOS 系统终端</option>
              <option value="wt">Windows Terminal</option>
              <option value="custom">自定义启动命令</option>
            </select>
          </div>
          {form.external_terminal === "custom" && (
            <div className="sm:col-span-3">
              <label className="mb-1 block text-[11px] text-muted">
                自定义终端命令（支持 {"{ssh_cmd}"}、{"{host}"}、{"{port}"}、{"{user}"}）
              </label>
              <input
                value={form.external_terminal_cmd}
                onChange={(e) => setForm({ ...form, external_terminal_cmd: e.target.value })}
                placeholder="alacritty -e {ssh_cmd}"
                className="hex-input w-full font-mono"
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-subtle pt-3">
          <label className="flex items-center gap-1.5 text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={form.proxy_enabled}
              onChange={(e) => setForm({ ...form, proxy_enabled: e.target.checked })}
            />
            <Globe className="h-3.5 w-3.5 text-muted" />
            启用网络代理
          </label>
          <input
            disabled={!form.proxy_enabled}
            value={form.proxy_url}
            onChange={(e) => setForm({ ...form, proxy_url: e.target.value })}
            placeholder="http://127.0.0.1:7890"
            className="hex-input flex-1 font-mono"
          />
        </div>
      </section>

      {/* 4. Mobile & Remote API Reserved Gate */}
      <section className="surface-card rounded-lg border border-[var(--accent-border)] p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-accent">
            <Smartphone className="h-4 w-4" />
            远程与移动端接入（Flutter 手机端预留接口）
          </div>
          <label className="inline-flex items-center gap-2 text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={form.remote_api.enabled}
              onChange={(e) =>
                setForm({
                  ...form,
                  remote_api: {
                    ...form.remote_api,
                    enabled: e.target.checked,
                    bind_host: e.target.checked ? "0.0.0.0" : "127.0.0.1",
                  },
                })
              }
            />
            开启局域网 API 服务
          </label>
        </div>
        <p className="text-[11px] text-muted leading-relaxed">
          默认关闭（仅本机 127.0.0.1 随机端口访问）。开启后暴露标准{" "}
          <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[10px]">
            /api/v1/*
          </code>{" "}
          + SSE 日志流 + WebSocket 终端接口，需携带 Bearer Token 鉴权，后续 Flutter 手机端或外部脚本可直接配对接入。
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-[11px] text-muted">设备标识名</label>
            <input
              value={form.remote_api.device_name}
              onChange={(e) =>
                setForm({
                  ...form,
                  remote_api: { ...form.remote_api, device_name: e.target.value },
                })
              }
              className="hex-input w-full"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted">绑定地址</label>
            <input
              value={form.remote_api.bind_host}
              onChange={(e) =>
                setForm({
                  ...form,
                  remote_api: { ...form.remote_api, bind_host: e.target.value },
                })
              }
              className="hex-input w-full font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted">监听端口</label>
            <input
              type="number"
              value={form.remote_api.port}
              onChange={(e) =>
                setForm({
                  ...form,
                  remote_api: { ...form.remote_api, port: Number(e.target.value) || 19820 },
                })
              }
              className="hex-input w-full font-mono"
            />
          </div>
        </div>

        <div className="surface-code flex flex-wrap items-center gap-2 rounded-md border p-2.5 font-mono text-[11px]">
          <span className="text-muted">Bearer Token:</span>
          <span className="flex-1 truncate text-[var(--status-ok-text)]">
            {form.remote_api.token}
          </span>
          <button
            onClick={async () => {
              const ok = await copyToClipboard(form.remote_api.token);
              onToast(ok ? "已复制远程 API Token" : "复制失败", ok ? "ok" : "err");
            }}
            className="hex-btn-ghost px-2 py-1 text-[11px]"
          >
            <Copy className="h-3 w-3" /> 复制
          </button>
          <button
            onClick={async () => {
              const res = await api.rotateToken();
              setForm({
                ...form,
                remote_api: { ...form.remote_api, token: res.token },
              });
              onToast("已重置远程接入 Token");
            }}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--status-warn-border)] bg-[var(--status-warn-soft)] px-2 py-1 text-[11px] font-medium text-[var(--status-warn-text)] transition-opacity hover:opacity-90 cursor-pointer"
          >
            <RotateCw className="h-3 w-3" /> 重置
          </button>
        </div>

        {pairing && form.remote_api.enabled && (
          <div className="text-[11px] text-muted font-mono">
            推荐接入地址：{pairing.endpoints.join(" / ")} · 协议 v{pairing.protocol_version}
          </div>
        )}
      </section>

      {/* 5. Auto Update & About */}
      <section className="surface-card rounded-lg border p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-semibold text-primary">自动更新与关于</h3>
            <p className="mt-0.5 text-[11px] text-muted">
              当前版本{" "}
              <strong className="font-mono text-accent">
                v{engineInfo?.app_version || "0.3.1"}
              </strong>{" "}
              · 平台 {engineInfo?.platform || "desktop"} · 更新源 GitHub Releases (fz51/DeployDeck)
            </p>
          </div>
          <button
            disabled={checkingUpdate}
            onClick={handleCheckUpdate}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-medium text-accent transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
            立即检查更新
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-6 text-secondary">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.auto_check_updates}
              onChange={(e) => setForm({ ...form, auto_check_updates: e.target.checked })}
            />
            启动软件时自动检查新版本
          </label>
          <div className="flex items-center gap-2">
            <span className="text-muted">更新通道：</span>
            <select
              value={form.update_channel}
              onChange={(e) => setForm({ ...form, update_channel: e.target.value })}
              className="hex-input"
            >
              <option value="stable">稳定版 (Stable)</option>
              <option value="beta">预览版 (Beta)</option>
            </select>
          </div>
        </div>

        {updateInfo && updateInfo.available && (
          <div className="rounded-lg border border-[var(--status-ok-border)] bg-[var(--status-ok-soft)] p-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-[var(--status-ok-text)] flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" />
                发现新版本 v{updateInfo.version}
              </div>
              {updateInfo.body && (
                <div className="mt-1 text-secondary whitespace-pre-wrap">{updateInfo.body}</div>
              )}
            </div>
            <button
              disabled={installingUpdate}
              onClick={handleInstallUpdate}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--status-ok)] px-3.5 py-1.5 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {installingUpdate ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  下载安装中 {downloadProgress}
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" />
                  下载并重启更新
                </>
              )}
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
