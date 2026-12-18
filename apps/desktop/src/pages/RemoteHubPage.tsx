import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Columns2,
  CopyPlus,
  PanelLeftOpen,
  Plus,
  Radio,
  Server as ServerIcon,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import type { AppSettings, CommandSnippet, Server, SftpClipboard } from "../lib/types";
import type { ConfirmDialogOptions } from "../components/ConfirmDialog";
import { AssetsOverview } from "../components/remote/AssetsOverview";
import { HostSessionPane, type SessionLayout } from "../components/remote/HostSessionPane";
import { ResizableSplitter } from "../components/remote/ResizableSplitter";
import { ServerFormModal } from "../components/remote/ServerFormModal";
import {
  SessionTreeSidebar,
  type OpenSessionMode,
} from "../components/remote/SessionTreeSidebar";
import type {
  TerminalConnStatus,
  TerminalPaneHandle,
} from "../components/remote/TerminalPane";
import { HOST_COLOR_SWATCHES } from "../components/remote/terminalThemes";

interface Props {
  servers: Server[];
  settings: AppSettings | null;
  onRefreshAll: () => Promise<void>;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

interface SessionTab {
  tabId: string;
  serverId: string;
  initialLayout: SessionLayout;
  layoutOverride?: { layout: SessionLayout; seq: number };
  createdAt: number;
}

interface TabContextMenu {
  tab: SessionTab;
  x: number;
  y: number;
}

const LS_SIDEBAR_COLLAPSED = "dd_hexhub_sidebar_collapsed";
const LS_SIDEBAR_WIDTH = "dd_split_sidebar_w";
const LS_DUAL_TERM_RATIO = "dd_split_dual_term_ratio";
const LS_RECENT_SERVERS = "dd_hexhub_recent_servers";

const DEFAULT_SIDEBAR_WIDTH = 248;
const MIN_SIDEBAR_WIDTH = 180;
const MAX_SIDEBAR_WIDTH = 420;

const DEFAULT_DUAL_TERM_RATIO = 50;
const MIN_DUAL_TERM_RATIO = 25;
const MAX_DUAL_TERM_RATIO = 75;

const emptyServerForm = (defaultGroup = ""): Partial<Server> => ({
  id: "",
  name: "",
  host: "",
  port: 22,
  user: "root",
  auth_type: "key",
  key_path: "~/.ssh/id_ed25519",
  password: "",
  key_passphrase: "",
  use_sudo: true,
  jump_host_id: "",
  deploy_root: "/opt/apps",
  gateway_port: 80,
  run_user: "root",
  tags: [],
  notes: "",
  group: defaultGroup,
  favorite: false,
  color: HOST_COLOR_SWATCHES[0].hex,
});

function loadRecentServers(): string[] {
  try {
    const raw = localStorage.getItem(LS_RECENT_SERVERS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function loadClampedNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const num = Number(raw);
    if (Number.isFinite(num)) {
      return Math.min(max, Math.max(min, num));
    }
  } catch {
    // ignore
  }
  return fallback;
}

export const RemoteHubPage: React.FC<Props> = ({
  servers,
  settings,
  onRefreshAll,
  onConfirm,
  onToast,
}) => {
  // Collapsible & Resizable Left Session Tree Sidebar
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_SIDEBAR_COLLAPSED) === "1";
    } catch {
      return false;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState<number>(() =>
    Math.round(
      loadClampedNumber(
        LS_SIDEBAR_WIDTH,
        DEFAULT_SIDEBAR_WIDTH,
        MIN_SIDEBAR_WIDTH,
        MAX_SIDEBAR_WIDTH
      )
    )
  );

  // Multi-tab session state (supports concurrent duplicate tabs per host!)
  const [tabs, setTabs] = useState<SessionTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>("assets");
  const [tabStatuses, setTabStatuses] = useState<Record<string, TerminalConnStatus>>({});
  const [tabCtxMenu, setTabCtxMenu] = useState<TabContextMenu | null>(null);
  const tabCtxMenuRef = useRef<HTMLDivElement>(null);

  // Dual-Terminal Split View + Resizable Ratio
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [secondaryTabId, setSecondaryTabId] = useState<string | null>(null);
  const [dualTermRatio, setDualTermRatio] = useState<number>(() =>
    loadClampedNumber(
      LS_DUAL_TERM_RATIO,
      DEFAULT_DUAL_TERM_RATIO,
      MIN_DUAL_TERM_RATIO,
      MAX_DUAL_TERM_RATIO
    )
  );
  const splitContainerRef = useRef<HTMLDivElement>(null);

  // Command Broadcast Mode
  const [broadcastEnabled, setBroadcastEnabled] = useState(false);
  const [broadcastTabIds, setBroadcastTabIds] = useState<string[]>([]);
  const [broadcastPopoverOpen, setBroadcastPopoverOpen] = useState(false);
  const broadcastPopRef = useRef<HTMLDivElement>(null);

  // Shared Cross-Server & Same-Server SFTP Clipboard (multi-item + copy/cut!)
  const [sftpClipboard, setSftpClipboard] = useState<SftpClipboard | null>(null);
  // Per-server SFTP refresh counter (incremented when a cut operation removes items on a source server)
  const [sftpRefreshSeqByServer, setSftpRefreshSeqByServer] = useState<Record<string, number>>({});

  // Shared Command Snippets Library
  const [snippets, setSnippets] = useState<CommandSnippet[]>([]);
  const [loadingSnippets, setLoadingSnippets] = useState(false);

  // Recent Connections
  const [recentServerIds, setRecentServerIds] = useState<string[]>(loadRecentServers);

  // Add / Edit Server Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [modalEditMode, setModalEditMode] = useState(false);
  const [modalInitial, setModalInitial] = useState<Partial<Server>>(emptyServerForm());

  // Imperative registry of mounted TerminalPane handles (for Broadcast, Snippets & Resize fit)
  const termHandlesRef = useRef<Map<string, TerminalPaneHandle>>(new Map());

  const fitVisibleTerminals = useCallback(() => {
    requestAnimationFrame(() => {
      termHandlesRef.current.forEach((handle) => handle.fit());
    });
  }, []);

  const notifyServerSftpMutated = useCallback((serverId: string) => {
    setSftpRefreshSeqByServer((prev) => ({
      ...prev,
      [serverId]: (prev[serverId] || 0) + 1,
    }));
  }, []);

  const reloadSnippets = useCallback(async () => {
    setLoadingSnippets(true);
    try {
      const res = await api.listSnippets();
      setSnippets(res.snippets || []);
    } catch {
      // silent on initial load
    } finally {
      setLoadingSnippets(false);
    }
  }, []);

  useEffect(() => {
    void reloadSnippets();
  }, [reloadSnippets]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_SIDEBAR_COLLAPSED, sidebarCollapsed ? "1" : "0");
    } catch {
      // ignore
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_SIDEBAR_WIDTH, String(Math.round(sidebarWidth)));
    } catch {
      // ignore
    }
  }, [sidebarWidth]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_DUAL_TERM_RATIO, String(Math.round(dualTermRatio * 10) / 10));
    } catch {
      // ignore
    }
  }, [dualTermRatio]);

  // Close popovers on outside click / Escape
  useEffect(() => {
    if (!tabCtxMenu && !broadcastPopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (tabCtxMenu && tabCtxMenuRef.current && !tabCtxMenuRef.current.contains(e.target as Node)) {
        setTabCtxMenu(null);
      }
      if (
        broadcastPopoverOpen &&
        broadcastPopRef.current &&
        !broadcastPopRef.current.contains(e.target as Node)
      ) {
        setBroadcastPopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTabCtxMenu(null);
        setBroadcastPopoverOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [tabCtxMenu, broadcastPopoverOpen]);

  // Clean up broadcast / secondary pointers when tabs close
  useEffect(() => {
    const validIds = new Set(tabs.map((t) => t.tabId));
    setBroadcastTabIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
    if (secondaryTabId && !validIds.has(secondaryTabId)) {
      const fallback = tabs.find((t) => t.tabId !== activeTabId)?.tabId || null;
      setSecondaryTabId(fallback);
    }
    if (tabs.length === 0) {
      setSplitEnabled(false);
      setBroadcastEnabled(false);
    }
  }, [tabs, activeTabId, secondaryTabId]);

  const recordRecentServer = useCallback((serverId: string) => {
    setRecentServerIds((prev) => {
      const next = [serverId, ...prev.filter((id) => id !== serverId)].slice(0, 8);
      try {
        localStorage.setItem(LS_RECENT_SERVERS, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const serverById = useMemo(() => new Map(servers.map((s) => [s.id, s])), [servers]);

  const openCountByServerId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of tabs) {
      counts[t.serverId] = (counts[t.serverId] || 0) + 1;
    }
    return counts;
  }, [tabs]);

  // Compute readable label for each tab (appends #2, #3 when multiple tabs share one host)
  const tabLabels = useMemo(() => {
    const seen: Record<string, number> = {};
    const labels: Record<string, string> = {};
    for (const t of tabs) {
      const srv = serverById.get(t.serverId);
      const base = srv?.name || t.serverId;
      seen[t.serverId] = (seen[t.serverId] || 0) + 1;
      const total = openCountByServerId[t.serverId] || 1;
      labels[t.tabId] = total > 1 ? `${base} #${seen[t.serverId]}` : base;
    }
    return labels;
  }, [tabs, serverById, openCountByServerId]);

  const activeBroadcastTabIds = useMemo(() => {
    const validIds = new Set(tabs.map((t) => t.tabId));
    return broadcastTabIds.filter((id) => validIds.has(id));
  }, [tabs, broadcastTabIds]);

  const openSession = useCallback(
    (
      srv: Server,
      mode: OpenSessionMode = "split",
      forceNewTab = false,
      asSplitSecondary = false
    ) => {
      recordRecentServer(srv.id);
      const initialLayout: SessionLayout =
        mode === "dual-sftp" ? "dual-sftp" : mode === "terminal" ? "terminal" : "split-h";

      if (!forceNewTab && !asSplitSecondary) {
        const existing = tabs.find((t) => t.serverId === srv.id);
        if (existing) {
          if (mode === "dual-sftp" || mode === "terminal") {
            const nextLayout: SessionLayout = mode === "dual-sftp" ? "dual-sftp" : "terminal";
            setTabs((prev) =>
              prev.map((t) =>
                t.tabId === existing.tabId
                  ? {
                      ...t,
                      layoutOverride: {
                        layout: nextLayout,
                        seq: (t.layoutOverride?.seq || 0) + 1,
                      },
                    }
                  : t
              )
            );
          }
          setActiveTabId(existing.tabId);
          return;
        }
      }

      const tabId = `sess-${srv.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nextTab: SessionTab = {
        tabId,
        serverId: srv.id,
        initialLayout,
        createdAt: Date.now(),
      };
      setTabs((prev) => [...prev, nextTab]);
      if (broadcastEnabled) {
        setBroadcastTabIds((prev) => [...prev, tabId]);
      }

      if (asSplitSecondary) {
        setSplitEnabled(true);
        setSecondaryTabId(tabId);
      } else {
        setActiveTabId(tabId);
      }
    },
    [tabs, broadcastEnabled, recordRecentServer]
  );

  const closeTab = useCallback(
    (tabId: string) => {
      termHandlesRef.current.delete(tabId);
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.tabId === tabId);
        const next = prev.filter((t) => t.tabId !== tabId);
        if (activeTabId === tabId) {
          const replacement = next[Math.min(idx, next.length - 1)]?.tabId || "assets";
          setActiveTabId(replacement);
        }
        return next;
      });
    },
    [activeTabId]
  );

  const closeOtherTabs = (keepTabId: string) => {
    setTabs((prev) => prev.filter((t) => t.tabId === keepTabId));
    setActiveTabId(keepTabId);
    setSplitEnabled(false);
    setSecondaryTabId(null);
  };

  const closeAllTabs = () => {
    termHandlesRef.current.clear();
    setTabs([]);
    setActiveTabId("assets");
    setSplitEnabled(false);
    setSecondaryTabId(null);
    setBroadcastEnabled(false);
    setBroadcastTabIds([]);
  };

  const handleRegisterTerminalHandle = useCallback(
    (tabId: string, handle: TerminalPaneHandle | null) => {
      if (handle) {
        termHandlesRef.current.set(tabId, handle);
      } else {
        termHandlesRef.current.delete(tabId);
      }
    },
    []
  );

  const handleConnStatusChange = useCallback((tabId: string, status: TerminalConnStatus) => {
    setTabStatuses((prev) => (prev[tabId] === status ? prev : { ...prev, [tabId]: status }));
  }, []);

  // Command Broadcast: intercept user keystrokes from any participating terminal and fan out!
  const handleTerminalUserInput = useCallback(
    (sourceTabId: string, data: string): boolean => {
      if (!broadcastEnabled) return false;
      if (!activeBroadcastTabIds.includes(sourceTabId)) return false;
      let sent = 0;
      for (const tid of activeBroadcastTabIds) {
        const handle = termHandlesRef.current.get(tid);
        if (handle?.sendInput(data)) sent++;
      }
      return sent > 0;
    },
    [broadcastEnabled, activeBroadcastTabIds]
  );

  // Broadcast Snippet to all selected broadcast tabs (or all open tabs if broadcast off)
  const handleBroadcastSnippet = useCallback(
    (command: string, autoEnter: boolean) => {
      const targets =
        activeBroadcastTabIds.length > 0 ? activeBroadcastTabIds : tabs.map((t) => t.tabId);
      if (targets.length === 0) {
        onToast("暂无可广播的活跃终端会话", "err");
        return;
      }
      const payload = autoEnter ? `${command}\n` : command;
      let okCount = 0;
      for (const tid of targets) {
        if (termHandlesRef.current.get(tid)?.sendInput(payload)) {
          okCount++;
        }
      }
      if (okCount > 0) {
        onToast(`已广播发送命令到 ${okCount} 个终端`);
      } else {
        onToast("目标终端均未处于已连接状态", "err");
      }
    },
    [activeBroadcastTabIds, tabs, onToast]
  );

  const handleToggleSplit = () => {
    if (splitEnabled) {
      setSplitEnabled(false);
      return;
    }
    if (tabs.length === 0) {
      onToast("请先从左侧打开至少一个主机终端会话", "err");
      return;
    }
    if (activeTabId === "assets") {
      setActiveTabId(tabs[0].tabId);
    }
    const primary = activeTabId === "assets" ? tabs[0].tabId : activeTabId;
    const other = tabs.find((t) => t.tabId !== primary);
    setSecondaryTabId(other ? other.tabId : null);
    setSplitEnabled(true);
  };

  const handleToggleBroadcastMaster = (nextOn: boolean) => {
    if (nextOn) {
      if (tabs.length === 0) {
        onToast("请先打开至少一个终端会话再开启命令广播", "err");
        return;
      }
      if (activeBroadcastTabIds.length === 0) {
        setBroadcastTabIds(tabs.map((t) => t.tabId));
      }
      setBroadcastEnabled(true);
    } else {
      setBroadcastEnabled(false);
    }
  };

  const toggleTabInBroadcast = (tabId: string) => {
    setBroadcastTabIds((prev) =>
      prev.includes(tabId) ? prev.filter((id) => id !== tabId) : [...prev, tabId]
    );
  };

  // Server CRUD actions
  const openAddServerModal = (defaultGroup = "") => {
    setModalInitial(emptyServerForm(defaultGroup));
    setModalEditMode(false);
    setModalOpen(true);
  };

  const openEditServerModal = (srv: Server) => {
    setModalInitial({ ...srv, password: "", key_passphrase: "" });
    setModalEditMode(true);
    setModalOpen(true);
  };

  const openDuplicateServerModal = (srv: Server) => {
    setModalInitial({
      ...srv,
      id: "",
      name: `${srv.name} (副本)`,
      password: "",
      key_passphrase: "",
      has_password: false,
      has_passphrase: false,
    });
    setModalEditMode(false);
    setModalOpen(true);
  };

  const handleSaveServer = async (payload: Partial<Server>, isEdit: boolean) => {
    try {
      await api.saveServer(payload, isEdit);
      setModalOpen(false);
      await onRefreshAll();
      onToast(isEdit ? "主机配置已更新" : "已添加新主机");
    } catch (e: any) {
      onToast(e.message, "err");
      throw e;
    }
  };

  const handleToggleFavorite = async (srv: Server) => {
    try {
      await api.saveServer({ ...srv, favorite: !srv.favorite }, true);
      await onRefreshAll();
      onToast(!srv.favorite ? `已收藏「${srv.name}」` : `已取消收藏「${srv.name}」`);
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleDeleteServer = async (srv: Server) => {
    const ok = await onConfirm({
      title: "删除远程主机",
      message: `确认从主机池删除「${srv.name}」(${srv.host})？已打开的会话标签也将同步关闭。`,
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteServer(srv.id);
      setTabs((prev) => {
        const next = prev.filter((t) => t.serverId !== srv.id);
        if (prev.some((t) => t.tabId === activeTabId && t.serverId === srv.id)) {
          setActiveTabId(next[next.length - 1]?.tabId || "assets");
        }
        return next;
      });
      await onRefreshAll();
      onToast("主机已删除");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const activeTabObj = tabs.find((t) => t.tabId === activeTabId) || null;
  const effectiveSecondaryTabId =
    splitEnabled && secondaryTabId && secondaryTabId !== activeTabId ? secondaryTabId : null;
  const isSplitPairVisible =
    splitEnabled && activeTabId !== "assets" && Boolean(effectiveSecondaryTabId);

  const openTabCtxMenu = (e: React.MouseEvent, tab: SessionTab) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, window.innerWidth - 190);
    const y = Math.min(e.clientY, window.innerHeight - 210);
    setTabCtxMenu({ tab, x: Math.max(8, x), y: Math.max(8, y) });
  };

  return (
    <div className="surface-app flex flex-1 min-w-0 min-h-0 overflow-hidden">
      {/* Collapsible & Resizable HexHub Left Session Tree Sidebar */}
      {!sidebarCollapsed && (
        <>
          <SessionTreeSidebar
            servers={servers}
            width={sidebarWidth}
            activeTabServerId={activeTabObj?.serverId || null}
            openCountByServerId={openCountByServerId}
            onCollapse={() => setSidebarCollapsed(true)}
            onOpenSession={(srv, mode, forceNew) => openSession(srv, mode, forceNew)}
            onAddServer={(grp) => openAddServerModal(grp || "")}
            onEditServer={openEditServerModal}
            onDuplicateConfig={openDuplicateServerModal}
            onToggleFavorite={(srv) => void handleToggleFavorite(srv)}
            onDeleteServer={(srv) => void handleDeleteServer(srv)}
          />
          <ResizableSplitter
            orientation="horizontal"
            data-testid="splitter-sidebar"
            title="拖动调整主机会话树宽度，双击重置为 248px"
            onDragStart={() => sidebarWidth}
            onDragDelta={(deltaPx, startW) => {
              const next = Math.min(
                MAX_SIDEBAR_WIDTH,
                Math.max(MIN_SIDEBAR_WIDTH, Math.round(startW + deltaPx))
              );
              setSidebarWidth(next);
            }}
            onDragEnd={fitVisibleTerminals}
            onDoubleClickReset={() => {
              setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
              fitVisibleTerminals();
            }}
          />
        </>
      )}

      {/* Main Workbench Area */}
      <div className="flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Browser-Style Top Multi-Tab Bar (38px) */}
        <div className="surface-tabbar flex h-[38px] shrink-0 items-end justify-between gap-2 border-b border-subtle px-2 select-none">
          {/* Left: Expand Sidebar + Permanent Assets Tab + Session Tabs */}
          <div className="flex h-full flex-1 items-end gap-1 min-w-0 overflow-x-auto pt-1">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                title="展开主机会话树"
                className="hex-btn-icon mb-1 p-1.5 shrink-0"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}

            {/* Permanent Assets Overview Tab */}
            <button
              type="button"
              onClick={() => setActiveTabId("assets")}
              className={`relative inline-flex h-[32px] shrink-0 items-center gap-1.5 rounded-t-[7px] border-x border-t px-3 text-[12px] transition cursor-pointer ${
                activeTabId === "assets"
                  ? "border-subtle bg-[var(--bg-app)] font-medium text-primary"
                  : "border-transparent text-muted hover:bg-[var(--bg-hover)] hover:text-primary"
              }`}
            >
              {activeTabId === "assets" && (
                <span className="absolute inset-x-0 top-0 h-[2px] rounded-t-[7px] bg-[var(--accent)]" />
              )}
              <ServerIcon className="h-3.5 w-3.5 text-accent" />
              <span>资产总览</span>
              <span className="font-mono text-[10px] text-muted">{servers.length}</span>
            </button>

            {/* Concurrent Host Session Tabs */}
            {tabs.map((tab) => {
              const srv = serverById.get(tab.serverId);
              if (!srv) return null;
              const isPrimary = activeTabId === tab.tabId;
              const isSecondary = effectiveSecondaryTabId === tab.tabId && activeTabId !== "assets";
              const status = tabStatuses[tab.tabId] || "connecting";
              const isBroadcasted = broadcastEnabled && activeBroadcastTabIds.includes(tab.tabId);
              const color = srv.color?.trim() || "#4f6ef7";

              return (
                <div
                  key={tab.tabId}
                  onClick={() => {
                    if (isSecondary) {
                      setSecondaryTabId(activeTabId === "assets" ? null : activeTabId);
                    }
                    setActiveTabId(tab.tabId);
                  }}
                  onContextMenu={(e) => openTabCtxMenu(e, tab)}
                  title={`${srv.name} (${srv.user}@${srv.host}:${srv.port}) — 右键查看更多操作`}
                  className={`group relative inline-flex h-[32px] max-w-[190px] shrink-0 items-center gap-1.5 rounded-t-[7px] border-x border-t px-2.5 text-[12px] transition cursor-pointer ${
                    isPrimary
                      ? "border-subtle bg-[var(--bg-panel)] font-medium text-primary"
                      : isSecondary
                      ? "border-[var(--accent-border)] bg-[var(--accent-soft)] font-medium text-primary"
                      : "border-transparent text-muted hover:bg-[var(--bg-hover)] hover:text-primary"
                  }`}
                >
                  {isPrimary && (
                    <span className="absolute inset-x-0 top-0 h-[2px] rounded-t-[7px] bg-[var(--accent)]" />
                  )}
                  {isSecondary && (
                    <span className="absolute inset-x-0 top-0 h-[2px] rounded-t-[7px] bg-[var(--status-info)]" />
                  )}

                  {/* Host color dot */}
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  {/* Live connection state dot */}
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      status === "connected"
                        ? "bg-[var(--status-ok)]"
                        : status === "connecting"
                        ? "bg-[var(--status-info)] animate-pulse"
                        : "bg-[var(--status-err)]"
                    }`}
                  />

                  <span className="truncate">{tabLabels[tab.tabId]}</span>

                  {isBroadcasted && (
                    <Radio
                      className="h-3 w-3 shrink-0 text-[var(--status-warn)]"
                      aria-label="参与命令广播"
                    />
                  )}
                  {isSecondary && (
                    <span className="shrink-0 whitespace-nowrap rounded bg-[var(--accent-soft)] px-1 text-[9px] text-accent">
                      右屏
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.tabId);
                    }}
                    title="关闭会话标签"
                    className="hex-btn-icon ml-0.5 p-0.5 opacity-60 group-hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Right Controls: Multi-Terminal Split View + Command Broadcast + Quick Add */}
          <div className="flex items-center gap-1.5 pb-1 shrink-0">
            {/* Dual-Terminal Split View Toggle */}
            <button
              type="button"
              onClick={handleToggleSplit}
              title="双终端并排分屏（同时查看并操作两个会话）"
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                splitEnabled
                  ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-accent"
                  : "border-subtle bg-[var(--bg-panel)] text-secondary hover:bg-[var(--bg-hover)] hover:text-primary"
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              <span>双终端分屏</span>
            </button>

            {/* Command Broadcast Mode Toggle & Target Selector Popover */}
            <div ref={broadcastPopRef} className="relative">
              <button
                type="button"
                onClick={() => setBroadcastPopoverOpen((v) => !v)}
                title="命令广播模式（同步输入到多个终端）"
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                  broadcastEnabled
                    ? "border-[var(--status-warn-border)] bg-[var(--status-warn-soft)] text-[var(--status-warn-text)]"
                    : "border-subtle bg-[var(--bg-panel)] text-secondary hover:bg-[var(--bg-hover)] hover:text-primary"
                }`}
              >
                <Radio className={`h-3.5 w-3.5 ${broadcastEnabled ? "animate-pulse" : ""}`} />
                <span>
                  命令广播
                  {broadcastEnabled ? ` (${activeBroadcastTabIds.length})` : ""}
                </span>
              </button>

              {broadcastPopoverOpen && (
                <div className="surface-popover absolute right-0 top-full z-40 mt-1.5 w-72 rounded-lg border p-3 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between border-b border-subtle pb-2">
                    <div>
                      <div className="text-[12px] font-semibold text-primary">命令广播模式</div>
                      <div className="text-[10.5px] text-muted">
                        输入将同步发送至所有勾选终端
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleBroadcastMaster(!broadcastEnabled)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                        broadcastEnabled
                          ? "bg-[var(--status-warn)] text-black"
                          : "bg-[var(--accent)] text-white"
                      }`}
                    >
                      {broadcastEnabled ? "已开启" : "开启"}
                    </button>
                  </div>

                  {tabs.length === 0 ? (
                    <div className="py-4 text-center text-[11px] text-muted">
                      暂无已打开的终端标签
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between text-[10.5px] text-muted">
                        <span>选择参与广播的终端 ({activeBroadcastTabIds.length}/{tabs.length})</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setBroadcastTabIds(tabs.map((t) => t.tabId))}
                            className="text-accent hover:underline cursor-pointer"
                          >
                            全选
                          </button>
                          <button
                            type="button"
                            onClick={() => setBroadcastTabIds([])}
                            className="text-muted hover:text-primary cursor-pointer"
                          >
                            清空
                          </button>
                        </div>
                      </div>

                      <div className="max-h-48 overflow-y-auto space-y-1">
                        {tabs.map((t) => {
                          const srv = serverById.get(t.serverId);
                          if (!srv) return null;
                          const checked = activeBroadcastTabIds.includes(t.tabId);
                          const st = tabStatuses[t.tabId] || "connecting";
                          return (
                            <label
                              key={t.tabId}
                              className={`flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 cursor-pointer ${
                                checked
                                  ? "border-[var(--status-warn-border)] bg-[var(--status-warn-soft)]"
                                  : "border-subtle hover:bg-[var(--bg-hover)]"
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleTabInBroadcast(t.tabId)}
                                />
                                <span
                                  className="h-2 w-2 rounded-full shrink-0"
                                  style={{ backgroundColor: srv.color || "#4f6ef7" }}
                                />
                                <span className="truncate text-[11.5px] text-primary">
                                  {tabLabels[t.tabId]}
                                </span>
                              </div>
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  st === "connected"
                                    ? "bg-[var(--status-ok)]"
                                    : st === "connecting"
                                    ? "bg-[var(--status-info)]"
                                    : "bg-[var(--status-err)]"
                                }`}
                              />
                            </label>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => openAddServerModal()}
                title="新建主机连接"
                className="hex-btn-primary px-2 py-1 text-[11px]"
              >
                <Plus className="h-3.5 w-3.5" />
                新建主机
              </button>
            )}
          </div>
        </div>

        {/* High-Visibility Broadcast Warning Banner */}
        {broadcastEnabled && activeTabId !== "assets" && (
          <div className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--status-warn-border)] bg-[var(--status-warn-soft)] px-3 text-[11px] text-[var(--status-warn-text)]">
            <div className="flex items-center gap-2 min-w-0">
              <Radio className="h-3.5 w-3.5 shrink-0 animate-pulse" />
              <span className="font-semibold shrink-0">
                命令广播已激活（{activeBroadcastTabIds.length} 个终端同步接收输入）
              </span>
              <span className="hidden md:inline truncate opacity-85">
                {activeBroadcastTabIds.map((id) => tabLabels[id]).filter(Boolean).join(" · ")}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setBroadcastPopoverOpen(true)}
                className="underline hover:opacity-80 cursor-pointer"
              >
                调整目标
              </button>
              <button
                type="button"
                onClick={() => setBroadcastEnabled(false)}
                className="rounded bg-[var(--status-warn)] px-2 py-0.5 text-[10.5px] font-semibold text-black hover:opacity-90 cursor-pointer"
              >
                停止广播
              </button>
            </div>
          </div>
        )}

        {/* Tab 0: HexHub Assets Overview */}
        <div
          className={
            activeTabId === "assets"
              ? "flex flex-1 flex-col min-h-0 min-w-0 overflow-hidden"
              : "hidden"
          }
        >
          <AssetsOverview
            servers={servers}
            settings={settings}
            recentServerIds={recentServerIds}
            openCountByServerId={openCountByServerId}
            onOpenSession={(srv, mode, forceNew) => openSession(srv, mode, forceNew)}
            onAddServer={(grp) => openAddServerModal(grp || "")}
            onEditServer={openEditServerModal}
            onToggleFavorite={(srv) => void handleToggleFavorite(srv)}
            onDeleteServer={(srv) => void handleDeleteServer(srv)}
            onToast={onToast}
          />
        </div>

        {/* Live Mounted Multi-Tab Host Sessions (stable DOM keys prevent WS reconnects on tab/split switch!) */}
        <div
          ref={splitContainerRef}
          className={
            activeTabId === "assets"
              ? "hidden"
              : "flex flex-1 min-h-0 min-w-0 overflow-hidden"
          }
        >
          {tabs.map((tab) => {
            const srv = serverById.get(tab.serverId);
            if (!srv) return null;
            const isPrimary = activeTabId === tab.tabId;
            const isSecondary = effectiveSecondaryTabId === tab.tabId;
            const isVisible = activeTabId !== "assets" && (isPrimary || isSecondary);

            return (
              <div
                key={tab.tabId}
                style={
                  splitEnabled && isVisible && isPrimary
                    ? { width: `${dualTermRatio}%`, flexShrink: 0, flexGrow: 0 }
                    : undefined
                }
                className={
                  !isVisible
                    ? "hidden"
                    : splitEnabled
                    ? isPrimary
                      ? "order-1 flex flex-col min-h-0 min-w-0 overflow-hidden"
                      : "order-3 flex flex-1 flex-col min-h-0 min-w-0 overflow-hidden"
                    : "flex flex-1 flex-col min-h-0 min-w-0 overflow-hidden"
                }
              >
                {/* Split View Pane Header */}
                {splitEnabled && isVisible && (
                  <div className="surface-tabbar flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-subtle px-2.5 text-[11px]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: srv.color || "#4f6ef7" }}
                      />
                      <span className="font-semibold text-primary truncate">
                        {isPrimary ? "左侧主屏" : "右侧分屏"}：{tabLabels[tab.tabId]}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {isSecondary && (
                        <>
                          <select
                            value={tab.tabId}
                            onChange={(e) => setSecondaryTabId(e.target.value)}
                            className="hex-input !h-5 !py-0 !pl-1.5 !pr-6 text-[10.5px]"
                          >
                            {tabs
                              .filter((t) => t.tabId !== activeTabId)
                              .map((t) => (
                                <option key={t.tabId} value={t.tabId}>
                                  {tabLabels[t.tabId]}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              const prevPrimary = activeTabId;
                              setActiveTabId(tab.tabId);
                              setSecondaryTabId(prevPrimary);
                            }}
                            title="左右互换分屏"
                            className="hex-btn-icon p-0.5"
                          >
                            <ArrowLeftRight className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setSplitEnabled(false)}
                            title="退出双终端分屏"
                            className="hex-btn-icon p-0.5"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                <HostSessionPane
                  tabId={tab.tabId}
                  server={srv}
                  allServers={servers}
                  visible={isVisible}
                  compact={isSplitPairVisible}
                  initialLayout={tab.initialLayout}
                  layoutOverride={tab.layoutOverride}
                  settings={settings}
                  snippets={snippets}
                  loadingSnippets={loadingSnippets}
                  onReloadSnippets={reloadSnippets}
                  clipboard={sftpClipboard}
                  onSetClipboard={setSftpClipboard}
                  onClearClipboard={() => setSftpClipboard(null)}
                  sftpRefreshSeq={sftpRefreshSeqByServer[tab.serverId] || 0}
                  onNotifyServerSftpMutated={notifyServerSftpMutated}
                  broadcastEnabled={broadcastEnabled}
                  isBroadcastMember={activeBroadcastTabIds.includes(tab.tabId)}
                  broadcastTargetCount={
                    broadcastEnabled ? activeBroadcastTabIds.length : tabs.length > 1 ? tabs.length : 0
                  }
                  onTerminalUserInput={handleTerminalUserInput}
                  onBroadcastSnippet={handleBroadcastSnippet}
                  onRegisterTerminalHandle={handleRegisterTerminalHandle}
                  onConnStatusChange={handleConnStatusChange}
                  onConfirm={onConfirm}
                  onToast={onToast}
                />
              </div>
            );
          })}

          {/* Draggable Dual-Terminal Split Seam (order-2 between order-1 primary and order-3 secondary/placeholder) */}
          {splitEnabled && activeTabId !== "assets" && (
            <ResizableSplitter
              orientation="horizontal"
              className="order-2"
              data-testid="splitter-dual-terminal"
              title="拖动调整双终端左右比例，双击重置为 50%"
              onDragStart={() => dualTermRatio}
              onDragDelta={(deltaPx, startRatio) => {
                const totalW = splitContainerRef.current?.getBoundingClientRect().width || 0;
                if (totalW <= 0) return;
                const next = Math.min(
                  MAX_DUAL_TERM_RATIO,
                  Math.max(MIN_DUAL_TERM_RATIO, startRatio + (deltaPx / totalW) * 100)
                );
                setDualTermRatio(next);
              }}
              onDragEnd={fitVisibleTerminals}
              onDoubleClickReset={() => {
                setDualTermRatio(DEFAULT_DUAL_TERM_RATIO);
                fitVisibleTerminals();
              }}
            />
          )}

          {/* Split View Placeholder Right Slot (when splitEnabled is ON with only 1 open tab) */}
          {splitEnabled && activeTabId !== "assets" && !effectiveSecondaryTabId && (
            <div className="order-3 surface-panel flex flex-1 flex-col items-center justify-center p-6 text-center space-y-3 min-w-0">
              <Columns2 className="h-8 w-8 text-accent opacity-70" />
              <div className="space-y-1">
                <div className="text-[13px] font-semibold text-primary">选择右侧分屏终端</div>
                <div className="text-[11.5px] text-muted">
                  复制当前主机新会话，或选择任意主机在右侧并排打开
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {activeTabObj && serverById.get(activeTabObj.serverId) && (
                  <button
                    type="button"
                    onClick={() => {
                      const curSrv = serverById.get(activeTabObj.serverId);
                      if (curSrv) openSession(curSrv, "terminal", true, true);
                    }}
                    className="hex-btn-primary"
                  >
                    <CopyPlus className="h-3.5 w-3.5" />
                    复制当前主机到右屏
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSplitEnabled(false)}
                  className="hex-btn-ghost"
                >
                  退出分屏
                </button>
              </div>
              {servers.length > 0 && (
                <div className="w-full max-w-sm pt-2">
                  <div className="mb-1.5 text-[10.5px] text-muted">快速打开主机到右侧分屏</div>
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {servers.slice(0, 8).map((srv) => (
                      <button
                        key={srv.id}
                        type="button"
                        onClick={() => openSession(srv, "terminal", true, true)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-subtle bg-[var(--bg-card)] px-2.5 py-1 text-[11px] text-primary hover:border-[var(--accent-border)] cursor-pointer"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: srv.color || "#4f6ef7" }}
                        />
                        {srv.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Tab Right-Click Context Menu */}
      {tabCtxMenu && (
        <div
          ref={tabCtxMenuRef}
          style={{ left: tabCtxMenu.x, top: tabCtxMenu.y }}
          className="hex-context-menu fixed z-[60] !min-w-[176px]"
        >
          <button
            type="button"
            onClick={() => {
              const srv = serverById.get(tabCtxMenu.tab.serverId);
              if (srv) openSession(srv, "split", true);
              setTabCtxMenu(null);
            }}
            className="hex-menu-item"
          >
            <CopyPlus className="h-3.5 w-3.5 text-accent" />
            <span>复制会话标签</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = tabCtxMenu.tab.tabId;
              if (target === activeTabId) {
                handleToggleSplit();
              } else {
                setSecondaryTabId(target);
                setSplitEnabled(true);
              }
              setTabCtxMenu(null);
            }}
            className="hex-menu-item"
          >
            <Columns2 className="h-3.5 w-3.5 text-[var(--status-info-text)]" />
            <span>设为右侧分屏</span>
          </button>
          <button
            type="button"
            onClick={() => {
              toggleTabInBroadcast(tabCtxMenu.tab.tabId);
              if (!broadcastEnabled) setBroadcastEnabled(true);
              setTabCtxMenu(null);
            }}
            className="hex-menu-item"
          >
            <Radio className="h-3.5 w-3.5 text-[var(--status-warn)]" />
            <span>
              {activeBroadcastTabIds.includes(tabCtxMenu.tab.tabId)
                ? "移出命令广播"
                : "加入命令广播"}
            </span>
          </button>
          <div className="hex-menu-sep" />
          <button
            type="button"
            onClick={() => {
              closeOtherTabs(tabCtxMenu.tab.tabId);
              setTabCtxMenu(null);
            }}
            className="hex-menu-item"
          >
            <span>关闭其他标签</span>
          </button>
          <button
            type="button"
            onClick={() => {
              closeAllTabs();
              setTabCtxMenu(null);
            }}
            className="hex-menu-item hex-menu-item-danger"
          >
            <span>关闭全部标签</span>
          </button>
        </div>
      )}

      {/* Enhanced HexHub Server Add / Edit Modal */}
      <ServerFormModal
        open={modalOpen}
        isEditMode={modalEditMode}
        initialServer={modalInitial}
        existingServers={servers}
        onClose={() => setModalOpen(false)}
        onSave={handleSaveServer}
      />
    </div>
  );
};
