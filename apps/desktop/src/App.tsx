import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  Archive,
  Command,
  Layers,
  LayoutDashboard,
  Loader2,
  Rocket,
  Server as ServerIcon,
  Settings,
  ShieldAlert,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  api,
  checkDesktopUpdate,
  initEngineConnection,
  isTauriEnv,
  type UpdateCheckStatus,
} from "./lib/api";
import type {
  AppSettings,
  Environment,
  HistoryEntry,
  Server,
  Service,
  TaskSummary,
  Workflow,
  Workspace,
} from "./lib/types";
import { DashboardPage } from "./pages/DashboardPage";
import { DeployPage } from "./pages/DeployPage";
import { ServersPage } from "./pages/ServersPage";
import { AssetsPage } from "./pages/AssetsPage";
import { WorkspacesPage } from "./pages/WorkspacesPage";
import { ExtensionsPage } from "./pages/ExtensionsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TaskDrawer } from "./components/TaskDrawer";
import { TerminalModal } from "./components/TerminalModal";
import { CommandPalette } from "./components/CommandPalette";
import { ConfirmDialog, type ConfirmDialogOptions } from "./components/ConfirmDialog";

type NavKey =
  | "dashboard"
  | "deploy"
  | "servers"
  | "assets"
  | "workspaces"
  | "extensions"
  | "settings";

const NAV_ITEMS: Array<{ key: NavKey; label: string; icon: React.ComponentType<any> }> = [
  { key: "dashboard", label: "概览大盘", icon: LayoutDashboard },
  { key: "deploy", label: "发布中心", icon: Rocket },
  { key: "servers", label: "服务器管家", icon: ServerIcon },
  { key: "assets", label: "版本与包资产", icon: Archive },
  { key: "workspaces", label: "空间与环境", icon: Layers },
  { key: "extensions", label: "扩展箱", icon: Wrench },
  { key: "settings", label: "软件设置", icon: Settings },
];

