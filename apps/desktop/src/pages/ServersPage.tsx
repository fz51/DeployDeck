import React, { useMemo, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Edit3,
  ExternalLink,
  FileDiff,
  FolderOpen,
  HardDrive,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Server as ServerIcon,
  Shield,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { api, openExternalTerminal, pickFile } from "../lib/api";
import type { ConfirmDialogOptions } from "../components/ConfirmDialog";
import { computeLineDiff } from "../lib/diff";
import type {
  AppSettings,
  Environment,
  Server,
  ServerCheckResult,
  ServerMetrics,
  Service,
  Workspace,
} from "../lib/types";

interface Props {
  workspace: Workspace | null;
  environment: Environment | null;
  services: Service[];
  servers: Server[];
  settings: AppSettings | null;
  onRefreshAll: () => Promise<void>;
  onOpenTask: (taskId: string) => void;
  onOpenTerminal: (server: Server) => void;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

const emptyServerForm = (): Partial<Server> => ({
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
  deploy_root: "/opt/prokeeper",
  gateway_port: 80,
  run_user: "root",
  tags: [],
  notes: "",
});

export const ServersPage: React.FC<Props> = ({
  workspace,
  environment,
  services,
  servers,
  settings,
  onRefreshAll,
  onOpenTask,
  onOpenTerminal,
  onConfirm,
  onToast,
}) => {
  const [selectedId, setSelectedId] = useState<string>(servers[0]?.id || "");
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Partial<Server>>(emptyServerForm());
  const [isEditMode, setIsEditMode] = useState(false);
  const [autoBindCurrentEnv, setAutoBindCurrentEnv] = useState(true);

  const [checking, setChecking] = useState(false);
  const [checkRes, setCheckRes] = useState<ServerCheckResult | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);
  const [metrics, setMetrics] = useState<ServerMetrics | null>(null);

  // 受管配置编辑 + Diff 预览
  const backendServices = useMemo(
    () => services.filter((s) => s.category === "backend"),
    [services]
  );
  const [cfgServiceId, setCfgServiceId] = useState<string>("");
  const [origProps, setOrigProps] = useState("");
  const [origEnv, setOrigEnv] = useState("");
  const [editProps, setEditProps] = useState("");
  const [editEnv, setEditEnv] = useState("");
  const [loadingCfg, setLoadingCfg] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);
  const [showDiff, setShowDiff] = useState(false);

  const activeServer = servers.find((s) => s.id === selectedId) || servers[0] || null;
  const isBoundToEnv =
    !!environment && !!activeServer && environment.server_ids.includes(activeServer.id);

  const handleSaveServer = async () => {
    try {
      const payload = {
        ...editing,
        key_path: editing.auth_type === "password" ? "" : editing.key_path || "",
        jump_host_id: editing.jump_host_id || null,
      };
      const res = await api.saveServer(payload, isEditMode);
      // 新增服务器时自动绑定到当前环境，避免概览大盘与发布中心提示“未绑定主机”
      if (
        !isEditMode &&
        autoBindCurrentEnv &&
        environment &&
        !environment.server_ids.includes(res.server.id)
      ) {
        try {
          await api.updateEnvironment(environment.id, {
            ...environment,
            server_ids: [...environment.server_ids, res.server.id],
          });
        } catch {
          // 绑定失败不阻断主机保存
        }
      }
      setShowModal(false);
      setSelectedId(res.server.id);
      await onRefreshAll();
      onToast(
        isEditMode
          ? "服务器配置已更新"
          : autoBindCurrentEnv && environment
          ? `服务器已添加并绑定至「${environment.name}」`
          : "服务器已添加到全局主机池"
      );
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleToggleBindEnv = async (srv: Server) => {
    if (!environment) {
      onToast("请先选择一个环境", "err");
      return;
    }
    const exists = environment.server_ids.includes(srv.id);
    const nextIds = exists
      ? environment.server_ids.filter((x) => x !== srv.id)
      : [...environment.server_ids, srv.id];
    try {
      await api.updateEnvironment(environment.id, { ...environment, server_ids: nextIds });
      await onRefreshAll();
      onToast(exists ? `已从「${environment.name}」解绑主机` : `已将主机绑定至「${environment.name}」`);
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleCheck = async () => {
    if (!activeServer) return;
    setChecking(true);
    setCheckRes(null);
    try {
      const res = await api.checkServer(activeServer.id, environment?.id);
      setCheckRes(res);
      onToast("主机环境体检完成");
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setChecking(false);
    }
  };

  const handleMetrics = async () => {
    if (!activeServer) return;
    setLoadingMetrics(true);
    try {
      const res = await api.getServerMetrics(activeServer.id, environment?.id);
      setMetrics(res);
      if (!res.online) onToast(`监控采集失败: ${res.error}`, "err");
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setLoadingMetrics(false);
    }
  };

  const handleInitHost = async () => {
    if (!activeServer) return;
    try {
      const res = await api.initServer(activeServer.id, workspace?.id, environment?.id);
      onOpenTask(res.task.id);
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleLoadConfig = async (sid: string) => {
    if (!activeServer || !sid) return;
    setCfgServiceId(sid);
    setLoadingCfg(true);
    setShowDiff(false);
    try {
      const res = await api.readRemoteConfig(activeServer.id, sid, environment?.id);
      setOrigProps(res.application_properties || "");
      setOrigEnv(res.service_env || "");
      setEditProps(res.application_properties || "");
      setEditEnv(res.service_env || "");
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setLoadingCfg(false);
    }
  };

  const handleSaveConfig = async (restartAfter: boolean) => {
    if (!activeServer || !cfgServiceId) return;
    setSavingCfg(true);
    try {
      const res = await api.saveRemoteConfig(activeServer.id, cfgServiceId, {
        env_id: environment?.id,
        workspace_id: workspace?.id,
        application_properties: editProps,
        service_env: editEnv,
        restart_after: restartAfter,
      });
      setOrigProps(editProps);
      setOrigEnv(editEnv);
      setShowDiff(false);
      onToast(
        `配置已备份并保存${res.nginx_updated ? "（已联动同步 Nginx 端口）" : ""}${
          restartAfter ? "，服务已重启" : ""
        }`
      );
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setSavingCfg(false);
    }
  };

  const propsDiff = useMemo(() => computeLineDiff(origProps, editProps), [origProps, editProps]);
  const envDiff = useMemo(() => computeLineDiff(origEnv, editEnv), [origEnv, editEnv]);
  const hasConfigChanged = origProps !== editProps || origEnv !== editEnv;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left: Global Server Pool */}
      <div className="surface-card rounded-xl border p-3 lg:col-span-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-xs font-semibold">全局主机池 ({servers.length})</div>
          <button
            onClick={() => {
              setEditing(emptyServerForm());
              setIsEditMode(false);
              setAutoBindCurrentEnv(true);
              setShowModal(true);
            }}
            className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            添加主机
          </button>
        </div>

        {servers.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-700 py-10 text-center text-xs text-muted">
            暂无服务器，点击右上角添加第一台主机
          </div>
        ) : (
          <div className="space-y-1.5">
            {servers.map((srv) => {
              const bound = !!environment && environment.server_ids.includes(srv.id);
              const selected = activeServer?.id === srv.id;
              return (
                <div
                  key={srv.id}
                  onClick={() => {
                    setSelectedId(srv.id);
                    setCheckRes(null);
                    setMetrics(null);
                  }}
                  className={`rounded-lg border p-3 text-xs cursor-pointer transition ${
                    selected
                      ? "border-sky-500/70 bg-sky-500/10"
                      : "border-slate-800/80 hover:bg-slate-800/40"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 font-medium truncate">
                      <ServerIcon className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                      <span className="truncate">{srv.name}</span>
                    </div>
                    {bound && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        已绑当前环境
                      </span>
                    )}
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-muted">
                    {srv.user}@{srv.host}:{srv.port} · {srv.auth_type === "key" ? "密钥" : "密码"}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Right: Server Butler Workspace */}
      <div className="lg:col-span-8 space-y-4">
        {!activeServer ? (
          <div className="surface-card rounded-xl border py-16 text-center text-xs text-muted">
            请从左侧选择或添加一台服务器
          </div>
        ) : (
          <>
            {/* Host Header & Quick Actions */}
            <div className="surface-card rounded-xl border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold">{activeServer.name}</h2>
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      {activeServer.user}@{activeServer.host}:{activeServer.port}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-muted">
                    根目录：{environment?.deploy_root || activeServer.deploy_root} · 网关端口：
                    {environment?.gateway_port || activeServer.gateway_port} ·{" "}
                    {activeServer.use_sudo ? "启用 sudo" : "直接执行"}
                    {activeServer.jump_host_id ? ` · 跳板机：${activeServer.jump_host_id}` : ""}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {environment && (
                    <button
                      onClick={() => handleToggleBindEnv(activeServer)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                        isBoundToEnv
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          : "border-slate-700 hover:bg-slate-800"
                      }`}
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      {isBoundToEnv ? `已绑定至 ${environment.name}` : `绑定至 ${environment.name}`}
                    </button>
                  )}
                  <button
                    onClick={() => onOpenTerminal(activeServer)}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                  >
                    <Terminal className="h-3.5 w-3.5" />
                    应急终端
                  </button>
                  <button
                    onClick={async () => {
                      try {
                        await openExternalTerminal({
                          host: activeServer.host,
                          port: activeServer.port,
                          user: activeServer.user,
                          key_path: activeServer.key_path,
                          terminal_pref: settings?.external_terminal,
                          custom_cmd: settings?.external_terminal_cmd,
                        });
                      } catch (e: any) {
                        onToast(e.message, "err");
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    外部终端
                  </button>
                  <button
                    onClick={() => {
                      setEditing({ ...activeServer, password: "", key_passphrase: "" });
                      setIsEditMode(true);
                      setShowModal(true);
                    }}
                    className="rounded-lg border border-slate-700 p-1.5 hover:bg-slate-800 cursor-pointer"
                    title="编辑主机"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={async () => {
                      const ok = await onConfirm({
                        title: "删除服务器节点",
                        message: `确认从全局主机池删除「${activeServer.name}」(${activeServer.host})？\n（仅移除本地连接配置，不会影响远端服务器上的运行服务）`,
                        confirmLabel: "确认删除",
                        danger: true,
                      });
                      if (!ok) return;
                      try {
                        await api.deleteServer(activeServer.id);
                        await onRefreshAll();
                        onToast("服务器已删除");
                      } catch (e: any) {
                        onToast(e.message, "err");
                      }
                    }}
                    className="rounded-lg border border-slate-700 p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                    title="删除主机"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Action Strip: Metrics / Preflight / Init */}
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
                <button
                  onClick={handleMetrics}
                  disabled={loadingMetrics}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  <Activity className={`h-3.5 w-3.5 text-emerald-400 ${loadingMetrics ? "animate-spin" : ""}`} />
                  实时资源监控
                </button>
                <button
                  onClick={handleCheck}
                  disabled={checking}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  {checking ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 text-sky-400" />
                  )}
                  SSH 与环境体检
                </button>
                <button
                  onClick={handleInitHost}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs text-indigo-300 hover:bg-indigo-500/25 cursor-pointer"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  初始化宿主机目录与 Nginx 网关
                </button>
              </div>

              {/* Metrics Grid */}
              {metrics && metrics.online && (
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs">
                    <div className="flex items-center justify-between text-muted">
                      <span className="flex items-center gap-1">
                        <Cpu className="h-3.5 w-3.5 text-sky-400" /> CPU ({metrics.cpu_cores} 核)
                      </span>
                      <span className="font-mono font-semibold text-slate-100">
                        {metrics.cpu_percent.toFixed(1)}%
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full ${metrics.cpu_percent > 85 ? "bg-rose-500" : "bg-sky-500"}`}
                        style={{ width: `${Math.min(100, metrics.cpu_percent)}%` }}
                      />
                    </div>
                    <div className="mt-2 font-mono text-[11px] text-muted">
                      Load: {metrics.load_1.toFixed(2)} / {metrics.load_5.toFixed(2)} / {metrics.load_15.toFixed(2)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs">
                    <div className="flex items-center justify-between text-muted">
                      <span>内存使用</span>
                      <span className="font-mono font-semibold text-slate-100">
                        {metrics.mem_percent.toFixed(1)}%
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full ${metrics.mem_percent > 85 ? "bg-rose-500" : "bg-indigo-500"}`}
                        style={{ width: `${Math.min(100, metrics.mem_percent)}%` }}
                      />
                    </div>
                    <div className="mt-2 font-mono text-[11px] text-muted">
                      {metrics.mem_used_mb} MB / {metrics.mem_total_mb} MB
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs">
                    <div className="flex items-center justify-between text-muted">
                      <span className="flex items-center gap-1">
                        <HardDrive className="h-3.5 w-3.5 text-emerald-400" /> 磁盘 ({metrics.disk_mount})
                      </span>
                      <span className="font-mono font-semibold text-slate-100">
                        {metrics.disk_percent.toFixed(1)}%
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full ${metrics.disk_percent > 85 ? "bg-rose-500" : "bg-emerald-500"}`}
                        style={{ width: `${Math.min(100, metrics.disk_percent)}%` }}
                      />
                    </div>
                    <div className="mt-2 font-mono text-[11px] text-muted">
                      可用 {metrics.disk_avail_gb.toFixed(1)} GB · 端口监听 {metrics.listening_ports}
                    </div>
                  </div>
                </div>
              )}

              {/* Preflight Check Table */}
              {checkRes && (
                <div className="mt-4 grid grid-cols-2 gap-2 rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs sm:grid-cols-3">
                  <div>
                    <span className="text-muted">主机名：</span>
                    <span className="font-mono">{checkRes.hostname}</span>
                  </div>
                  <div>
                    <span className="text-muted">系统：</span>
                    <span>{checkRes.os || checkRes.kernel}</span>
                  </div>
                  <div>
                    <span className="text-muted">Java：</span>
                    <span className="font-mono">{checkRes.java}</span>
                  </div>
                  <div>
                    <span className="text-muted">Nginx：</span>
                    <span className="font-mono">{checkRes.nginx}</span>
                  </div>
                  <div>
                    <span className="text-muted">Docker：</span>
                    <span className="font-mono">{checkRes.docker}</span>
                  </div>
                  <div>
                    <span className="text-muted">pkctl / systemd：</span>
                    <span className="font-mono">
                      {checkRes.pkctl} / {checkRes.systemd}
                    </span>
                  </div>
                  <div className="col-span-full">
                    <span className="text-muted">磁盘空间：</span>
                    <span className="font-mono text-emerald-300">{checkRes.disk}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Remote Managed Config Editor + Diff */}
            <div className="surface-card rounded-xl border p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4 text-sky-400" />
                  <h3 className="text-sm font-semibold">受管外置配置在线编辑（含 Diff 与自动备份）</h3>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={cfgServiceId}
                    onChange={(e) => handleLoadConfig(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs outline-none"
                  >
                    <option value="">选择后端服务拉取配置...</option>
                    {backendServices.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.id} ({s.name})
                      </option>
                    ))}
                  </select>
                  {cfgServiceId && (
                    <>
                      <button
                        onClick={() => setShowDiff((v) => !v)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                          showDiff
                            ? "border-sky-500 bg-sky-500/15 text-sky-300"
                            : "border-slate-700 hover:bg-slate-800"
                        }`}
                      >
                        <FileDiff className="h-3.5 w-3.5" />
                        {showDiff ? "返回编辑" : "变更 Diff"}
                      </button>
                      <button
                        disabled={savingCfg}
                        onClick={() => handleSaveConfig(false)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
                      >
                        <Save className="h-3.5 w-3.5" />
                        保存并同步 Nginx
                      </button>
                      <button
                        disabled={savingCfg}
                        onClick={() => handleSaveConfig(true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${savingCfg ? "animate-spin" : ""}`} />
                        保存并重启
                      </button>
                    </>
                  )}
                </div>
              </div>

              {loadingCfg ? (
                <div className="py-8 text-center text-xs text-muted">正在从服务器读取配置文件...</div>
              ) : !cfgServiceId ? (
                <div className="py-6 text-center text-xs text-muted">
                  选择上方后端服务后，可拉取该主机上的 <code>application.properties</code> 与{" "}
                  <code>service.env</code>，保存前支持红绿 Diff 预览并自动在远端留档备份。
                </div>
              ) : showDiff ? (
                <div className="space-y-3">
                  {!hasConfigChanged && (
                    <div className="text-xs text-muted">当前配置尚未产生任何改动。</div>
                  )}
                  {[
                    { title: "application.properties 变更预览", diff: propsDiff },
                    { title: "service.env 变更预览", diff: envDiff },
                  ].map((sec) => (
                    <div key={sec.title}>
                      <div className="mb-1 text-xs font-medium text-muted">{sec.title}</div>
                      <div className="max-h-56 overflow-auto rounded-lg border border-slate-800 bg-[#070b12] p-2 font-mono text-[11px] leading-5">
                        {sec.diff.map((d, i) => (
                          <div
                            key={i}
                            className={
                              d.type === "add"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : d.type === "del"
                                ? "bg-rose-500/15 text-rose-300"
                                : "text-slate-400"
                            }
                          >
                            <span className="mr-2 inline-block w-4 select-none text-center">
                              {d.type === "add" ? "+" : d.type === "del" ? "-" : " "}
                            </span>
                            {d.text}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <div className="mb-1 text-[11px] font-mono text-muted">application.properties</div>
                    <textarea
                      rows={12}
                      value={editProps}
                      onChange={(e) => setEditProps(e.target.value)}
                      spellCheck={false}
                      className="w-full rounded-lg border border-slate-700 bg-[#070b12] p-2.5 font-mono text-[11px] leading-5 text-slate-200 outline-none focus:border-sky-500"
                    />
                  </div>
                  <div>
                    <div className="mb-1 text-[11px] font-mono text-muted">service.env（JVM / 端口覆盖）</div>
                    <textarea
                      rows={12}
                      value={editEnv}
                      onChange={(e) => setEditEnv(e.target.value)}
                      spellCheck={false}
                      className="w-full rounded-lg border border-slate-700 bg-[#070b12] p-2.5 font-mono text-[11px] leading-5 text-slate-200 outline-none focus:border-sky-500"
                    />
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Add / Edit Server Modal */}
      {showModal && (
        <div
          onClick={() => setShowModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card max-h-[90vh] w-full max-w-xl overflow-auto rounded-xl border border-slate-700 p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">
                {isEditMode ? "编辑服务器节点" : "添加服务器到全局主机池"}
              </h3>
              <button
                onClick={() => setShowModal(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block text-muted">显示名称</label>
                <input
                  value={editing.name || ""}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="例如：生产 1 号机"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">节点 ID（留空自动生成）</label>
                <input
                  disabled={isEditMode}
                  value={editing.id || ""}
                  onChange={(e) => setEditing({ ...editing, id: e.target.value })}
                  placeholder="prod-01"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none disabled:opacity-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">主机地址 / IP *</label>
                <input
                  value={editing.host || ""}
                  onChange={(e) => setEditing({ ...editing, host: e.target.value })}
                  placeholder="10.0.0.10"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none focus:border-sky-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-muted">SSH 端口</label>
                  <input
                    type="number"
                    value={editing.port || 22}
                    onChange={(e) => setEditing({ ...editing, port: Number(e.target.value) || 22 })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-muted">登录用户</label>
                  <input
                    value={editing.user || "root"}
                    onChange={(e) => setEditing({ ...editing, user: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-muted">认证方式</label>
                <select
                  value={editing.auth_type || "key"}
                  onChange={(e) => {
                    const nextType = e.target.value;
                    setEditing({
                      ...editing,
                      auth_type: nextType,
                      key_path: nextType === "password" ? "" : editing.key_path || "~/.ssh/id_ed25519",
                    });
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                >
                  <option value="key">SSH 私钥</option>
                  <option value="password">密码</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-muted">跳板机（可选）</label>
                <select
                  value={editing.jump_host_id || ""}
                  onChange={(e) => setEditing({ ...editing, jump_host_id: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                >
                  <option value="">直连（无跳板机）</option>
                  {servers
                    .filter((s) => s.id !== editing.id)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.host})
                      </option>
                    ))}
                </select>
              </div>

              {editing.auth_type === "key" ? (
                <>
                  <div className="col-span-2">
                    <label className="mb-1 block text-muted">私钥路径</label>
                    <div className="flex gap-2">
                      <input
                        value={editing.key_path || ""}
                        onChange={(e) => setEditing({ ...editing, key_path: e.target.value })}
                        placeholder="~/.ssh/id_ed25519"
                        className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const f = await pickFile("选择 SSH 私钥文件");
                          if (f) setEditing({ ...editing, key_path: f });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        浏览
                      </button>
                    </div>
                  </div>
                  <div className="col-span-2">
                    <label className="mb-1 block text-muted">
                      私钥口令 / sudo 密码（AES-256-GCM 加密存储，编辑时留空保留原值）
                    </label>
                    <input
                      type="password"
                      value={editing.key_passphrase || ""}
                      onChange={(e) => setEditing({ ...editing, key_passphrase: e.target.value })}
                      placeholder={editing.has_passphrase ? "已加密保存（留空不变）" : "无口令可留空"}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                    />
                  </div>
                </>
              ) : (
                <div className="col-span-2">
                  <label className="mb-1 block text-muted">
                    SSH 登录密码（AES-256-GCM 本地加密保存）
                  </label>
                  <input
                    type="password"
                    value={editing.password || ""}
                    onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                    placeholder={editing.has_password ? "已加密保存（留空不变）" : "输入密码"}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-muted">默认部署根目录</label>
                <input
                  value={editing.deploy_root || "/opt/prokeeper"}
                  onChange={(e) => setEditing({ ...editing, deploy_root: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">默认网关端口</label>
                <input
                  type="number"
                  value={editing.gateway_port || 80}
                  onChange={(e) =>
                    setEditing({ ...editing, gateway_port: Number(e.target.value) || 80 })
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
              </div>

              <div className="col-span-2 flex flex-wrap items-center gap-4 pt-1">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!editing.use_sudo}
                    onChange={(e) => setEditing({ ...editing, use_sudo: e.target.checked })}
                    className="accent-sky-500"
                  />
                  非 root 登录时自动启用 sudo 提权
                </label>
                {!isEditMode && environment && (
                  <label className="flex items-center gap-1.5 cursor-pointer text-emerald-300">
                    <input
                      type="checkbox"
                      checked={autoBindCurrentEnv}
                      onChange={(e) => setAutoBindCurrentEnv(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    同时绑定到当前环境（{environment.name}）
                  </label>
                )}
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setShowModal(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleSaveServer}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 cursor-pointer"
              >
                保存主机
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
