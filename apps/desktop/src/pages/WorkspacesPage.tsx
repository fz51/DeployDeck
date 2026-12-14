import React, { useState } from "react";
import {
  Boxes,
  Edit3,
  FolderOpen,
  Layers,
  Plus,
  Rocket,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { api, pickDirectory } from "../lib/api";
import type { ConfirmDialogOptions } from "../components/ConfirmDialog";
import type { Environment, Server, Service, Workspace } from "../lib/types";

interface Props {
  workspace: Workspace | null;
  workspaces: Workspace[];
  environments: Environment[];
  services: Service[];
  servers: Server[];
  onSelectWorkspace: (id: string) => void;
  onRefreshAll: () => Promise<void>;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

export const WorkspacesPage: React.FC<Props> = ({
  workspace,
  workspaces,
  environments,
  services,
  servers,
  onSelectWorkspace,
  onRefreshAll,
  onConfirm,
  onToast,
}) => {
  // Workspace modal
  const [wsModal, setWsModal] = useState(false);
  const [wsEdit, setWsEdit] = useState<Partial<Workspace>>({});
  const [wsIsEdit, setWsIsEdit] = useState(false);

  // Environment modal
  const [envModal, setEnvModal] = useState(false);
  const [envEdit, setEnvEdit] = useState<Partial<Environment>>({});
  const [envIsEdit, setEnvIsEdit] = useState(false);
  const [envVarsText, setEnvVarsText] = useState("");

  // Service modal
  const [svcModal, setSvcModal] = useState(false);
  const [svcEdit, setSvcEdit] = useState<Partial<Service>>({});
  const [svcIsEdit, setSvcIsEdit] = useState(false);

  // ProKeeper preset import
  const [importModal, setImportModal] = useState(false);
  const [pkRepo, setPkRepo] = useState("/Users/fangzhi/Dev/prokeeper/prokeeper-platform");
  const [pkName, setPkName] = useState("ProKeeper Platform");

  const saveWorkspace = async () => {
    try {
      const res = wsIsEdit && wsEdit.id
        ? await api.updateWorkspace(wsEdit.id, wsEdit)
        : await api.createWorkspace(wsEdit);
      setWsModal(false);
      await onRefreshAll();
      onSelectWorkspace(res.workspace.id);
      onToast(wsIsEdit ? "工作空间已更新" : "工作空间已创建");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const openEnvModal = (env?: Environment) => {
    if (env) {
      setEnvEdit({ ...env });
      setEnvIsEdit(true);
      setEnvVarsText(
        Object.entries(env.variables || {})
          .map(([k, v]) => `${k}=${v}`)
          .join("\n")
      );
    } else {
      setEnvEdit({
        workspace_id: workspace?.id || "",
        name: "",
        code: "staging",
        env_type: "staging",
        color: "#f59e0b",
        protected: false,
        require_confirm: false,
        deploy_root: "/opt/prokeeper",
        gateway_port: 80,
        run_user: "root",
        server_ids: [],
        variables: {},
        notes: "",
      });
      setEnvIsEdit(false);
      setEnvVarsText("");
    }
    setEnvModal(true);
  };

  const saveEnv = async () => {
    if (!workspace) return;
    const vars: Record<string, string> = {};
    for (const raw of envVarsText.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx > 0) {
        vars[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    }
    try {
      const payload = { ...envEdit, workspace_id: workspace.id, variables: vars };
      if (envIsEdit && payload.id) {
        await api.updateEnvironment(payload.id, payload);
      } else {
        await api.createEnvironment(payload);
      }
      setEnvModal(false);
      await onRefreshAll();
      onToast(envIsEdit ? "环境配置已更新" : "隔离环境已创建");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const openServiceModal = (svc?: Service) => {
    if (svc) {
      setSvcEdit({ ...svc });
      setSvcIsEdit(true);
    } else {
      setSvcEdit({
        workspace_id: workspace?.id || "",
        id: "",
        name: "",
        group: "custom",
        category: "backend",
        type: "java-jar",
        description: "",
        repo_dir: ".",
        build_cmd: "mvn clean package -DskipTests",
        artifact_dir: "",
        artifact_file: "target/app.jar",
        service_name: "",
        port: 8080,
        jvm_opts: "-Xms256m -Xmx512m",
        mount_mode: "subpath",
        mount_path: "",
      });
      setSvcIsEdit(false);
    }
    setSvcModal(true);
  };

  const saveService = async () => {
    if (!workspace) return;
    try {
      await api.saveService({ ...svcEdit, workspace_id: workspace.id }, svcIsEdit);
      setSvcModal(false);
      await onRefreshAll();
      onToast(svcIsEdit ? "服务配置已更新" : "服务已添加");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  return (
    <div className="space-y-5">
      {/* Workspaces Bar */}
      <div className="surface-card rounded-xl border p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold">工作空间列表 ({workspaces.length})</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setImportModal(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25 cursor-pointer"
            >
              <Rocket className="h-3.5 w-3.5" />
              导入 ProKeeper 模板
            </button>
            <button
              onClick={() => {
                setWsEdit({ name: "", description: "", repo_root: "" });
                setWsIsEdit(false);
                setWsModal(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新建工作空间
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {workspaces.map((ws) => {
            const active = workspace?.id === ws.id;
            return (
              <div
                key={ws.id}
                onClick={() => onSelectWorkspace(ws.id)}
                className={`rounded-xl border p-3.5 text-xs cursor-pointer transition ${
                  active
                    ? "border-sky-500 bg-sky-500/10"
                    : "border-slate-800 bg-slate-900/40 hover:bg-slate-800/40"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm truncate">{ws.name}</div>
                    <div className="mt-0.5 text-[11px] text-muted line-clamp-2">
                      {ws.description || "无描述"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setWsEdit({ ...ws });
                        setWsIsEdit(true);
                        setWsModal(true);
                      }}
                      className="rounded p-1 hover:bg-slate-800 cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        const ok = await onConfirm({
                          title: "删除工作空间",
                          message: `确认删除工作空间「${ws.name}」及其所有隔离环境、服务清单与自定义流程？`,
                          confirmLabel: "确认删除",
                          danger: true,
                        });
                        if (!ok) return;
                        try {
                          await api.deleteWorkspace(ws.id);
                          await onRefreshAll();
                          onToast("工作空间已删除");
                        } catch (err: any) {
                          onToast(err.message, "err");
                        }
                      }}
                      className="rounded p-1 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="mt-2 truncate font-mono text-[11px] text-muted">
                  仓库：{ws.repo_root || "(按服务各自路径)"}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Environments under Active Workspace */}
      {workspace && (
        <div className="surface-card rounded-xl border p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-semibold">
                隔离环境泳道 — {workspace.name} ({environments.length})
              </h2>
            </div>
            <button
              onClick={() => openEnvModal()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新增环境（测试 / 生产 / 客户现场）
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {environments.map((env) => (
              <div
                key={env.id}
                className="rounded-xl border border-slate-800 bg-slate-900/40 p-3.5 text-xs"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: env.color }}
                    />
                    <span className="font-semibold text-sm">{env.name}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px]">
                      {env.env_type}
                    </span>
                    {env.protected && (
                      <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">
                        防误触保护
                      </span>
                    )}
                  </div>
                  <div className="flex gap-1">
                    <button
                      onClick={() => openEnvModal(env)}
                      className="rounded p-1 hover:bg-slate-800 cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={async () => {
                        const ok = await onConfirm({
                          title: "删除隔离环境",
                          message: `确认删除环境「${env.name}」？（不会删除主机池里的服务器节点）`,
                          confirmLabel: "确认删除",
                          danger: true,
                        });
                        if (!ok) return;
                        try {
                          await api.deleteEnvironment(env.id);
                          await onRefreshAll();
                          onToast("环境已删除");
                        } catch (err: any) {
                          onToast(err.message, "err");
                        }
                      }}
                      className="rounded p-1 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="mt-2 space-y-1 text-[11px] text-muted font-mono">
                  <div>
                    部署目录：{env.deploy_root} · 网关 :{env.gateway_port} · 运行用户 {env.run_user}
                  </div>
                  <div>
                    绑定主机：{env.server_ids.length} 台 · 环境变量：
                    {Object.keys(env.variables || {}).length} 项
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Services under Active Workspace */}
      {workspace && (
        <div className="surface-card rounded-xl border p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Boxes className="h-4 w-4 text-indigo-400" />
              <h2 className="text-sm font-semibold">
                空间交付服务清单 — {workspace.name} ({services.length})
              </h2>
            </div>
            <button
              onClick={() => openServiceModal()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新增服务（支持任意项目）
            </button>
          </div>

          <div className="overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-muted">
                <tr>
                  <th className="py-2 px-2">服务 ID / 名称</th>
                  <th className="py-2 px-2">分类 / 类型</th>
                  <th className="py-2 px-2">构建命令</th>
                  <th className="py-2 px-2">产物路径</th>
                  <th className="py-2 px-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {services.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-800/30">
                    <td className="py-2 px-2">
                      <div className="font-mono font-medium">{s.id}</div>
                      <div className="text-[11px] text-muted">{s.name}</div>
                    </td>
                    <td className="py-2 px-2 text-muted">
                      {s.category} / {s.type}
                    </td>
                    <td className="py-2 px-2 font-mono text-[11px] text-muted max-w-xs truncate">
                      {s.build_cmd}
                    </td>
                    <td className="py-2 px-2 font-mono text-[11px] text-muted max-w-xs truncate">
                      {s.artifact_file || s.artifact_dir || "-"}
                    </td>
                    <td className="py-2 px-2 text-right space-x-1">
                      <button
                        onClick={() => openServiceModal(s)}
                        className="rounded p-1 hover:bg-slate-800 cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={async () => {
                          const ok = await onConfirm({
                            title: "删除服务定义",
                            message: `确认从空间清单中移除服务「${s.id}」(${s.name})？`,
                            confirmLabel: "确认删除",
                            danger: true,
                          });
                          if (!ok) return;
                          try {
                            await api.deleteService(workspace.id, s.id);
                            await onRefreshAll();
                            onToast("服务已删除");
                          } catch (err: any) {
                            onToast(err.message, "err");
                          }
                        }}
                        className="rounded p-1 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Import ProKeeper Modal */}
      {importModal && (
        <div
          onClick={() => setImportModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card w-full max-w-lg rounded-xl border border-slate-700 p-5 text-xs space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">一键导入 ProKeeper Platform 官方空间</h3>
              <button
                onClick={() => setImportModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-muted">空间名称</label>
              <input
                value={pkName}
                onChange={(e) => setPkName(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-muted">本地仓库根目录</label>
              <div className="flex gap-2">
                <input
                  value={pkRepo}
                  onChange={(e) => setPkRepo(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
                <button
                  onClick={async () => {
                    const dir = await pickDirectory("选择 ProKeeper 仓库目录");
                    if (dir) setPkRepo(dir);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  浏览
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setImportModal(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={async () => {
                  try {
                    const res = await api.importProKeeperPreset(pkRepo, pkName);
                    setImportModal(false);
                    await onRefreshAll();
                    onSelectWorkspace(res.workspace.id);
                    onToast("导入成功");
                  } catch (e: any) {
                    onToast(e.message, "err");
                  }
                }}
                className="rounded-lg bg-sky-600 px-4 py-1.5 font-medium text-white cursor-pointer"
              >
                立即导入
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Workspace Modal */}
      {wsModal && (
        <div
          onClick={() => setWsModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card w-full max-w-lg rounded-xl border border-slate-700 p-5 text-xs space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{wsIsEdit ? "编辑工作空间" : "新建工作空间"}</h3>
              <button
                onClick={() => setWsModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-muted">空间名称 *</label>
              <input
                value={wsEdit.name || ""}
                onChange={(e) => setWsEdit({ ...wsEdit, name: e.target.value })}
                placeholder="例如：电商核心系统"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-muted">默认本地代码仓库根目录（可选）</label>
              <div className="flex gap-2">
                <input
                  value={wsEdit.repo_root || ""}
                  onChange={(e) => setWsEdit({ ...wsEdit, repo_root: e.target.value })}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
                <button
                  onClick={async () => {
                    const dir = await pickDirectory("选择仓库目录");
                    if (dir) setWsEdit({ ...wsEdit, repo_root: dir });
                  }}
                  className="rounded-lg border border-slate-700 px-2.5 py-1.5 cursor-pointer"
                >
                  浏览
                </button>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-muted">描述</label>
              <textarea
                rows={2}
                value={wsEdit.description || ""}
                onChange={(e) => setWsEdit({ ...wsEdit, description: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setWsModal(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={saveWorkspace}
                className="rounded-lg bg-sky-600 px-4 py-1.5 font-medium text-white cursor-pointer"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Environment Modal */}
      {envModal && (
        <div
          onClick={() => setEnvModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card max-h-[90vh] w-full max-w-xl overflow-auto rounded-xl border border-slate-700 p-5 text-xs space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{envIsEdit ? "编辑隔离环境" : "新增隔离环境"}</h3>
              <button
                onClick={() => setEnvModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-muted">环境名称 *</label>
                <input
                  value={envEdit.name || ""}
                  onChange={(e) => setEnvEdit({ ...envEdit, name: e.target.value })}
                  placeholder="如：生产环境 / 客户A工厂"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">环境类型</label>
                <select
                  value={envEdit.env_type || "test"}
                  onChange={(e) => {
                    const t = e.target.value;
                    const color =
                      t === "prod"
                        ? "#ef4444"
                        : t === "staging"
                        ? "#f59e0b"
                        : t === "site"
                        ? "#8b5cf6"
                        : t === "dev"
                        ? "#3b82f6"
                        : "#10b981";
                    setEnvEdit({
                      ...envEdit,
                      env_type: t,
                      code: t,
                      color,
                      protected: t === "prod" ? true : envEdit.protected,
                    });
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                >
                  <option value="dev">开发 (dev)</option>
                  <option value="test">测试 (test)</option>
                  <option value="staging">预发 (staging)</option>
                  <option value="prod">生产 (prod)</option>
                  <option value="site">客户现场 (site)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-muted">宿主机部署根目录</label>
                <input
                  value={envEdit.deploy_root || "/opt/prokeeper"}
                  onChange={(e) => setEnvEdit({ ...envEdit, deploy_root: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-muted">网关端口</label>
                  <input
                    type="number"
                    value={envEdit.gateway_port || 80}
                    onChange={(e) =>
                      setEnvEdit({ ...envEdit, gateway_port: Number(e.target.value) || 80 })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-muted">运行用户</label>
                  <input
                    value={envEdit.run_user || "root"}
                    onChange={(e) => setEnvEdit({ ...envEdit, run_user: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="flex gap-4">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!envEdit.protected}
                  onChange={(e) =>
                    setEnvEdit({
                      ...envEdit,
                      protected: e.target.checked,
                      require_confirm: e.target.checked,
                    })
                  }
                  className="accent-rose-500"
                />
                开启受保护环境防误触（发布/重启/回滚需输入环境名确认）
              </label>
            </div>

            <div>
              <label className="mb-1 block text-muted">绑定服务器（多选）</label>
              <div className="flex flex-wrap gap-2">
                {servers.map((s) => {
                  const checked = (envEdit.server_ids || []).includes(s.id);
                  return (
                    <label
                      key={s.id}
                      className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 cursor-pointer ${
                        checked
                          ? "border-sky-500 bg-sky-500/15 text-sky-200"
                          : "border-slate-700 text-muted"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const cur = envEdit.server_ids || [];
                          setEnvEdit({
                            ...envEdit,
                            server_ids: e.target.checked
                              ? [...cur, s.id]
                              : cur.filter((x) => x !== s.id),
                          });
                        }}
                        className="accent-sky-500"
                      />
                      {s.name} ({s.host})
                    </label>
                  );
                })}
                {servers.length === 0 && <span className="text-muted">请先在服务器管家添加主机</span>}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-muted">环境专属变量（每行 KEY=VALUE）</label>
              <textarea
                rows={4}
                value={envVarsText}
                onChange={(e) => setEnvVarsText(e.target.value)}
                placeholder={"KEEP_RELEASES=5\nSPRING_PROFILES_ACTIVE=prod"}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setEnvModal(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={saveEnv}
                className="rounded-lg bg-sky-600 px-4 py-1.5 font-medium text-white cursor-pointer"
              >
                保存环境
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Service Modal */}
      {svcModal && (
        <div
          onClick={() => setSvcModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card max-h-[90vh] w-full max-w-xl overflow-auto rounded-xl border border-slate-700 p-5 text-xs space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{svcIsEdit ? "编辑交付服务" : "新增交付服务"}</h3>
              <button
                onClick={() => setSvcModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-muted">服务 ID *</label>
                <input
                  disabled={svcIsEdit}
                  value={svcEdit.id || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, id: e.target.value })}
                  placeholder="my-service"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none disabled:opacity-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">显示名称</label>
                <input
                  value={svcEdit.name || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, name: e.target.value })}
                  placeholder="订单网关服务"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">服务分类</label>
                <select
                  value={svcEdit.category || "backend"}
                  onChange={(e) => setSvcEdit({ ...svcEdit, category: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                >
                  <option value="backend">后端服务 (backend)</option>
                  <option value="frontend">前端站点 (frontend)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-muted">运行类型</label>
                <select
                  value={svcEdit.type || "java-jar"}
                  onChange={(e) => setSvcEdit({ ...svcEdit, type: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                >
                  <option value="quarkus-fastjar">Quarkus FastJar</option>
                  <option value="java-jar">Spring Boot / 通用 Fat JAR</option>
                  <option value="custom-service">自定义启动命令 (Go/Node/Python)</option>
                  <option value="frontend-static">静态前端资源 (dist)</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-muted">源码目录（相对空间 repo_root 或绝对路径）</label>
                <input
                  value={svcEdit.repo_dir || "."}
                  onChange={(e) => setSvcEdit({ ...svcEdit, repo_dir: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-muted">本地构建命令</label>
                <input
                  value={svcEdit.build_cmd || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, build_cmd: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">产物目录 (artifact_dir)</label>
                <input
                  value={svcEdit.artifact_dir || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, artifact_dir: e.target.value })}
                  placeholder="dist 或 target/quarkus-app"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">或单文件产物 (artifact_file)</label>
                <input
                  value={svcEdit.artifact_file || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, artifact_file: e.target.value })}
                  placeholder="target/app.jar"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                />
              </div>
              {svcEdit.category === "backend" ? (
                <>
                  <div>
                    <label className="mb-1 block text-muted">HTTP 端口</label>
                    <input
                      type="number"
                      value={svcEdit.port || 8080}
                      onChange={(e) =>
                        setSvcEdit({ ...svcEdit, port: Number(e.target.value) || undefined })
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-muted">JVM 参数 / 启动命令</label>
                    <input
                      value={svcEdit.type === "custom-service" ? svcEdit.start_cmd || "" : svcEdit.jvm_opts || ""}
                      onChange={(e) =>
                        svcEdit.type === "custom-service"
                          ? setSvcEdit({ ...svcEdit, start_cmd: e.target.value })
                          : setSvcEdit({ ...svcEdit, jvm_opts: e.target.value })
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="mb-1 block text-muted">挂载模式</label>
                    <select
                      value={svcEdit.mount_mode || "subpath"}
                      onChange={(e) => setSvcEdit({ ...svcEdit, mount_mode: e.target.value })}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                    >
                      <option value="subpath">子路径挂载 (subpath)</option>
                      <option value="root">主网关根路径 (root)</option>
                      <option value="standalone_port">独立端口 (standalone_port)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-muted">挂载路径</label>
                    <input
                      value={svcEdit.mount_path || ""}
                      onChange={(e) => setSvcEdit({ ...svcEdit, mount_path: e.target.value })}
                      placeholder="/my-ui/"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                    />
                  </div>
                </>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setSvcModal(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={saveService}
                className="rounded-lg bg-sky-600 px-4 py-1.5 font-medium text-white cursor-pointer"
              >
                保存服务
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
