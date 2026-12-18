import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  BookMarked,
  Columns2,
  Cpu,
  Eraser,
  ExternalLink,
  HardDrive,
  Network,
  Radio,
  RefreshCw,
  Rows2,
  Terminal as TermIcon,
} from "lucide-react";
import { api, openExternalTerminal } from "../../lib/api";
import type {
  AppSettings,
  CommandSnippet,
  Server,
  ServerMetrics,
  SftpClipboard,
} from "../../lib/types";
import type { ConfirmDialogOptions } from "../ConfirmDialog";
import { ResizableSplitter } from "./ResizableSplitter";
import { SftpExplorer } from "./SftpExplorer";
import { SnippetsDrawer } from "./SnippetsDrawer";
import {
  TerminalPane,
  type TerminalConnStatus,
  type TerminalPaneHandle,
} from "./TerminalPane";
import { TunnelsPanel } from "./TunnelsPanel";

export type SessionLayout = "split-h" | "split-v" | "terminal" | "dual-sftp";
type RightDrawerTab = "none" | "snippets" | "tunnels";

const LS_SFTP_WIDTH = "dd_split_sftp_w";
const LS_SFTP_HEIGHT = "dd_split_sftp_h";
const LS_DRAWER_WIDTH = "dd_split_drawer_w";

const DEFAULT_SFTP_WIDTH = 400;
const MIN_SFTP_WIDTH = 260;
const MAX_SFTP_WIDTH = 760;

const DEFAULT_SFTP_HEIGHT = 280;
const MIN_SFTP_HEIGHT = 160;
const MAX_SFTP_HEIGHT = 560;

const DEFAULT_DRAWER_WIDTH = 300;
const MIN_DRAWER_WIDTH = 240;
const MAX_DRAWER_WIDTH = 460;

function loadClampedNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return Math.min(max, Math.max(min, Math.round(n)));
    }
  } catch {
    // ignore
  }
  return fallback;
}

function saveNumber(key: string, val: number): void {
  try {
    localStorage.setItem(key, String(Math.round(val)));
  } catch {
    // ignore
  }
}

