import React, { useState } from "react";
import {
  Activity,
  CheckCircle2,
  Clock,
  Cpu,
  FolderOpen,
  HardDrive,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Rocket,
  Server as ServerIcon,
  ShieldCheck,
  Terminal,
  XCircle,
} from "lucide-react";
import { api, pickDirectory } from "../lib/api";
import type {
  Environment,
  HistoryEntry,
  Server,
  ServerMetrics,
  Service,
  TaskSummary,
  Workspace,
} from "../lib/types";

interface Props {
  workspace: Workspace | null;
  environment: Environment | null;
  workspaces: Workspace[];
  services: Service[];
  servers: Server[];
  tasks: TaskSummary[];
  history: HistoryEntry[];
  onRefreshAll: () => Promise<void>;
  onNavigate: (tab: string) => void;
  onOpenTask: (taskId: string) => void;
  onOpenTerminal: (server: Server) => void;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

export const DashboardPage: React.FC<Props> = ({
  workspace,
  environment,
  workspaces,
  services,
  servers,
  tasks,
  history,
  onRefreshAll,
  onNavigate,
  onOpenTask,
  onOpenTerminal,
  onToast,
}) => {
  const [repoRoot, setRepoRoot] = useState("/Users/fangzhi/Dev/prokeeper/prokeeper-platform");
  const [importing, setImporting] = useState(false);
  const [metricsMap, setMetricsMap] = useState<Record<string, ServerMetrics>>({});
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  const boundServers = environment
    ? servers.filter((s) => environment.server_ids.includes(s.id))
    : servers;
  const runningTasks = tasks.filter((t) => t.status === "running");

  const handleImportProKeeper = async () => {
    setImporting(true);
    try {
      await api.importProKeeperPreset(repoRoot.trim(), "ProKeeper Platform");
      await onRefreshAll();
      onToast("已成功导入 ProKeeper Platform 官方工作空间（12 个模块 + 测试/生产隔离环境）");
    } catch (e: any) {
      onToast(e.message || "导入失败", "err");
    } finally {
      setImporting(false);
    }
  };

  const handlePickRepo = async () => {
    const picked = await pickDirectory("选择 ProKeeper 本地仓库根目录");
    if (picked) setRepoRoot(picked);
  };

  const handleRefreshMetrics = async () => {
    if (boundServers.length === 0) return;
    setLoadingMetrics(true);
    try {
      const results = await Promise.all(
        boundServers.map((s) =>
          api
            .getServerMetrics(s.id, environment?.id)
            .catch(
              (err): ServerMetrics => ({
                server_id: s.id,
                online: false,
                error: err.message,
                hostname: s.host,
                uptime: "",
                cpu_cores: 0,
                cpu_percent: 0,
                load_1: 0,
                load_5: 0,
                load_15: 0,
                mem_total_mb: 0,
                mem_used_mb: 0,
                mem_percent: 0,
                disk_mount: "/",
                disk_total_gb: 0,
                disk_used_gb: 0,
                disk_avail_gb: 0,
                disk_percent: 0,
                listening_ports: 0,
                collected_at: new Date().toISOString(),
              })
            )
        )
      );
      const next: Record<string, ServerMetrics> = {};
      for (const m of results) next[m.server_id] = m;
      setMetricsMap(next);
    } finally {
      setLoadingMetrics(false);
    }
  };

  // 首次启动空白引导页
  if (workspaces.length === 0) {
    return (
      <div className="mx-auto max-w-3xl py-10">
        <div className="surface-card rounded-2xl border p-8 shadow-xl">
          <div className="inline-flex items-center gap-2 rounded-full bg-sky-500/15 px-3 py-1 text-xs font-medium text-sky-400">
            <Rocket className="h-3.5 w-3.5" />
            欢迎使用 发布台 · DeployDeck
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight">
            从一个工作空间开始你的交付部署与服务器监控
          </h1>
          <p className="mt-2 text-sm text-muted leading-6">
            以「工作空间」聚合关联项目，按「测试 / 生产 / 客户现场」强隔离环境与主机资产；支持一键原生宿主机发布、自定义流程编排与离线交付包。
          </p>

          <div className="mt-6 rounded-xl border border-sky-500/30 bg-sky-500/5 p-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-sky-300">
                  快速起步：一键导入 ProKeeper Platform 官方空间
                </h2>
                <p className="mt-1 text-xs text-muted">
                  自动创建 6 前端 + 6 后端模块、测试/生产双隔离环境与默认原生发布流程
                </p>
              </div>
              <ShieldCheck className="h-7 w-7 text-sky-400/80" />
            </div>

            <div className="mt-4 flex gap-2">
              <input
                value={repoRoot}
                onChange={(e) => setRepoRoot(e.target.value)}
                placeholder="输入本地 prokeeper-platform 仓库绝对路径..."
                className="flex-1 rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-xs font-mono outline-none focus:border-sky-500"
              />
              <button
                onClick={handlePickRepo}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-2 text-xs hover:bg-slate-800 cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                浏览
              </button>
              <button
                disabled={importing}
                onClick={handleImportProKeeper}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
              >
                {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Rocket className="h-3.5 w-3.5" />}
                一键导入空间
              </button>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between rounded-xl border border-slate-800 p-4">
            <div className="text-xs text-muted">
              或者针对其他任意项目（Spring Boot / Go / Node / Docker）手动创建通用工作空间
            </div>
            <button
              onClick={() => onNavigate("workspaces")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs font-medium hover:bg-slate-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              创建自定义空间
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="surface-card rounded-xl border p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>当前工作空间</span>
            <Layers className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-2 truncate text-lg font-semibold">{workspace?.name || "-"}</div>
          <div className="mt-1 truncate text-xs text-muted font-mono">
            {services.length} 个交付服务
          </div>
        </div>

        <div className="surface-card rounded-xl border p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>当前隔离环境</span>
            <ShieldCheck
              className="h-4 w-4"
              style={{ color: environment?.color || "#10b981" }}
            />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-lg font-semibold">{environment?.name || "未选择"}</span>
            {environment?.protected && (
              <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                生产保护
              </span>
            )}
          </div>
          <div className="mt-1 truncate text-xs text-muted font-mono">
            {environment?.deploy_root || "/opt/prokeeper"} · :{environment?.gateway_port || 80}
          </div>
        </div>

        <div className="surface-card rounded-xl border p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>环境绑定主机</span>
            <ServerIcon className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 text-lg font-semibold">
            {boundServers.length} <span className="text-xs font-normal text-muted">/ 池共 {servers.length} 台</span>
          </div>
          <button
            onClick={() => onNavigate("servers")}
            className="mt-1 text-xs text-sky-400 hover:underline cursor-pointer"
          >
            前往服务器管家 →
          </button>
        </div>

        <div className="surface-card rounded-xl border p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>运行中任务</span>
            <Activity className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 text-lg font-semibold">{runningTasks.length}</div>
          <div className="mt-1 text-xs text-muted">
            历史审计记录 {history.length} 条
          </div>
        </div>
      </div>

      {/* Live Server Monitor Strip */}
      <div className="surface-card rounded-xl border p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold">
              主机实时监控概览（{environment?.name || "全部主机"}）
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleRefreshMetrics}
              disabled={loadingMetrics || boundServers.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 px-3 py-1.5 text-xs hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingMetrics ? "animate-spin" : ""}`} />
              采集主机指标
            </button>
            <button
              onClick={() => onNavigate("deploy")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
            >
              <Rocket className="h-3.5 w-3.5" />
              前往发布中心
            </button>
          </div>
        </div>

        {boundServers.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-700/80 py-8 text-center text-xs text-muted">
            当前环境尚未绑定目标服务器。点击
            <button
              onClick={() => onNavigate("servers")}
              className="mx-1 text-sky-400 underline cursor-pointer"
            >
              服务器管家
            </button>
            添加主机并绑定到此环境。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {boundServers.map((srv) => {
              const m = metricsMap[srv.id];
              return (
                <div
                  key={srv.id}
                  className="rounded-lg border border-slate-800/80 bg-slate-900/40 p-3.5"
                >
                  <div className="flex items-center justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            m ? (m.online ? "bg-emerald-400" : "bg-rose-500") : "bg-slate-500"
                          }`}
                        />
                        <span className="truncate text-sm font-medium">{srv.name}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-muted">
                        {srv.user}@{srv.host}:{srv.port}
                      </div>
                    </div>
                    <button
                      onClick={() => onOpenTerminal(srv)}
                      title="打开应急 SSH 终端"
                      className="rounded-md border border-slate-700/80 p-1.5 text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      <Terminal className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {m && m.online ? (
                    <div className="mt-3 space-y-2 text-[11px]">
                      <div>
                        <div className="flex justify-between text-muted">
                          <span className="flex items-center gap-1">
                            <Cpu className="h-3 w-3" /> CPU ({m.cpu_cores}C)
                          </span>
                          <span className="font-mono">{m.cpu_percent.toFixed(1)}%</span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full ${m.cpu_percent > 85 ? "bg-rose-500" : "bg-sky-500"}`}
                            style={{ width: `${Math.min(100, m.cpu_percent)}%` }}
                          />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between text-muted">
                          <span>内存</span>
                          <span className="font-mono">
                            {m.mem_used_mb}/{m.mem_total_mb} MB ({m.mem_percent.toFixed(0)}%)
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full ${m.mem_percent > 85 ? "bg-rose-500" : "bg-indigo-500"}`}
                            style={{ width: `${Math.min(100, m.mem_percent)}%` }}
                          />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between text-muted">
                          <span className="flex items-center gap-1">
                            <HardDrive className="h-3 w-3" /> 磁盘 ({m.disk_mount})
                          </span>
                          <span className="font-mono">
                            余 {m.disk_avail_gb.toFixed(1)}G ({m.disk_percent.toFixed(0)}%)
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full ${m.disk_percent > 85 ? "bg-rose-500" : "bg-emerald-500"}`}
                            style={{ width: `${Math.min(100, m.disk_percent)}%` }}
                          />
                        </div>
                      </div>
                      <div className="flex justify-between pt-1 text-[10px] text-muted">
                        <span>Load: {m.load_1.toFixed(2)} / {m.load_5.toFixed(2)}</span>
                        <span>端口监听: {m.listening_ports}</span>
                      </div>
                    </div>
                  ) : m && !m.online ? (
                    <div className="mt-3 rounded bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300 truncate">
                      离线：{m.error || "无法连接"}
                    </div>
                  ) : (
                    <div className="mt-3 text-[11px] text-muted">
                      点击右上角「采集主机指标」实时拉取监控状态
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Recent Tasks & Audit History */}
      <div className="surface-card rounded-xl border p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold">最近发布与运维记录</h2>
          </div>
        </div>
        {tasks.length === 0 && history.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted">暂无发布与运维执行记录</div>
        ) : (
          <div className="divide-y divide-slate-800/70">
            {tasks.slice(0, 8).map((t) => (
              <div
                key={t.id}
                onClick={() => onOpenTask(t.id)}
                className="flex items-center justify-between py-2.5 px-2 hover:bg-slate-800/40 rounded-lg cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {t.status === "running" && (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-400" />
                  )}
                  {t.status === "success" && (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  )}
                  {(t.status === "failed" || t.status === "cancelled") && (
                    <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium">{t.title}</div>
                    <div className="text-[11px] text-muted">
                      {t.stage} · {new Date(t.started_at).toLocaleString()}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 font-mono text-xs text-sky-400">查看日志 →</span>
              </div>
            ))}
            {tasks.length === 0 &&
              history.slice(0, 10).map((h) => (
                <div key={h.id} className="flex items-center justify-between py-2.5 px-2 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {h.status === "success" ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-medium">{h.title}</div>
                      <div className="text-[11px] text-muted">
                        {h.server_name} · 耗时 {(h.duration_ms / 1000).toFixed(1)}s ·{" "}
                        {new Date(h.started_at).toLocaleString()}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] ${
                      h.status === "success"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {h.status}
                  </span>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
};