export default function App() {
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState("0.1.1");

  const [activeTab, setActiveTab] = useState<NavKey>("dashboard");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWsId, setActiveWsId] = useState<string>(
    () => localStorage.getItem("dd_active_ws") || ""
  );
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [activeEnvId, setActiveEnvId] = useState<string>(
    () => localStorage.getItem("dd_active_env") || ""
  );
  const [services, setServices] = useState<Service[]>([]);
  const [servers, setServers] = useState<Server[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);

  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [terminalServer, setTerminalServer] = useState<Server | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: "ok" | "err" } | null>(null);
  const [updateBanner, setUpdateBanner] = useState<UpdateCheckStatus | null>(null);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    options: ConfirmDialogOptions | null;
  }>({ open: false, options: null });
  const confirmResolverRef = useRef<((ok: boolean) => void) | null>(null);

  const askConfirm = useCallback((options: ConfirmDialogOptions): Promise<boolean> => {
    return new Promise((resolve) => {
      confirmResolverRef.current = resolve;
      setConfirmState({ open: true, options });
    });
  }, []);

  const settleConfirm = useCallback((ok: boolean) => {
    setConfirmState({ open: false, options: null });
    const fn = confirmResolverRef.current;
    confirmResolverRef.current = null;
    fn?.(ok);
  }, []);

  const showToast = useCallback((msg: string, type: "ok" | "err" = "ok") => {
    setToast({ msg, type });
    setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 3600);
  }, []);

  const applyTheme = useCallback((theme: string) => {
    const html = document.documentElement;
    if (theme === "light") {
      html.classList.remove("dark");
      html.classList.add("light");
    } else if (theme === "system") {
      const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      html.classList.toggle("dark", dark);
      html.classList.toggle("light", !dark);
    } else {
      html.classList.remove("light");
      html.classList.add("dark");
    }
  }, []);

  const loadWorkspaceScoped = useCallback(async (wsId: string) => {
    const [envRes, svcRes, wfRes, taskRes] = await Promise.all([
      api.listEnvironments(wsId),
      api.listServices(wsId),
      api.listWorkflows(wsId),
      api.listTasks(wsId),
    ]);
    const envs = envRes.environments || [];
    setEnvironments(envs);
    setServices(svcRes.services || []);
    setWorkflows(wfRes.workflows || []);
    setTasks(taskRes.tasks || []);
    setHistory(taskRes.history || []);

    setActiveEnvId((prev) => {
      if (envs.some((e) => e.id === prev)) return prev;
      const first = envs[0]?.id || "";
      localStorage.setItem("dd_active_env", first);
      return first;
    });
  }, []);

  const refreshAll = useCallback(async () => {
    const [wsRes, srvRes, setRes] = await Promise.all([
      api.listWorkspaces(),
      api.listServers(),
      api.getSettings(),
    ]);
    const wsList = wsRes.workspaces || [];
    setWorkspaces(wsList);
    setServers(srvRes.servers || []);
    setSettings(setRes);
    applyTheme(setRes.theme);

    let targetWs = activeWsId;
    if (!wsList.some((w) => w.id === targetWs)) {
      targetWs = wsList[0]?.id || "";
      setActiveWsId(targetWs);
      localStorage.setItem("dd_active_ws", targetWs);
    }
    if (targetWs) {
      await loadWorkspaceScoped(targetWs);
    } else {
      setEnvironments([]);
      setServices([]);
      setWorkflows([]);
      const taskRes = await api.listTasks();
      setTasks(taskRes.tasks || []);
      setHistory(taskRes.history || []);
    }
  }, [activeWsId, applyTheme, loadWorkspaceScoped]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const info = await initEngineConnection();
        if (!mounted) return;
        setAppVersion(info.app_version);
        await refreshAll();
        if (mounted) setReady(true);

        // 自动静默检查软件更新
        const s = await api.getSettings();
        if (s.auto_check_updates && isTauriEnv()) {
          checkDesktopUpdate()
            .then((u) => {
              if (mounted && u.available) setUpdateBanner(u);
            })
            .catch(() => {});
        }
      } catch (e: any) {
        if (mounted) setInitError(e?.message || String(e));
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    localStorage.setItem("dd_active_ws", activeWsId);
    if (activeWsId) {
      loadWorkspaceScoped(activeWsId).catch(() => {});
    }
  }, [activeWsId, ready, loadWorkspaceScoped]);

  useEffect(() => {
    if (activeEnvId) {
      localStorage.setItem("dd_active_env", activeEnvId);
    }
  }, [activeEnvId]);

  // Cmd/Ctrl + K 全局快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === "Escape") {
        setPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 托盘“检查更新”事件监听
  useEffect(() => {
    if (!isTauriEnv()) return;
    let unlisten: (() => void) | undefined;
    listen("tray-check-update", () => {
      setActiveTab("settings");
      checkDesktopUpdate()
        .then((u) => {
          if (u.available) {
            setUpdateBanner(u);
            showToast(`发现新版本 v${u.version}`);
          } else {
            showToast(`当前已是最新版本 v${u.currentVersion}`);
          }
        })
        .catch((e) => showToast(`检查更新失败: ${e}`, "err"));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [showToast]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWsId) || null,
    [workspaces, activeWsId]
  );
  const activeEnvironment = useMemo(
    () => environments.find((e) => e.id === activeEnvId) || null,
    [environments, activeEnvId]
  );
  const runningCount = useMemo(
    () => tasks.filter((t) => t.status === "running").length,
    [tasks]
  );

  if (initError) {
    return (
      <div className="flex h-screen items-center justify-center p-6">
        <div className="surface-card max-w-md rounded-xl border border-rose-500/40 p-6 text-center space-y-3">
          <div className="text-base font-semibold text-rose-400">无法连接到 DeployDeck 内核引擎</div>
          <div className="text-xs text-muted font-mono">{initError}</div>
          <button
            onClick={() => window.location.reload()}
            className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
          >
            重试连接
          </button>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="flex h-screen items-center justify-center gap-2.5 text-sm text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
        正在启动 发布台 · DeployDeck 高性能内核...
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      {/* Sidebar */}
      <aside className="surface-panel flex w-56 shrink-0 flex-col border-r">
        <div className="flex items-center gap-2.5 border-b border-slate-800/80 px-4 py-3.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-500 to-indigo-600 text-white shadow-md">
            <Rocket className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-sm tracking-tight">发布台</div>
            <div className="font-mono text-[10px] text-muted">DeployDeck v{appVersion}</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-2.5 overflow-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                onClick={() => setActiveTab(item.key)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-xs font-medium transition cursor-pointer ${
                  active
                    ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                    : "text-muted hover:bg-slate-800/50 hover:text-slate-100 border border-transparent"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {item.key === "deploy" && runningCount > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-sky-500 px-1 text-[10px] text-white">
                    {runningCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Running Task Indicator */}
        <div className="border-t border-slate-800/80 p-3 text-[11px] space-y-2">
          {runningCount > 0 && (
            <button
              onClick={() => {
                const running = tasks.find((t) => t.status === "running");
                if (running) setActiveTaskId(running.id);
              }}
              className="flex w-full items-center gap-2 rounded-lg bg-sky-500/15 px-2.5 py-2 text-sky-300 hover:bg-sky-500/25 cursor-pointer"
            >
              <Activity className="h-3.5 w-3.5 animate-pulse" />
              <span className="truncate">有 {runningCount} 个任务执行中...</span>
            </button>
          )}
          <button
            onClick={() => setPaletteOpen(true)}
            className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 px-2.5 py-1.5 text-muted hover:text-slate-200 cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <Command className="h-3 w-3" /> 快捷命令
            </span>
            <kbd className="font-mono text-[10px]">⌘K</kbd>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
        {/* Top Context Bar: Workspace + Environment Isolation */}
        <header className="surface-panel flex items-center justify-between gap-3 border-b px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-muted">空间</span>
              <select
                value={activeWsId}
                onChange={(e) => setActiveWsId(e.target.value)}
                className="rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1 text-xs font-medium outline-none focus:border-sky-500"
              >
                {workspaces.length === 0 && <option value="">（暂无空间）</option>}
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>

            {environments.length > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-muted">/ 环境</span>
                <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/60 p-0.5">
                  {environments.map((env) => {
                    const selected = env.id === activeEnvId;
                    return (
                      <button
                        key={env.id}
                        onClick={() => setActiveEnvId(env.id)}
                        className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                          selected
                            ? "bg-slate-800 text-white shadow-xs"
                            : "text-muted hover:text-slate-200"
                        }`}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: env.color }}
                        />
                        {env.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {activeEnvironment?.protected && (
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-300">
                <ShieldAlert className="h-3 w-3" />
                生产隔离保护中
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {updateBanner?.available && (
              <button
                onClick={() => setActiveTab("settings")}
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-3 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/30 cursor-pointer"
              >
                <Sparkles className="h-3 w-3" />
                新版本 v{updateBanner.version} 可用
              </button>
            )}
            {tasks[0] && (
              <button
                onClick={() => setActiveTaskId(tasks[0].id)}
                className="rounded-lg border border-slate-700/80 px-2.5 py-1 text-xs text-muted hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
              >
                最近任务日志
              </button>
            )}
          </div>
        </header>

        {/* Page Viewport */}
        <main className="flex-1 overflow-auto p-5">
          {activeTab === "dashboard" && (
            <DashboardPage
              workspace={activeWorkspace}
              environment={activeEnvironment}
              workspaces={workspaces}
              services={services}
              servers={servers}
              tasks={tasks}
              history={history}
              onRefreshAll={refreshAll}
              onNavigate={(t) => setActiveTab(t as NavKey)}
              onOpenTask={setActiveTaskId}
              onOpenTerminal={setTerminalServer}
              onToast={showToast}
            />
          )}
          {activeTab === "deploy" && (
            <DeployPage
              workspace={activeWorkspace}
              environment={activeEnvironment}
              services={services}
              servers={servers}
              workflows={workflows}
              onRefreshAll={refreshAll}
              onOpenTask={setActiveTaskId}
              onNavigate={(t) => setActiveTab(t as NavKey)}
              onConfirm={askConfirm}
              onToast={showToast}
            />
          )}
          {activeTab === "servers" && (
            <ServersPage
              workspace={activeWorkspace}
              environment={activeEnvironment}
              services={services}
              servers={servers}
              settings={settings}
              onRefreshAll={refreshAll}
              onOpenTask={setActiveTaskId}
              onOpenTerminal={setTerminalServer}
              onConfirm={askConfirm}
              onToast={showToast}
            />
          )}
          {activeTab === "assets" && (
            <AssetsPage
              workspace={activeWorkspace}
              environment={activeEnvironment}
              services={services}
              servers={servers}
              onOpenTask={setActiveTaskId}
              onConfirm={askConfirm}
              onToast={showToast}
            />
          )}
          {activeTab === "workspaces" && (
            <WorkspacesPage
              workspace={activeWorkspace}
              workspaces={workspaces}
              environments={environments}
              services={services}
              servers={servers}
              onSelectWorkspace={(id) => setActiveWsId(id)}
              onRefreshAll={refreshAll}
              onConfirm={askConfirm}
              onToast={showToast}
            />
          )}
          {activeTab === "extensions" && <ExtensionsPage onToast={showToast} />}
          {activeTab === "settings" && (
            <SettingsPage
              settings={settings}
              onSettingsChanged={(next) => {
                setSettings(next);
                applyTheme(next.theme);
              }}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      {/* Overlays */}
      <TaskDrawer
        taskId={activeTaskId}
        onClose={() => setActiveTaskId(null)}
        onTaskFinished={() => {
          if (activeWsId) loadWorkspaceScoped(activeWsId).catch(() => {});
        }}
        onOpenToolchainCheck={() => setActiveTab("settings")}
      />

      <TerminalModal
        server={terminalServer}
        settings={settings}
        onClose={() => setTerminalServer(null)}
        onToast={showToast}
      />

      <ConfirmDialog
        open={confirmState.open}
        options={confirmState.options}
        onConfirm={() => settleConfirm(true)}
        onCancel={() => settleConfirm(false)}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        workspaces={workspaces}
        environments={environments}
        onNavigate={(tab) => setActiveTab(tab as NavKey)}
        onSelectWorkspace={(id) => setActiveWsId(id)}
        onSelectEnv={(id) => setActiveEnvId(id)}
        onCheckUpdate={() => setActiveTab("settings")}
      />

      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-2xl ${
            toast.type === "err"
              ? "border-rose-500/50 bg-rose-950/90 text-rose-200"
              : "border-emerald-500/50 bg-slate-900/95 text-emerald-300"
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
