import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  Command,
  Layers,
  Loader2,
  Moon,
  Rocket,
  ScrollText,
  Settings,
  Sun,
  Terminal,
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
import { SpacesPage } from "./pages/SpacesPage";
import { RemoteHubPage } from "./pages/RemoteHubPage";
import { ToolkitPage } from "./pages/ToolkitPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TaskDrawer } from "./components/TaskDrawer";
import { CommandPalette } from "./components/CommandPalette";
import { ConfirmDialog, type ConfirmDialogOptions } from "./components/ConfirmDialog";

type MainSection = "spaces" | "remote" | "toolkit" | "settings";

const RAIL_ITEMS: Array<{
  key: MainSection;
  label: string;
  title: string;
  icon: React.ComponentType<any>;
}> = [
  {
    key: "spaces",
    label: "发布空间",
    title: "发布空间与步骤编排中心",
    icon: Layers,
  },
  {
    key: "remote",
    label: "远程连接",
    title: "多标签 SSH 终端与 SFTP 文件浏览",
    icon: Terminal,
  },
  {
    key: "toolkit",
    label: "工具集",
    title: "本地局域网文件互传与开发运维小工具",
    icon: Wrench,
  },
];

export default function App() {
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState("0.3.1");

  const [section, setSection] = useState<MainSection>("spaces");
  const [enteredWorkspace, setEnteredWorkspace] = useState(false);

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
  const [isDark, setIsDark] = useState(true);

  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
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
    let dark = true;
    if (theme === "light") {
      html.classList.remove("dark");
      html.classList.add("light");
      dark = false;
    } else if (theme === "system") {
      dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      html.classList.toggle("dark", dark);
      html.classList.toggle("light", !dark);
    } else {
      html.classList.remove("light");
      html.classList.add("dark");
      dark = true;
    }
    setIsDark(dark);
    window.dispatchEvent(
      new CustomEvent("dd-theme-changed", { detail: { theme: dark ? "dark" : "light" } })
    );
  }, []);

  const handleThemeChange = useCallback(
    async (nextTheme: string) => {
      applyTheme(nextTheme);
      setSettings((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, theme: nextTheme };
        api.updateSettings(updated).catch(() => {
          // non-blocking
        });
        return updated;
      });
    },
    [applyTheme]
  );

  const toggleQuickTheme = () => {
    handleThemeChange(isDark ? "light" : "dark");
  };

  // Follow OS color scheme changes live when global theme is set to "system"
  useEffect(() => {
    if (settings?.theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [settings?.theme, applyTheme]);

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

  // Global Cmd/Ctrl + K shortcut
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

  // Tray update event
  useEffect(() => {
    if (!isTauriEnv()) return;
    let unlisten: (() => void) | undefined;
    listen("tray-check-update", () => {
      setSection("settings");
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
  const runningTasks = useMemo(
    () => tasks.filter((t) => t.status === "running"),
    [tasks]
  );

  const handleEnterWorkspace = useCallback((wsId: string) => {
    setActiveWsId(wsId);
    setEnteredWorkspace(true);
    setSection("spaces");
  }, []);

  if (initError) {
    return (
      <div className="surface-app flex h-screen items-center justify-center p-6">
        <div className="surface-card max-w-md rounded-xl border border-[var(--status-err-border)] p-6 text-center space-y-3">
          <div className="text-sm font-semibold text-[var(--status-err-text)]">
            无法连接到 DeployDeck 内核引擎
          </div>
          <div className="text-xs text-muted font-mono break-all">{initError}</div>
          <button
            onClick={() => window.location.reload()}
            className="hex-btn-primary px-4 py-1.5"
          >
            重试连接
          </button>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="surface-app flex h-screen items-center justify-center gap-2.5 text-xs text-muted">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
        正在启动 发布台 · DeployDeck v{appVersion}...
      </div>
    );
  }

  return (
    <div className="surface-app flex h-screen w-screen overflow-hidden">
      {/* HexHub-Style Ultra-Sleek Narrow Left Icon Rail (60px) */}
      <aside className="surface-rail flex w-[60px] shrink-0 flex-col items-center border-r py-3 select-none">
        {/* Brand Emblem */}
        <button
          title={`发布台 · DeployDeck v${appVersion}`}
          onClick={() => {
            setSection("spaces");
            setEnteredWorkspace(false);
          }}
          className="mb-3.5 flex h-[34px] w-[34px] items-center justify-center rounded-[10px] bg-gradient-to-br from-[#4f6ef7] to-[#3b82f6] text-white shadow-sm transition-opacity hover:opacity-90 cursor-pointer"
        >
          <Rocket className="h-[17px] w-[17px]" />
        </button>

        {/* Primary Menu Icons */}
        <nav className="flex flex-1 flex-col items-center gap-1 w-full px-1.5">
          {RAIL_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.key;
            return (
              <button
                key={item.key}
                title={item.title}
                onClick={() => {
                  if (item.key === "spaces" && section === "spaces" && enteredWorkspace) {
                    setEnteredWorkspace(false);
                  } else {
                    setSection(item.key);
                  }
                }}
                className={`relative flex w-full flex-col items-center justify-center gap-1 rounded-[8px] py-2 text-[10px] font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--bg-active)] text-[var(--accent-text)]"
                    : "text-muted hover-surface"
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-r bg-[var(--accent)]" />
                )}
                <Icon className="h-[17px] w-[17px]" strokeWidth={active ? 2.1 : 1.75} />
                <span className="leading-none tracking-tight">{item.label}</span>
                {item.key === "spaces" && runningTasks.length > 0 && (
                  <span className="absolute right-1.5 top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[9px] font-bold text-white">
                    {runningTasks.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Utility Actions */}
        <div className="flex flex-col items-center gap-1 w-full px-1.5 pt-2.5 border-t border-subtle">
          {runningTasks.length > 0 ? (
            <button
              title={`有 ${runningTasks.length} 个任务执行中，点击查看实时日志`}
              onClick={() => setActiveTaskId(runningTasks[0].id)}
              className="flex w-full flex-col items-center gap-0.5 rounded-[8px] bg-[var(--accent-soft)] py-1.5 text-[10px] font-medium text-[var(--accent-text)] transition-opacity hover:opacity-90 cursor-pointer"
            >
              <Activity className="h-3.5 w-3.5 animate-pulse" />
              <span className="leading-none">执行中</span>
            </button>
          ) : tasks[0] ? (
            <button
              title="查看最近一次发布日志"
              onClick={() => setActiveTaskId(tasks[0].id)}
              className="hex-btn-icon h-8 w-8"
            >
              <ScrollText className="h-[15px] w-[15px]" />
            </button>
          ) : null}

          <button
            title="快捷命令面板 (⌘K)"
            onClick={() => setPaletteOpen(true)}
            className="hex-btn-icon h-8 w-8"
          >
            <Command className="h-[15px] w-[15px]" />
          </button>

          <button
            title={isDark ? "切换浅色模式 (Daylight)" : "切换深色模式 (Obsidian)"}
            onClick={toggleQuickTheme}
            className="hex-btn-icon h-8 w-8"
          >
            {isDark ? (
              <Sun className="h-[15px] w-[15px]" />
            ) : (
              <Moon className="h-[15px] w-[15px]" />
            )}
          </button>

          <button
            title="软件设置与自动更新"
            onClick={() => setSection("settings")}
            className={`relative flex w-full flex-col items-center justify-center gap-1 rounded-[8px] py-2 text-[10px] font-medium transition-colors cursor-pointer ${
              section === "settings"
                ? "bg-[var(--bg-active)] text-[var(--accent-text)]"
                : "text-muted hover-surface"
            }`}
          >
            {section === "settings" && (
              <span className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-r bg-[var(--accent)]" />
            )}
            <Settings className="h-[16px] w-[16px]" strokeWidth={section === "settings" ? 2.1 : 1.75} />
            <span className="leading-none">设置</span>
            {updateBanner?.available && (
              <span
                title={`发现新版本 v${updateBanner.version}`}
                className="absolute right-2 top-1.5 h-2 w-2 rounded-full bg-[var(--status-ok)] ring-2 ring-[var(--bg-rail)]"
              />
            )}
          </button>

          <div
            title={`v${appVersion}`}
            className="max-w-full truncate px-1 pt-0.5 font-mono text-[9px] text-muted opacity-65"
          >
            v{appVersion}
          </div>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <main className="surface-app relative flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Section 1: 发布空间 -> 发布中心 */}
        <div
          className={
            section === "spaces"
              ? "flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden"
              : "hidden"
          }
        >
          <SpacesPage
            workspaces={workspaces}
            activeWsId={activeWsId}
            activeWorkspace={activeWorkspace}
            environments={environments}
            activeEnvId={activeEnvId}
            activeEnvironment={activeEnvironment}
            services={services}
            servers={servers}
            workflows={workflows}
            tasks={tasks}
            history={history}
            enteredWorkspace={enteredWorkspace}
            onEnterWorkspace={handleEnterWorkspace}
            onExitWorkspace={() => setEnteredWorkspace(false)}
            onSelectEnv={setActiveEnvId}
            onRefreshAll={refreshAll}
            onOpenTask={setActiveTaskId}
            onGoRemote={() => setSection("remote")}
            onConfirm={askConfirm}
            onToast={showToast}
          />
        </div>

        {/* Section 2: HexHub 风格远程连接（常驻挂载，切换菜单不断开 SSH 终端） */}
        <div
          className={
            section === "remote"
              ? "flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden"
              : "hidden"
          }
        >
          <RemoteHubPage
            servers={servers}
            settings={settings}
            onRefreshAll={refreshAll}
            onConfirm={askConfirm}
            onToast={showToast}
          />
        </div>

        {/* Section 3: 工具集（常驻挂载，保持本地互传状态） */}
        <div
          className={
            section === "toolkit"
              ? "flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden"
              : "hidden"
          }
        >
          <ToolkitPage onToast={showToast} />
        </div>

        {/* Section 4: 软件设置 */}
        {section === "settings" && (
          <div className="flex-1 overflow-auto px-6 py-5">
            <SettingsPage
              settings={settings}
              onSettingsChanged={(next) => {
                setSettings(next);
                applyTheme(next.theme);
              }}
              onThemeChange={handleThemeChange}
              onToast={showToast}
            />
          </div>
        )}
      </main>

      {/* Global Overlays */}
      <TaskDrawer
        taskId={activeTaskId}
        onClose={() => setActiveTaskId(null)}
        onTaskFinished={() => {
          if (activeWsId) loadWorkspaceScoped(activeWsId).catch(() => {});
        }}
        onOpenToolchainCheck={() => setSection("settings")}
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
        onNavigate={(tab) => {
          if (tab === "spaces" || tab === "remote" || tab === "toolkit" || tab === "settings") {
            setSection(tab);
          }
        }}
        onSelectWorkspace={handleEnterWorkspace}
        onSelectEnv={(id) => {
          setActiveEnvId(id);
          setEnteredWorkspace(true);
          setSection("spaces");
        }}
        onCheckUpdate={() => setSection("settings")}
      />

      {toast && (
        <div
          className={`surface-popover fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium ${
            toast.type === "err"
              ? "border-[var(--status-err-border)] text-[var(--status-err-text)]"
              : "border-[var(--status-ok-border)] text-primary"
          }`}
        >
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              toast.type === "err" ? "bg-[var(--status-err)]" : "bg-[var(--status-ok)]"
            }`}
          />
          <span>{toast.msg}</span>
        </div>
      )}
    </div>
  );
}
