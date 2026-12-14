import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Code2,
  Copy,
  Eye,
  FileCode2,
  GitBranch,
  Package,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Save,
  ScrollText,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { api, copyToClipboard } from "../lib/api";
import type { ConfirmDialogOptions } from "../components/ConfirmDialog";
import type {
  DeployPreview,
  Environment,
  RemoteServiceStatusItem,
  Server,
  Service,
  Workflow,
  WorkflowStep,
  Workspace,
} from "../lib/types";
import { ConfirmProdModal } from "../components/ConfirmProdModal";

interface Props {
  workspace: Workspace | null;
  environment: Environment | null;
  services: Service[];
  servers: Server[];
  workflows: Workflow[];
  servicesOnly?: boolean;
  externalServerId?: string;
  onRefreshAll: () => Promise<void>;
  onOpenTask: (taskId: string) => void;
  onNavigate: (tab: string) => void;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

const STEP_TYPES = [
  { value: "local_shell", label: "本地 Shell 构建/命令" },
  { value: "archive_package", label: "打包归档 (.tar.gz + SHA256)" },
  { value: "sftp_upload", label: "SFTP 上传文件到服务器" },
  { value: "ssh_exec", label: "远端 SSH 执行脚本" },
  { value: "native_host_deploy", label: "宿主机原生原子发布 (pkctl)" },
  { value: "http_health_check", label: "HTTP 接口健康探活" },
  { value: "sleep", label: "等待延迟 (Sleep)" },
];

export const DeployPage: React.FC<Props> = ({
  workspace,
  environment,
  services,
  servers,
  workflows,
  servicesOnly = false,
  externalServerId,
  onRefreshAll,
  onOpenTask,
  onNavigate,
  onConfirm,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<"services" | "workflows">("services");

  // 服务清单发布状态
  const boundServers = useMemo(() => {
    if (!environment || environment.server_ids.length === 0) return servers;
    return servers.filter((s) => environment.server_ids.includes(s.id));
  }, [environment, servers]);

  const [selectedServerId, setSelectedServerId] = useState<string>("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [version, setVersion] = useState("");
  const [skipBuild, setSkipBuild] = useState(false);
  const [syncConfig, setSyncConfig] = useState(true);
  const [updateNginx, setUpdateNginx] = useState(true);
  const [allowPlaceholder, setAllowPlaceholder] = useState(false);

  const [remoteStatus, setRemoteStatus] = useState<Record<string, RemoteServiceStatusItem>>({});
  const [hostInitialized, setHostInitialized] = useState<boolean | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [preview, setPreview] = useState<DeployPreview | null>(null);
  const [microAppsModal, setMicroAppsModal] = useState<string | null>(null);
  const [logsModal, setLogsModal] = useState<{ serviceId: string; text: string } | null>(null);

  // 生产环境二次确认弹窗状态
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    actionLabel: string;
    summary: string;
    onConfirm: () => void;
  }>({ open: false, actionLabel: "", summary: "", onConfirm: () => {} });

  // 自定义工作流状态
  const [wfTemplates, setWfTemplates] = useState<Workflow[]>([]);
  const [editingWf, setEditingWf] = useState<Workflow | null>(null);
  const [wfMode, setWfMode] = useState<"visual" | "yaml">("visual");
  const [yamlText, setYamlText] = useState("");
  const [wfRunVersion, setWfRunVersion] = useState("");

  useEffect(() => {
    if (externalServerId) {
      setSelectedServerId(externalServerId);
    } else if (boundServers.length > 0 && !boundServers.some((s) => s.id === selectedServerId)) {
      setSelectedServerId(boundServers[0].id);
    }
  }, [boundServers, selectedServerId, externalServerId]);

  useEffect(() => {
    if (services.length > 0 && selectedIds.length === 0) {
      setSelectedIds(services.filter((s) => !s.optional).map((s) => s.id));
    }
  }, [services]);

  useEffect(() => {
    api
      .listWorkflowTemplates()
      .then((res) => setWfTemplates(res.templates || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (workflows.length > 0 && (!editingWf || !workflows.some((w) => w.id === editingWf.id))) {
      setEditingWf(workflows[0]);
    }
  }, [workflows]);

  const conflictWarning = useMemo(() => {
    const set = new Set(selectedIds);
    for (const svc of services) {
      if (!set.has(svc.id)) continue;
      for (const c of svc.conflicts_with || []) {
        if (set.has(c)) {
          return `服务冲突：${svc.id} 与 ${c} 互斥（共用端口），不可同时发布到同一台服务器！`;
        }
      }
    }
    return null;
  }, [selectedIds, services]);

  const refreshRemoteStatus = async (silent = false) => {
    if (!selectedServerId) return;
    setLoadingStatus(true);
    setStatusError(null);
    try {
      const res = await api.getServerStatus(selectedServerId, environment?.id);
      const map: Record<string, RemoteServiceStatusItem> = {};
      for (const item of res.items || []) map[item.id] = item;
      setRemoteStatus(map);
      setHostInitialized(res.initialized ?? true);
    } catch (e: any) {
      setStatusError(e.message || "无法连接目标服务器");
      setHostInitialized(null);
      if (!silent) onToast(`拉取服务状态失败: ${e.message}`, "err");
    } finally {
      setLoadingStatus(false);
    }
  };

  useEffect(() => {
    setRemoteStatus({});
    setHostInitialized(null);
    setStatusError(null);
    if (selectedServerId && subTab === "services") {
      refreshRemoteStatus(true);
    }
  }, [selectedServerId, environment?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (preview) setPreview(null);
        else if (microAppsModal) setMicroAppsModal(null);
        else if (logsModal) setLogsModal(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview, microAppsModal, logsModal]);

  const guardProdAction = (actionLabel: string, summary: string, exec: () => void) => {
    if (environment?.protected || environment?.require_confirm) {
      setConfirmState({
        open: true,
        actionLabel,
        summary,
        onConfirm: () => {
          setConfirmState((s) => ({ ...s, open: false }));
          exec();
        },
      });
    } else {
      exec();
    }
  };

  const handlePreview = async (packageOnly = false) => {
    if (!workspace) return;
    try {
      const res = await api.previewDeploy({
        workspace_id: workspace.id,
        env_id: environment?.id,
        server_id: packageOnly ? undefined : selectedServerId || undefined,
        service_ids: selectedIds,
        version: version.trim() || undefined,
        package_only: packageOnly,
      });
      setPreview(res);
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const executeDeploy = async (packageOnly: boolean, overrideServiceIds?: string[]) => {
    if (!workspace) return;
    const ids = overrideServiceIds && overrideServiceIds.length > 0 ? overrideServiceIds : selectedIds;
    if (ids.length === 0) return;
    try {
      const res = await api.launchDeploy({
        workspace_id: workspace.id,
        env_id: environment?.id,
        server_id: packageOnly ? undefined : selectedServerId,
        service_ids: ids,
        version: version.trim() || undefined,
        skip_build: skipBuild,
        sync_config: syncConfig,
        update_nginx: updateNginx,
        allow_placeholder: allowPlaceholder,
        package_only: packageOnly,
      });
      setPreview(null);
      onOpenTask(res.task.id);
    } catch (e: any) {
      onToast(e.message, "err");
      if (e.running_task?.id) {
        onOpenTask(e.running_task.id);
      }
    }
  };

  const handleInitCurrentHost = async () => {
    if (!selectedServerId) return;
    try {
      const res = await api.initServer(selectedServerId, workspace?.id, environment?.id);
      onOpenTask(res.task.id);
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleServiceAction = (action: string, serviceId: string) => {
    if (!selectedServerId) {
      onToast("请先选择目标服务器", "err");
      return;
    }
    const run = async () => {
      try {
        const res = await api.launchAction({
          workspace_id: workspace?.id,
          env_id: environment?.id,
          server_id: selectedServerId,
          action,
          service_id: serviceId,
        });
        onOpenTask(res.task.id);
      } catch (e: any) {
        onToast(e.message, "err");
      }
    };
    if (["restart", "stop", "rollback"].includes(action)) {
      guardProdAction(
        `${action.toUpperCase()} ${serviceId}`,
        `对主机执行 ${action} 操作（目标服务：${serviceId}）`,
        run
      );
    } else {
      run();
    }
  };

  const handleViewLogs = async (serviceId: string) => {
    if (!selectedServerId) return;
    try {
      const res = await api.getServiceLogs(selectedServerId, serviceId, 200, environment?.id);
      setLogsModal({ serviceId, text: res.logs || "(暂无日志输出)" });
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleShowMicroApps = async () => {
    if (!workspace) return;
    try {
      const doc = await api.getMicroApps(workspace.id, environment?.id, selectedServerId || undefined);
      setMicroAppsModal(JSON.stringify(doc, null, 2));
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  // ---------- Workflow Helpers ----------
  const switchWfMode = async (next: "visual" | "yaml") => {
    if (!editingWf || !workspace) return;
    if (next === "yaml") {
      try {
        const res = await api.workflowToYaml(editingWf);
        setYamlText(res.yaml);
        setWfMode("yaml");
      } catch (e: any) {
        onToast(e.message, "err");
      }
    } else {
      try {
        const res = await api.workflowFromYaml(workspace.id, yamlText);
        setEditingWf(res.workflow);
        setWfMode("visual");
      } catch (e: any) {
        onToast(`YAML 语法有误: ${e.message}`, "err");
      }
    }
  };

  const handleSaveWorkflow = async (silent = false): Promise<Workflow | null> => {
    if (!workspace || !editingWf) return null;
    try {
      let target = editingWf;
      if (wfMode === "yaml") {
        const parsed = await api.workflowFromYaml(workspace.id, yamlText);
        target = { ...parsed.workflow, id: editingWf.id, workspace_id: workspace.id };
      }
      const isEdit = workflows.some((w) => w.id === target.id && target.id !== "");
      const res = await api.saveWorkflow(target, isEdit);
      setEditingWf(res.workflow);
      await onRefreshAll();
      if (!silent) onToast("自定义发布流程已保存");
      return res.workflow;
    } catch (e: any) {
      onToast(e.message, "err");
      return null;
    }
  };

  const handleRunWorkflow = () => {
    if (!editingWf || !workspace) return;
    const run = async () => {
      try {
        let wfToRun = editingWf;
        // 若为新建/模板尚未保存的流程，自动先保存再执行
        if (!wfToRun.id || wfMode === "yaml") {
          const saved = await handleSaveWorkflow(true);
          if (!saved) return;
          wfToRun = saved;
        }
        const res = await api.launchWorkflow({
          workflow_id: wfToRun.id,
          env_id: environment?.id,
          server_id: selectedServerId || undefined,
          version: wfRunVersion.trim() || undefined,
        });
        onOpenTask(res.task.id);
      } catch (e: any) {
        onToast(e.message, "err");
      }
    };
    guardProdAction(
      `执行流程「${editingWf.name}」`,
      `共 ${editingWf.steps.filter((s) => s.enabled).length} 个启用步骤`,
      run
    );
  };

  const addWorkflowStep = (stepType: string) => {
    if (!editingWf) return;
    const id = `step-${editingWf.steps.length + 1}`;
    const defaultCfg: Record<string, any> =
      stepType === "local_shell"
        ? { cwd: "{{workspace.repo_root}}", command: "echo 'Building...'" }
        : stepType === "archive_package"
        ? { source_path: "{{workspace.repo_root}}/dist", package_name: "pkg-{{vars.version}}" }
        : stepType === "sftp_upload"
        ? { local_path: "{{steps.step-2.archive_path}}", remote_path: "{{env.deploy_root}}/packages/pkg-{{vars.version}}.tar.gz" }
        : stepType === "ssh_exec"
        ? { use_sudo: false, script: "echo \"Deployed on $(hostname)\"" }
        : stepType === "native_host_deploy"
        ? { service_ids: [], skip_build: false, sync_config: true, update_nginx: true }
        : stepType === "http_health_check"
        ? { url: "http://{{server.host}}:{{env.gateway_port}}/health", expect_status: 200, retries: 5, interval_sec: 3 }
        : { seconds: 3 };
    const newStep: WorkflowStep = {
      id,
      name: STEP_TYPES.find((t) => t.value === stepType)?.label || stepType,
      type: stepType,
      enabled: true,
      timeout_sec: 300,
      config: defaultCfg,
    };
    setEditingWf({ ...editingWf, steps: [...editingWf.steps, newStep] });
  };

  const moveStep = (index: number, delta: number) => {
    if (!editingWf) return;
    const next = [...editingWf.steps];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setEditingWf({ ...editingWf, steps: next });
  };

  if (!workspace) {
    return (
      <div className="surface-card rounded-xl border p-10 text-center text-sm text-muted">
        请先创建或导入一个工作空间
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Sub-navigation + Server Target Bar */}
      {!servicesOnly && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900/60 p-1 text-xs">
            <button
              onClick={() => setSubTab("services")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium cursor-pointer ${
                subTab === "services" ? "bg-sky-600 text-white" : "text-muted hover:text-slate-100"
              }`}
            >
              <Rocket className="h-3.5 w-3.5" />
              服务清单发布（宿主机原生）
            </button>
            <button
              onClick={() => setSubTab("workflows")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium cursor-pointer ${
                subTab === "workflows" ? "bg-sky-600 text-white" : "text-muted hover:text-slate-100"
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              自定义发布流程 ({workflows.length})
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted">目标主机：</span>
            <select
              value={selectedServerId}
              onChange={(e) => setSelectedServerId(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs outline-none focus:border-sky-500"
            >
              {boundServers.length === 0 && <option value="">（当前环境暂无绑定主机）</option>}
              {boundServers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.host}:{s.port})
                </option>
              ))}
            </select>
            <button
              onClick={() => refreshRemoteStatus(false)}
              disabled={!selectedServerId || loadingStatus}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingStatus ? "animate-spin" : ""}`} />
              刷新远端状态
            </button>
          </div>
        </div>
      )}

      {servicesOnly && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="text-muted">
            服务清单模式适合批量构建、原子发布与集中启停同一空间内的多个微应用/微服务（如 ProKeeper 案例）。
          </div>
          <button
            onClick={() => refreshRemoteStatus(false)}
            disabled={!selectedServerId || loadingStatus}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs hover:bg-slate-800 disabled:opacity-40 cursor-pointer shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingStatus ? "animate-spin" : ""}`} />
            刷新远端状态
          </button>
        </div>
      )}

      {/* TAB 1: Native Service List Deployment */}
      {subTab === "services" && (
        <div className="space-y-4">
          {/* Action Control Card */}
          <div className="surface-card rounded-xl border p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() =>
                    setSelectedIds(services.filter((s) => !s.optional).map((s) => s.id))
                  }
                  className="rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  默认全套 ({services.filter((s) => !s.optional).length})
                </button>
                <button
                  onClick={() =>
                    setSelectedIds(
                      services
                        .filter((s) => s.category === "backend" && !s.optional)
                        .map((s) => s.id)
                    )
                  }
                  className="rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  仅后端
                </button>
                <button
                  onClick={() =>
                    setSelectedIds(services.filter((s) => s.category === "frontend").map((s) => s.id))
                  }
                  className="rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  仅前端
                </button>
                <button
                  onClick={() => setSelectedIds([])}
                  className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-muted hover:bg-slate-800 cursor-pointer"
                >
                  清空
                </button>
                <span className="ml-1 text-xs text-sky-400">已选 {selectedIds.length} 项</span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  placeholder="版本号（留空自动按时间戳）"
                  className="w-48 rounded-lg border border-slate-700 bg-slate-900/70 px-2.5 py-1.5 text-xs font-mono outline-none focus:border-sky-500"
                />
                <button
                  onClick={() => handlePreview(false)}
                  disabled={selectedIds.length === 0 || !!conflictWarning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  <Eye className="h-3.5 w-3.5" />
                  发布前预览
                </button>
                <button
                  onClick={() => executeDeploy(true)}
                  disabled={selectedIds.length === 0 || !!conflictWarning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-300 hover:bg-indigo-500/25 disabled:opacity-40 cursor-pointer"
                >
                  <Package className="h-3.5 w-3.5" />
                  仅打离线包
                </button>
                <button
                  onClick={() =>
                    guardProdAction(
                      `发布 ${selectedIds.length} 个服务`,
                      `目标环境「${environment?.name}」，发布服务：${selectedIds.join(", ")}`,
                      () => executeDeploy(false)
                    )
                  }
                  disabled={selectedIds.length === 0 || !selectedServerId || !!conflictWarning}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-40 cursor-pointer"
                >
                  <Rocket className="h-3.5 w-3.5" />
                  一键构建并发布
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/70 pt-3 text-xs">
              <div className="flex flex-wrap items-center gap-4 text-muted">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipBuild}
                    onChange={(e) => setSkipBuild(e.target.checked)}
                    className="accent-sky-500"
                  />
                  跳过本地构建（复用已有产物）
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncConfig}
                    onChange={(e) => setSyncConfig(e.target.checked)}
                    className="accent-sky-500"
                  />
                  首次自动同步配置模板
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={updateNginx}
                    onChange={(e) => setUpdateNginx(e.target.checked)}
                    className="accent-sky-500"
                  />
                  自动渲染并重载 Nginx 路由
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowPlaceholder}
                    onChange={(e) => setAllowPlaceholder(e.target.checked)}
                    className="accent-sky-500"
                  />
                  允许占位符配置启动
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={handleShowMicroApps}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  微前端 JSON
                </button>
                <button
                  onClick={() => handleServiceAction("health", "all")}
                  disabled={!selectedServerId}
                  className="rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  健康巡检
                </button>
                <button
                  onClick={() => handleServiceAction("nginx-reload", "all")}
                  disabled={!selectedServerId}
                  className="rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  重载 Nginx
                </button>
                <button
                  onClick={() => handleServiceAction("restart", "all")}
                  disabled={!selectedServerId}
                  className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300 hover:bg-amber-500/20 disabled:opacity-40 cursor-pointer"
                >
                  重启全部后端
                </button>
              </div>
            </div>

            {conflictWarning && (
              <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {conflictWarning}
              </div>
            )}

            {boundServers.length === 0 && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <span>当前环境暂无可用服务器，请先添加并绑定目标主机后再发布。</span>
                <button
                  onClick={() => onNavigate("servers")}
                  className="shrink-0 rounded-md bg-amber-500/20 px-2.5 py-1 font-medium text-amber-200 hover:bg-amber-500/30 cursor-pointer"
                >
                  前往服务器管家 →
                </button>
              </div>
            )}

            {hostInitialized === false && selectedServerId && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-200">
                <span>
                  目标主机尚未初始化宿主机目录与 Nginx 网关（首次发布也会自动初始化，也可现在提前初始化）。
                </span>
                <button
                  onClick={handleInitCurrentHost}
                  className="shrink-0 rounded-md bg-indigo-600 px-3 py-1 font-medium text-white hover:bg-indigo-500 cursor-pointer"
                >
                  一键初始化宿主机
                </button>
              </div>
            )}

            {statusError && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                <span className="truncate">连接目标主机失败：{statusError}</span>
                <button
                  onClick={() => onNavigate("servers")}
                  className="shrink-0 rounded-md border border-rose-500/40 px-2.5 py-1 text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                >
                  检查主机配置
                </button>
              </div>
            )}
          </div>

          {/* Services Table */}
          <div className="surface-card overflow-x-auto rounded-xl border">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="border-b border-slate-800/80 bg-slate-900/50 text-muted">
                <tr>
                  <th className="w-10 px-3 py-2.5">选</th>
                  <th className="px-3 py-2.5">服务 ID / 名称</th>
                  <th className="px-3 py-2.5">分类 / 类型</th>
                  <th className="px-3 py-2.5">端口 / 挂载</th>
                  <th className="px-3 py-2.5">远端状态</th>
                  <th className="px-3 py-2.5">当前版本</th>
                  <th className="px-3 py-2.5 text-right">快捷运维</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {services.map((svc) => {
                  const checked = selectedIds.includes(svc.id);
                  const st = remoteStatus[svc.id];
                  return (
                    <tr
                      key={svc.id}
                      className={`hover:bg-slate-800/30 ${checked ? "bg-sky-500/5" : ""}`}
                    >
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedIds((prev) => [...prev, svc.id]);
                            } else {
                              setSelectedIds((prev) => prev.filter((x) => x !== svc.id));
                            }
                          }}
                          className="accent-sky-500 cursor-pointer"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-mono font-medium text-slate-100 flex items-center gap-1.5">
                          {svc.id}
                          {svc.optional && (
                            <span className="rounded bg-slate-700/80 px-1.5 py-0.2 text-[10px] text-slate-300">
                              可选
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-muted">{svc.name}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            svc.category === "backend"
                              ? "bg-indigo-500/15 text-indigo-300"
                              : "bg-teal-500/15 text-teal-300"
                          }`}
                        >
                          {svc.category}
                        </span>
                        <span className="ml-1.5 text-[11px] text-muted">{svc.type}</span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-muted">
                        {svc.category === "backend"
                          ? `${st?.port || svc.port || "-"}${
                              svc.socketio_port ? ` / IO:${svc.socketio_port}` : ""
                            }`
                          : svc.mount_path || "/"}
                      </td>
                      <td className="px-3 py-2.5">
                        {st ? (
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`inline-block h-2 w-2 rounded-full ${
                                st.state === "active" || st.state === "deployed"
                                  ? "bg-emerald-400"
                                  : st.state === "not-installed"
                                  ? "bg-slate-500"
                                  : "bg-rose-400"
                              }`}
                            />
                            <span>{st.state}</span>
                            {st.config_status === "placeholder" && (
                              <span className="rounded bg-amber-500/20 px-1 text-[10px] text-amber-300">
                                待配参数
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-muted">未刷新</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-300">
                        {st?.current_version || "-"}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            onClick={() =>
                              guardProdAction(
                                `单发服务 ${svc.id}`,
                                `目标环境「${environment?.name}」，仅构建并发布 ${svc.id}`,
                                () => executeDeploy(false, [svc.id])
                              )
                            }
                            disabled={!selectedServerId}
                            title="一键构建并发布此项"
                            className="inline-flex items-center gap-1 rounded-md bg-sky-600/20 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-600/35 disabled:opacity-30 cursor-pointer"
                          >
                            <Rocket className="h-3 w-3" />
                            发布
                          </button>
                          {svc.category === "backend" && (
                            <>
                              <button
                                onClick={() => handleServiceAction("restart", svc.id)}
                                disabled={!selectedServerId}
                                title="重启服务"
                                className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] text-emerald-300 hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                              >
                                <Play className="h-3 w-3" />
                                重启
                              </button>
                              <button
                                onClick={() => handleServiceAction("stop", svc.id)}
                                disabled={!selectedServerId}
                                title="停止服务"
                                className="rounded p-1 text-rose-400 hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                              >
                                <Square className="h-3.5 w-3.5" />
                              </button>
                              <button
                                onClick={() => handleViewLogs(svc.id)}
                                disabled={!selectedServerId}
                                title="查看日志"
                                className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] text-sky-300 hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                              >
                                <ScrollText className="h-3 w-3" />
                                日志
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => handleServiceAction("rollback", svc.id)}
                            disabled={!selectedServerId}
                            title="回滚至上一版本"
                            className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] text-amber-300 hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            回滚
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: Custom Workflows (Visual <-> YAML) */}
      {subTab === "workflows" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left Workflow List */}
          <div className="surface-card rounded-xl border p-3 lg:col-span-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">空间自定义流程</span>
              <button
                onClick={() => {
                  setEditingWf({
                    id: "",
                    workspace_id: workspace.id,
                    name: "新自定义发布流程",
                    description: "",
                    steps: [],
                    variables: {},
                  });
                  setWfMode("visual");
                }}
                className="inline-flex items-center gap-1 rounded-md bg-sky-600/20 px-2.5 py-1 text-xs text-sky-300 hover:bg-sky-600/30 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                新建空白
              </button>
            </div>

            <div className="space-y-1.5">
              {workflows.map((wf) => (
                <div
                  key={wf.id}
                  onClick={() => {
                    setEditingWf(wf);
                    setWfMode("visual");
                  }}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs cursor-pointer ${
                    editingWf?.id === wf.id
                      ? "border-sky-500/60 bg-sky-500/10"
                      : "border-slate-800/80 hover:bg-slate-800/40"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{wf.name}</div>
                    <div className="text-[11px] text-muted">{wf.steps.length} 个步骤</div>
                  </div>
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      const ok = await onConfirm({
                        title: "删除自定义流程",
                        message: `确认删除自定义发布流程「${wf.name}」？`,
                        confirmLabel: "确认删除",
                        danger: true,
                      });
                      if (!ok) return;
                      try {
                        await api.deleteWorkflow(wf.id);
                        if (editingWf?.id === wf.id) setEditingWf(null);
                        await onRefreshAll();
                        onToast("流程已删除");
                      } catch (err: any) {
                        onToast(err.message, "err");
                      }
                    }}
                    className="rounded p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="border-t border-slate-800 pt-3">
              <div className="mb-2 text-[11px] font-medium text-muted">从内置模板快速创建</div>
              <div className="space-y-1.5">
                {wfTemplates.map((tpl) => (
                  <button
                    key={tpl.id}
                    onClick={() => {
                      setEditingWf({
                        ...tpl,
                        id: "",
                        workspace_id: workspace.id,
                      });
                      setWfMode("visual");
                    }}
                    className="w-full rounded-lg border border-dashed border-slate-700/80 px-2.5 py-2 text-left text-xs hover:border-sky-500/50 hover:bg-slate-800/40 cursor-pointer"
                  >
                    <div className="font-medium text-slate-200">{tpl.name}</div>
                    <div className="mt-0.5 text-[11px] text-muted line-clamp-2">
                      {tpl.description}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right Workflow Editor */}
          <div className="surface-card rounded-xl border p-4 lg:col-span-8">
            {!editingWf ? (
              <div className="py-16 text-center text-xs text-muted">
                从左侧选择一个已有流程，或基于模板新建自定义发布流程
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <div className="flex-1 min-w-[200px]">
                    <input
                      value={editingWf.name}
                      onChange={(e) => setEditingWf({ ...editingWf, name: e.target.value })}
                      className="w-full bg-transparent text-base font-semibold outline-none border-b border-transparent focus:border-sky-500"
                    />
                    <input
                      value={editingWf.description}
                      onChange={(e) => setEditingWf({ ...editingWf, description: e.target.value })}
                      placeholder="填写流程说明..."
                      className="mt-1 w-full bg-transparent text-xs text-muted outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="inline-flex rounded-md border border-slate-700 p-0.5 text-[11px]">
                      <button
                        onClick={() => switchWfMode("visual")}
                        className={`rounded px-2.5 py-1 cursor-pointer ${
                          wfMode === "visual" ? "bg-slate-700 text-white" : "text-muted"
                        }`}
                      >
                        可视化编排
                      </button>
                      <button
                        onClick={() => switchWfMode("yaml")}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 cursor-pointer ${
                          wfMode === "yaml" ? "bg-slate-700 text-white" : "text-muted"
                        }`}
                      >
                        <FileCode2 className="h-3 w-3" />
                        YAML
                      </button>
                    </div>
                    <button
                      onClick={() => handleSaveWorkflow(false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      保存
                    </button>
                    <button
                      onClick={handleRunWorkflow}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {editingWf.id ? "运行流程" : "保存并运行"}
                    </button>
                  </div>
                </div>

                {/* Variable Cheat Sheet + Version Override */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/60 px-3 py-2 text-[11px] text-muted">
                  <div className="font-mono">
                    可用变量：{"{{workspace.repo_root}}"} · {"{{env.deploy_root}}"} ·{" "}
                    {"{{env.gateway_port}}"} · {"{{server.host}}"} · {"{{vars.version}}"}
                  </div>
                  <input
                    value={wfRunVersion}
                    onChange={(e) => setWfRunVersion(e.target.value)}
                    placeholder="运行版本号（可选）"
                    className="w-40 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] font-mono outline-none"
                  />
                </div>

                {wfMode === "yaml" ? (
                  <textarea
                    value={yamlText}
                    onChange={(e) => setYamlText(e.target.value)}
                    rows={20}
                    spellCheck={false}
                    className="w-full rounded-lg border border-slate-700 bg-[#070b12] p-3 font-mono text-xs leading-5 text-sky-200 outline-none focus:border-sky-500"
                  />
                ) : (
                  <div className="space-y-3">
                    {editingWf.steps.map((step, idx) => (
                      <div
                        key={step.id + idx}
                        className={`rounded-xl border p-3.5 ${
                          step.enabled
                            ? "border-slate-700/80 bg-slate-900/40"
                            : "border-slate-800/50 bg-slate-900/20 opacity-60"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-1">
                            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-sky-500/20 text-[11px] font-bold text-sky-300">
                              {idx + 1}
                            </span>
                            <input
                              type="checkbox"
                              checked={step.enabled}
                              onChange={(e) => {
                                const steps = [...editingWf.steps];
                                steps[idx] = { ...step, enabled: e.target.checked };
                                setEditingWf({ ...editingWf, steps });
                              }}
                              className="accent-sky-500"
                            />
                            <input
                              value={step.name}
                              onChange={(e) => {
                                const steps = [...editingWf.steps];
                                steps[idx] = { ...step, name: e.target.value };
                                setEditingWf({ ...editingWf, steps });
                              }}
                              className="flex-1 bg-transparent text-xs font-semibold outline-none"
                            />
                            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                              {step.type}
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => moveStep(idx, -1)}
                              className="rounded p-1 hover:bg-slate-800 cursor-pointer"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => moveStep(idx, 1)}
                              className="rounded p-1 hover:bg-slate-800 cursor-pointer"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() =>
                                setEditingWf({
                                  ...editingWf,
                                  steps: editingWf.steps.filter((_, i) => i !== idx),
                                })
                              }
                              className="rounded p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Step Config Fields */}
                        <div className="mt-3 grid grid-cols-1 gap-2 text-xs">
                          {step.type === "local_shell" && (
                            <>
                              <input
                                value={step.config.cwd || ""}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: { ...step.config, cwd: e.target.value },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="执行目录，如 {{workspace.repo_root}}"
                                className="rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                              <textarea
                                rows={2}
                                value={step.config.command || ""}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: { ...step.config, command: e.target.value },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="本地 Shell 命令"
                                className="rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                            </>
                          )}
                          {step.type === "ssh_exec" && (
                            <>
                              <label className="flex items-center gap-1.5 text-[11px] text-muted">
                                <input
                                  type="checkbox"
                                  checked={!!step.config.use_sudo}
                                  onChange={(e) => {
                                    const steps = [...editingWf.steps];
                                    steps[idx] = {
                                      ...step,
                                      config: { ...step.config, use_sudo: e.target.checked },
                                    };
                                    setEditingWf({ ...editingWf, steps });
                                  }}
                                />
                                使用 sudo 提权执行
                              </label>
                              <textarea
                                rows={3}
                                value={step.config.script || ""}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: { ...step.config, script: e.target.value },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="远端 Bash 脚本"
                                className="rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                            </>
                          )}
                          {step.type === "archive_package" && (
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                value={step.config.source_path || ""}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: { ...step.config, source_path: e.target.value },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="源产物目录或文件"
                                className="rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                              <input
                                value={step.config.package_name || ""}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: { ...step.config, package_name: e.target.value },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="归档包名（不含 .tar.gz）"
                                className="rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                            </div>
                          )}
                          {step.type === "sftp_upload" && (
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                value={step.config.local_path || ""}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: { ...step.config, local_path: e.target.value },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="本地文件路径"
                                className="rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                              <input
                                value={step.config.remote_path || ""}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: { ...step.config, remote_path: e.target.value },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="远端目标路径"
                                className="rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                            </div>
                          )}
                          {step.type === "http_health_check" && (
                            <div className="grid grid-cols-3 gap-2">
                              <input
                                value={step.config.url || ""}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: { ...step.config, url: e.target.value },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="探活 URL"
                                className="col-span-2 rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                              <input
                                type="number"
                                value={step.config.expect_status || 200}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: {
                                      ...step.config,
                                      expect_status: Number(e.target.value) || 200,
                                    },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                placeholder="期望状态码"
                                className="rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px]"
                              />
                            </div>
                          )}
                          {step.type === "native_host_deploy" && (
                            <div className="space-y-2 text-[11px]">
                              <div className="text-muted">
                                选择要发布的服务（不勾选则默认发布空间全部非可选服务）：
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {services.map((svc) => {
                                  const list: string[] = Array.isArray(step.config.service_ids)
                                    ? step.config.service_ids
                                    : [];
                                  const active = list.includes(svc.id);
                                  return (
                                    <button
                                      key={svc.id}
                                      type="button"
                                      onClick={() => {
                                        const nextIds = active
                                          ? list.filter((x) => x !== svc.id)
                                          : [...list, svc.id];
                                        const steps = [...editingWf.steps];
                                        steps[idx] = {
                                          ...step,
                                          config: { ...step.config, service_ids: nextIds },
                                        };
                                        setEditingWf({ ...editingWf, steps });
                                      }}
                                      className={`rounded-md border px-2 py-0.5 font-mono text-[10px] cursor-pointer ${
                                        active
                                          ? "border-sky-500 bg-sky-500/20 text-sky-200"
                                          : "border-slate-700 text-muted hover:bg-slate-800"
                                      }`}
                                    >
                                      {svc.id}
                                    </button>
                                  );
                                })}
                              </div>
                              <div className="flex flex-wrap gap-4 pt-1 text-muted">
                                {[
                                  { k: "skip_build", label: "跳过本地构建", def: false },
                                  { k: "sync_config", label: "首次同步配置模板", def: true },
                                  { k: "update_nginx", label: "自动重载 Nginx", def: true },
                                  { k: "package_only", label: "仅本地打包", def: false },
                                ].map((opt) => (
                                  <label key={opt.k} className="flex items-center gap-1 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={
                                        step.config[opt.k] !== undefined
                                          ? !!step.config[opt.k]
                                          : opt.def
                                      }
                                      onChange={(e) => {
                                        const steps = [...editingWf.steps];
                                        steps[idx] = {
                                          ...step,
                                          config: { ...step.config, [opt.k]: e.target.checked },
                                        };
                                        setEditingWf({ ...editingWf, steps });
                                      }}
                                      className="accent-sky-500"
                                    />
                                    {opt.label}
                                  </label>
                                ))}
                              </div>
                            </div>
                          )}
                          {step.type === "sleep" && (
                            <div className="flex items-center gap-2 text-[11px]">
                              <span className="text-muted">等待秒数：</span>
                              <input
                                type="number"
                                min={1}
                                value={step.config.seconds ?? 3}
                                onChange={(e) => {
                                  const steps = [...editingWf.steps];
                                  steps[idx] = {
                                    ...step,
                                    config: {
                                      ...step.config,
                                      seconds: Math.max(1, Number(e.target.value) || 1),
                                    },
                                  };
                                  setEditingWf({ ...editingWf, steps });
                                }}
                                className="w-24 rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1 font-mono"
                              />
                              <span className="text-muted">秒</span>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}

                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <span className="text-xs text-muted flex items-center gap-1">
                        <Wrench className="h-3.5 w-3.5" /> 添加步骤：
                      </span>
                      {STEP_TYPES.map((st) => (
                        <button
                          key={st.value}
                          onClick={() => addWorkflowStep(st.value)}
                          className="rounded-md border border-dashed border-slate-700 px-2.5 py-1 text-[11px] hover:border-sky-500 hover:text-sky-300 cursor-pointer"
                        >
                          + {st.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Preview Plan Modal */}
      {preview && (
        <div
          onClick={() => setPreview(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card max-h-[85vh] w-full max-w-3xl overflow-auto rounded-xl border border-slate-700 p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">发布前演练预览（Plan）</h3>
              <button
                onClick={() => setPreview(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-muted">
              空间：{preview.workspace_name} · 环境：{preview.env_name} · 主机：{preview.server_name} (
              {preview.server_host || "local"}) · 根目录：{preview.deploy_root} · 版本：{preview.version}
            </p>
            {preview.warnings.length > 0 && (
              <div className="mt-3 space-y-1.5">
                {preview.warnings.map((w, i) => (
                  <div
                    key={i}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
                  >
                    ⚠ {w}
                  </div>
                ))}
              </div>
            )}
            <div className="mt-4 space-y-2">
              {preview.items.map((it, idx) => (
                <div
                  key={it.service_id}
                  className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs"
                >
                  <div className="flex justify-between font-medium">
                    <span>
                      {idx + 1}. {it.service_id}（{it.name}）
                    </span>
                    <span className="font-mono text-sky-400">
                      {it.port ? `:${it.port}` : it.route_summary || it.type}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-muted truncate">
                    构建：{it.build_cmd || "(无)"}
                  </div>
                  <div className="font-mono text-[11px] text-muted truncate">
                    产物：{it.artifact}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setPreview(null)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
              >
                关闭
              </button>
              <button
                onClick={() =>
                  guardProdAction(
                    `发布 ${preview.items.length} 个服务 @ ${preview.version}`,
                    `目标环境「${preview.env_name}」，主机 ${preview.server_host}`,
                    () => executeDeploy(preview.package_only)
                  )
                }
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 cursor-pointer"
              >
                确认并开始执行
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MicroApps JSON Modal */}
      {microAppsModal && (
        <div
          onClick={() => setMicroAppsModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card w-full max-w-2xl rounded-xl border border-slate-700 p-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">微前端配置 JSON（可直接粘贴到平台项目管理）</h3>
              <button
                onClick={async () => {
                  const ok = await copyToClipboard(microAppsModal);
                  onToast(ok ? "已复制微前端配置 JSON" : "复制失败", ok ? "ok" : "err");
                }}
                className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1 text-xs text-white cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" />
                一键复制
              </button>
            </div>
            <pre className="mt-3 max-h-[60vh] overflow-auto rounded-lg bg-[#070b12] p-3 font-mono text-xs text-emerald-300">
              {microAppsModal}
            </pre>
            <div className="mt-4 flex justify-end">
              <button
                onClick={() => setMicroAppsModal(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs cursor-pointer"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Service Logs Modal */}
      {logsModal && (
        <div
          onClick={() => setLogsModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card flex h-[80vh] w-full max-w-4xl flex-col rounded-xl border border-slate-700 p-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="text-sm font-semibold font-mono">
                远端服务日志：{logsModal.serviceId}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => handleViewLogs(logsModal.serviceId)}
                  className="rounded border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  刷新
                </button>
                <button
                  onClick={() => setLogsModal(null)}
                  className="rounded border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  关闭
                </button>
              </div>
            </div>
            <pre className="mt-3 flex-1 overflow-auto rounded-lg bg-[#070b12] p-3 font-mono text-[11px] leading-5 text-slate-300 whitespace-pre-wrap break-all">
              {logsModal.text}
            </pre>
          </div>
        </div>
      )}

      <ConfirmProdModal
        open={confirmState.open}
        envName={environment?.name || "生产环境"}
        actionLabel={confirmState.actionLabel}
        summary={confirmState.summary}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
        onConfirm={confirmState.onConfirm}
      />
    </div>
  );
};