interface Props {
  tabId: string;
  server: Server;
  allServers: Server[];
  visible: boolean;
  compact?: boolean;
  initialLayout?: SessionLayout;
  layoutOverride?: { layout: SessionLayout; seq: number };
  settings: AppSettings | null;
  snippets: CommandSnippet[];
  loadingSnippets: boolean;
  onReloadSnippets: () => Promise<void>;
  clipboard: SftpClipboard | null;
  onSetClipboard: (clip: SftpClipboard) => void;
  onClearClipboard: () => void;
  sftpRefreshSeq: number;
  onNotifyServerSftpMutated: (serverId: string) => void;
  broadcastEnabled: boolean;
  isBroadcastMember: boolean;
  broadcastTargetCount: number;
  onTerminalUserInput: (tabId: string, data: string) => boolean;
  onBroadcastSnippet: (cmd: string, autoEnter: boolean) => void;
  onRegisterTerminalHandle: (tabId: string, handle: TerminalPaneHandle | null) => void;
  onConnStatusChange: (tabId: string, status: TerminalConnStatus) => void;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

function metricBarColor(percent: number): string {
  if (percent >= 90) return "var(--status-err)";
  if (percent >= 75) return "var(--status-warn)";
  return "var(--accent)";
}

function formatMemPair(usedMb: number, totalMb: number): string {
  if (totalMb >= 1024) {
    return `${(usedMb / 1024).toFixed(1)}/${(totalMb / 1024).toFixed(1)}G`;
  }
  return `${Math.round(usedMb)}/${Math.round(totalMb)}M`;
}

function formatNetRate(kbps?: number): string {
  const val = Number(kbps || 0);
  if (val >= 1024) return `${(val / 1024).toFixed(1)} MB/s`;
  return `${val.toFixed(1)} KB/s`;
}

export const HostSessionPane: React.FC<Props> = ({
  tabId,
  server,
  allServers,
  visible,
  compact = false,
  initialLayout = "split-h",
  layoutOverride,
  settings,
  snippets,
  loadingSnippets,
  onReloadSnippets,
  clipboard,
  onSetClipboard,
  onClearClipboard,
  sftpRefreshSeq,
  onNotifyServerSftpMutated,
  broadcastEnabled,
  isBroadcastMember,
  broadcastTargetCount,
  onTerminalUserInput,
  onBroadcastSnippet,
  onRegisterTerminalHandle,
  onConnStatusChange,
  onConfirm,
  onToast,
}) => {
  const termRef = useRef<TerminalPaneHandle | null>(null);
  const sftpWrapRef = useRef<HTMLDivElement>(null);

  const [connStatus, setConnStatus] = useState<TerminalConnStatus>("connecting");
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [layout, setLayout] = useState<SessionLayout>(initialLayout);
  const [showMetrics, setShowMetrics] = useState(true);
  const [rightDrawer, setRightDrawer] = useState<RightDrawerTab>("none");

  // Draggable splitter sizes (persisted in localStorage)
  const [sftpWidth, setSftpWidth] = useState<number>(() =>
    loadClampedNumber(LS_SFTP_WIDTH, DEFAULT_SFTP_WIDTH, MIN_SFTP_WIDTH, MAX_SFTP_WIDTH)
  );
  const [sftpHeight, setSftpHeight] = useState<number>(() =>
    loadClampedNumber(LS_SFTP_HEIGHT, DEFAULT_SFTP_HEIGHT, MIN_SFTP_HEIGHT, MAX_SFTP_HEIGHT)
  );
  const [drawerWidth, setDrawerWidth] = useState<number>(() =>
    loadClampedNumber(LS_DRAWER_WIDTH, DEFAULT_DRAWER_WIDTH, MIN_DRAWER_WIDTH, MAX_DRAWER_WIDTH)
  );

  const [metrics, setMetrics] = useState<ServerMetrics | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  // Sync terminal handle to parent registry for Command Broadcast & Snippets
  const setTermHandle = useCallback(
    (handle: TerminalPaneHandle | null) => {
      termRef.current = handle;
      onRegisterTerminalHandle(tabId, handle);
    },
    [tabId, onRegisterTerminalHandle]
  );

  // Persist splitter dimensions
  useEffect(() => {
    saveNumber(LS_SFTP_WIDTH, sftpWidth);
  }, [sftpWidth]);

  useEffect(() => {
    saveNumber(LS_SFTP_HEIGHT, sftpHeight);
  }, [sftpHeight]);

  useEffect(() => {
    saveNumber(LS_DRAWER_WIDTH, drawerWidth);
  }, [drawerWidth]);

  // Respond to explicit external layout requests (e.g. "打开 SFTP" on an existing tab)
  useEffect(() => {
    if (layoutOverride) {
      setLayout(layoutOverride.layout);
    }
  }, [layoutOverride?.seq]);

  // Refit terminal whenever layout / drawer / metrics strip / split mode changes
  useEffect(() => {
    if (!visible || layout === "dual-sftp") return;
    const t = setTimeout(() => {
      termRef.current?.fit();
    }, 70);
    return () => clearTimeout(t);
  }, [visible, layout, rightDrawer, showMetrics, compact]);

  const loadMetrics = useCallback(async () => {
    setLoadingMetrics(true);
    try {
      const m = await api.getServerMetrics(server.id);
      setMetrics(m);
    } catch {
      // silent telemetry failure
    } finally {
      setLoadingMetrics(false);
    }
  }, [server.id]);

  // Initial telemetry load + periodic refresh while visible & metrics strip shown
  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics]);

  useEffect(() => {
    if (!visible || !showMetrics) return;
    const timer = setInterval(() => {
      void loadMetrics();
    }, 20000);
    return () => clearInterval(timer);
  }, [visible, showMetrics, loadMetrics]);

  const handleStatusChange = useCallback(
    (st: TerminalConnStatus) => {
      setConnStatus(st);
      onConnStatusChange(tabId, st);
    },
    [tabId, onConnStatusChange]
  );

  const handleUserInput = useCallback(
    (data: string) => onTerminalUserInput(tabId, data),
    [tabId, onTerminalUserInput]
  );

  const sendSnippetToCurrent = (command: string, autoEnter: boolean) => {
    const payload = autoEnter ? `${command}\n` : command;
    const ok = termRef.current?.sendInput(payload);
    if (!ok) {
      onToast("当前终端未连接，请先点击重连", "err");
      return;
    }
    if (layout === "dual-sftp") {
      setLayout("split-h");
    }
    termRef.current?.focus();
  };

  // Locate directory in active SSH terminal (`cd '<dir>'`)
  const handleCdToTerminal = useCallback(
    (dirPath: string) => {
      const cleanPath = dirPath.trim() || ".";
      const escaped = `'${cleanPath.replace(/'/g, `'\\''`)}'`;
      const ok = termRef.current?.sendInput(`cd ${escaped}\n`);
      if (!ok) {
        onToast("当前终端未连接，请先点击重连后再定位目录", "err");
        return;
      }
      if (layout === "dual-sftp") {
        setLayout("split-h");
      }
      termRef.current?.focus();
      onToast(`已定位终端至：${cleanPath}`);
    },
    [layout, onToast]
  );

  const handleOpenExternal = async () => {
    try {
      await openExternalTerminal({
        host: server.host,
        port: server.port,
        user: server.user,
        key_path: server.key_path,
        terminal_pref: settings?.external_terminal,
        custom_cmd: settings?.external_terminal_cmd,
      });
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const toggleDrawer = (target: RightDrawerTab) => {
    setRightDrawer((cur) => (cur === target ? "none" : target));
  };

  const effectiveLayout: SessionLayout = layout;
  const terminalVisible = visible && effectiveLayout !== "dual-sftp";
  const showSftp = effectiveLayout !== "terminal";

  return (
    <div className="flex flex-1 flex-col min-h-0 min-w-0 overflow-hidden">
      {/* Compact HexHub Session Toolbar (36px) — Theme follows global Dark/Light automatically */}
      <div className="surface-panel flex min-h-[36px] flex-wrap items-center justify-between gap-2 border-b border-subtle px-3 py-1 text-[11.5px]">
        {/* Left: Connection Pill */}
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              connStatus === "connected"
                ? "bg-[var(--status-ok)]"
                : connStatus === "connecting"
                ? "bg-[var(--status-info)] animate-pulse"
                : "bg-[var(--status-err)]"
            }`}
          />
          <span className="truncate font-mono text-[11.5px] font-medium text-primary">
            {server.user}@{server.host}:{server.port}
          </span>
          {broadcastEnabled && isBroadcastMember && (
            <span className="hex-badge-warn shrink-0 py-0 text-[9.5px]">
              <Radio className="h-2.5 w-2.5" />
              广播中
            </span>
          )}
        </div>

        {/* Right: Layout Switcher + Utility Toggles (no per-terminal theme picker) */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* 4-Mode Layout Switcher */}
          <div className="inline-flex items-center rounded-md border border-subtle bg-[var(--bg-elevated)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setLayout("split-h")}
              title="终端 + SFTP 左右分屏"
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition cursor-pointer ${
                effectiveLayout === "split-h"
                  ? "bg-[var(--accent)] text-white font-medium"
                  : "text-muted hover:text-primary"
              }`}
            >
              <Columns2 className="h-3 w-3" />
              {!compact && <span>左右</span>}
            </button>
            <button
              type="button"
              onClick={() => setLayout("split-v")}
              title="终端 + SFTP 上下分屏"
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition cursor-pointer ${
                effectiveLayout === "split-v"
                  ? "bg-[var(--accent)] text-white font-medium"
                  : "text-muted hover:text-primary"
              }`}
            >
              <Rows2 className="h-3 w-3" />
              {!compact && <span>上下</span>}
            </button>
            <button
              type="button"
              onClick={() => setLayout("terminal")}
              title="全屏终端"
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition cursor-pointer ${
                effectiveLayout === "terminal"
                  ? "bg-[var(--accent)] text-white font-medium"
                  : "text-muted hover:text-primary"
              }`}
            >
              <TermIcon className="h-3 w-3" />
              {!compact && <span>终端</span>}
            </button>
            <button
              type="button"
              onClick={() => setLayout("dual-sftp")}
              title="本地 ↔ 远端 双栏 SFTP 文件管理器"
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition cursor-pointer ${
                effectiveLayout === "dual-sftp"
                  ? "bg-[var(--accent)] text-white font-medium"
                  : "text-muted hover:text-primary"
              }`}
            >
              <ArrowLeftRight className="h-3 w-3" />
              {!compact && <span>双栏 SFTP</span>}
            </button>
          </div>

          <span className="h-3.5 w-px bg-[var(--border-subtle)]" />

          {/* Right Drawer & Session Toggles */}
          <button
            type="button"
            onClick={() => setShowMetrics((v) => !v)}
            title="显示/隐藏实时监控条"
            className={`hex-btn-ghost px-2 py-1 text-[11px] ${
              showMetrics ? "!border-[var(--accent-border)] !bg-[var(--accent-soft)] !text-accent" : ""
            }`}
          >
            <Activity className="h-3 w-3" />
            {!compact && <span className="hidden xl:inline">监控</span>}
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer("snippets")}
            title="命令片段库"
            className={`hex-btn-ghost px-2 py-1 text-[11px] ${
              rightDrawer === "snippets"
                ? "!border-[var(--accent-border)] !bg-[var(--accent-soft)] !text-accent"
                : ""
            }`}
          >
            <BookMarked className="h-3 w-3" />
            {!compact && <span className="hidden lg:inline">命令库</span>}
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer("tunnels")}
            title="SSH 端口转发隧道"
            className={`hex-btn-ghost px-2 py-1 text-[11px] ${
              rightDrawer === "tunnels"
                ? "!border-[var(--accent-border)] !bg-[var(--accent-soft)] !text-accent"
                : ""
            }`}
          >
            <Network className="h-3 w-3" />
            {!compact && <span className="hidden lg:inline">隧道</span>}
          </button>

          <span className="h-3.5 w-px bg-[var(--border-subtle)]" />

          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            title="清空终端屏幕"
            className="hex-btn-icon p-1.5"
          >
            <Eraser className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setReconnectSeq((n) => n + 1)}
            title="重新连接 SSH 终端"
            className="hex-btn-icon p-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleOpenExternal()}
            title="在系统外部终端打开"
            className="hex-btn-icon p-1.5"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* HexHub Compact Live Resource Telemetry Strip (28px) */}
      {showMetrics && (
        <div className="surface-panel flex min-h-[28px] items-center justify-between gap-3 border-b border-subtle px-3 py-1 text-[10.5px] font-mono overflow-x-auto">
          {metrics && metrics.online ? (
            <div className="flex items-center gap-3.5 shrink-0">
              {/* CPU */}
              <div className="flex items-center gap-1.5">
                <Cpu className="h-3 w-3 text-accent shrink-0" />
                <span className="text-muted">CPU</span>
                <span className="font-semibold text-primary w-8">
                  {metrics.cpu_percent.toFixed(0)}%
                </span>
                <div className="h-1 w-10 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(2, metrics.cpu_percent))}%`,
                      backgroundColor: metricBarColor(metrics.cpu_percent),
                    }}
                  />
                </div>
              </div>

              {/* RAM */}
              <div className="flex items-center gap-1.5">
                <span className="text-muted">RAM</span>
                <span className="font-semibold text-primary">
                  {metrics.mem_percent.toFixed(0)}%
                </span>
                <span className="text-muted">
                  ({formatMemPair(metrics.mem_used_mb, metrics.mem_total_mb)})
                </span>
                <div className="h-1 w-10 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(2, metrics.mem_percent))}%`,
                      backgroundColor: metricBarColor(metrics.mem_percent),
                    }}
                  />
                </div>
              </div>

              {/* Disk */}
              <div className="flex items-center gap-1.5">
                <HardDrive className="h-3 w-3 text-[var(--status-ok-text)] shrink-0" />
                <span className="font-semibold text-primary">
                  {metrics.disk_percent.toFixed(0)}%
                </span>
                <div className="h-1 w-9 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(2, metrics.disk_percent))}%`,
                      backgroundColor: metricBarColor(metrics.disk_percent),
                    }}
                  />
                </div>
              </div>

              {/* Load */}
              <span className="text-secondary">
                <span className="text-muted">Load </span>
                {metrics.load_1.toFixed(2)}
              </span>

              {/* Net RX / TX */}
              <span className="inline-flex items-center gap-1.5 text-secondary">
                <span className="inline-flex items-center gap-0.5 text-[var(--status-ok-text)]">
                  <ArrowDown className="h-2.5 w-2.5" />
                  {formatNetRate(metrics.net_rx_kbps)}
                </span>
                <span className="inline-flex items-center gap-0.5 text-[var(--status-info-text)]">
                  <ArrowUp className="h-2.5 w-2.5" />
                  {formatNetRate(metrics.net_tx_kbps)}
                </span>
              </span>

              {/* OS / Uptime */}
              {(metrics.os_name || metrics.uptime) && (
                <span className="hidden xl:inline text-muted truncate max-w-[260px]">
                  {[metrics.os_name, metrics.uptime].filter(Boolean).join(" · ")}
                </span>
              )}
            </div>
          ) : (
            <div className="text-[11px] text-muted">
              {loadingMetrics ? "正在采集实时主机指标..." : "暂未获取到主机资源指标"}
            </div>
          )}

          <button
            type="button"
            onClick={() => void loadMetrics()}
            disabled={loadingMetrics}
            title="立即刷新实时资源监控"
            className="hex-btn-icon p-0.5 shrink-0"
          >
            <RefreshCw
              className={`h-3 w-3 ${loadingMetrics ? "animate-spin text-accent" : ""}`}
            />
          </button>
        </div>
      )}

      {/* Main Session Body + Optional Right Utility Drawer */}
      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
        {/* Terminal + SFTP Split Area */}
        <div
          className={`flex flex-1 min-h-0 min-w-0 overflow-hidden ${
            effectiveLayout === "split-v" ? "flex-col" : "flex-row"
          }`}
        >
          {/* Persistent xterm.js Terminal (kept mounted via CSS hidden in dual-sftp mode!) */}
          <div
            className={
              effectiveLayout === "dual-sftp"
                ? "hidden"
                : "flex flex-1 min-h-0 min-w-0"
            }
          >
            <TerminalPane
              ref={setTermHandle}
              server={server}
              visible={terminalVisible}
              reconnectSeq={reconnectSeq}
              broadcastHighlighted={broadcastEnabled && isBroadcastMember}
              onStatusChange={handleStatusChange}
              onUserInput={handleUserInput}
              onToast={onToast}
            />
          </div>

          {/* Draggable Splitter: Terminal ↔ SFTP (Horizontal in split-h, Vertical in split-v) */}
          {effectiveLayout === "split-h" && (
            <ResizableSplitter
              orientation="horizontal"
              data-testid="splitter-term-sftp-h"
              title="拖动调整终端与 SFTP 宽度，双击重置为 400px"
              onDragStart={() =>
                sftpWrapRef.current?.getBoundingClientRect().width || sftpWidth
              }
              onDragDelta={(deltaPx, startW) => {
                const next = Math.min(
                  MAX_SFTP_WIDTH,
                  Math.max(MIN_SFTP_WIDTH, Math.round(startW - deltaPx))
                );
                setSftpWidth(next);
              }}
              onDragEnd={() => {
                requestAnimationFrame(() => termRef.current?.fit());
              }}
              onDoubleClickReset={() => {
                setSftpWidth(DEFAULT_SFTP_WIDTH);
                requestAnimationFrame(() => termRef.current?.fit());
              }}
            />
          )}

          {effectiveLayout === "split-v" && (
            <ResizableSplitter
              orientation="vertical"
              data-testid="splitter-term-sftp-v"
              title="拖动调整终端与 SFTP 高度，双击重置为 280px"
              onDragStart={() =>
                sftpWrapRef.current?.getBoundingClientRect().height || sftpHeight
              }
              onDragDelta={(deltaPx, startH) => {
                const next = Math.min(
                  MAX_SFTP_HEIGHT,
                  Math.max(MIN_SFTP_HEIGHT, Math.round(startH - deltaPx))
                );
                setSftpHeight(next);
              }}
              onDragEnd={() => {
                requestAnimationFrame(() => termRef.current?.fit());
              }}
              onDoubleClickReset={() => {
                setSftpHeight(DEFAULT_SFTP_HEIGHT);
                requestAnimationFrame(() => termRef.current?.fit());
              }}
            />
          )}

          {/* SFTP Explorer (Single Remote or Local <-> Remote Dual-Pane) */}
          {showSftp && (
            <div
              ref={sftpWrapRef}
              data-testid="sftp-pane-wrapper"
              style={
                effectiveLayout === "split-h"
                  ? { width: sftpWidth, maxWidth: "calc(100% - 140px)" }
                  : effectiveLayout === "split-v"
                  ? { height: sftpHeight, maxHeight: "calc(100% - 120px)" }
                  : undefined
              }
              className={
                effectiveLayout === "dual-sftp"
                  ? "flex flex-1 min-h-0 min-w-0"
                  : effectiveLayout === "split-v"
                  ? "flex shrink-0 min-w-0 min-h-0"
                  : "flex shrink-0 min-h-0 min-w-0"
              }
            >
              <SftpExplorer
                server={server}
                dualPane={effectiveLayout === "dual-sftp"}
                clipboard={clipboard}
                onSetClipboard={onSetClipboard}
                onClearClipboard={onClearClipboard}
                externalRefreshSeq={sftpRefreshSeq}
                onNotifyServerMutated={onNotifyServerSftpMutated}
                onCdToTerminal={handleCdToTerminal}
                onConfirm={onConfirm}
                onToast={onToast}
              />
            </div>
          )}
        </div>

        {/* Draggable Splitter + Collapsible Right Utility Drawers */}
        {rightDrawer !== "none" && (
          <ResizableSplitter
            orientation="horizontal"
            data-testid="splitter-right-drawer"
            title="拖动调整右侧工具抽屉宽度，双击重置为 300px"
            onDragStart={() => drawerWidth}
            onDragDelta={(deltaPx, startW) => {
              const next = Math.min(
                MAX_DRAWER_WIDTH,
                Math.max(MIN_DRAWER_WIDTH, Math.round(startW - deltaPx))
              );
              setDrawerWidth(next);
            }}
            onDragEnd={() => {
              requestAnimationFrame(() => termRef.current?.fit());
            }}
            onDoubleClickReset={() => {
              setDrawerWidth(DEFAULT_DRAWER_WIDTH);
              requestAnimationFrame(() => termRef.current?.fit());
            }}
          />
        )}

        {rightDrawer === "snippets" && (
          <SnippetsDrawer
            snippets={snippets}
            width={drawerWidth}
            loading={loadingSnippets}
            broadcastTargetCount={broadcastTargetCount}
            onReload={onReloadSnippets}
            onSendCurrent={sendSnippetToCurrent}
            onBroadcast={onBroadcastSnippet}
            onClose={() => setRightDrawer("none")}
            onConfirm={onConfirm}
            onToast={onToast}
          />
        )}

        {rightDrawer === "tunnels" && (
          <TunnelsPanel
            server={server}
            allServers={allServers}
            width={drawerWidth}
            onClose={() => setRightDrawer("none")}
            onToast={onToast}
          />
        )}
      </div>
    </div>
  );
};
