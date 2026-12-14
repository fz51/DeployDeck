import React, { useEffect, useState } from "react";
import {
  Archive,
  FolderOpen,
  History,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { api, formatBytes, revealPathInOs } from "../lib/api";
import type { ConfirmDialogOptions } from "../components/ConfirmDialog";
import type {
  Environment,
  LocalPackagesList,
  RemoteReleasesResponse,
  Server,
  Service,
  Workspace,
} from "../lib/types";

interface Props {
  workspace: Workspace | null;
  environment: Environment | null;
  services: Service[];
  servers: Server[];
  onOpenTask: (taskId: string) => void;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

export const AssetsPage: React.FC<Props> = ({
  workspace,
  environment,
  services,
  servers,
  onOpenTask,
  onConfirm,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<"remote" | "local">("remote");
  const boundServers =
    environment && environment.server_ids.length > 0
      ? servers.filter((s) => environment.server_ids.includes(s.id))
      : servers;

  const [serverId, setServerId] = useState(boundServers[0]?.id || "");
  const [serviceId, setServiceId] = useState(services[0]?.id || "");
  const [remoteData, setRemoteData] = useState<RemoteReleasesResponse | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);

  const [localData, setLocalData] = useState<LocalPackagesList | null>(null);
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [keepCount, setKeepCount] = useState(2);

  useEffect(() => {
    if (boundServers.length > 0 && !boundServers.some((s) => s.id === serverId)) {
      setServerId(boundServers[0].id);
    }
  }, [boundServers]);

  useEffect(() => {
    if (services.length > 0 && !services.some((s) => s.id === serviceId)) {
      setServiceId(services[0].id);
    }
  }, [services]);

  const loadLocalPackages = async () => {
    setLoadingLocal(true);
    try {
      const res = await api.listLocalPackages(workspace?.id);
      setLocalData(res);
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setLoadingLocal(false);
    }
  };

  useEffect(() => {
    if (subTab === "local") loadLocalPackages();
  }, [subTab, workspace?.id]);

  const loadRemoteReleases = async () => {
    if (!serverId || !serviceId) return;
    setLoadingRemote(true);
    try {
      const res = await api.listRemoteReleases(serverId, serviceId, workspace?.id, environment?.id);
      setRemoteData(res);
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setLoadingRemote(false);
    }
  };

  const handleRollbackVersion = async (targetVersion: string) => {
    if (!serverId || !serviceId) return;
    const ok = await onConfirm({
      title: "确认原子回滚",
      message: `确认将服务「${serviceId}」原子回滚至历史版本 ${targetVersion}？`,
      confirmLabel: "立即回滚",
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.launchAction({
        workspace_id: workspace?.id,
        env_id: environment?.id,
        server_id: serverId,
        action: "rollback",
        service_id: serviceId,
        target_release: targetVersion,
      });
      onOpenTask(res.task.id);
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleDeleteRemoteVer = async (ver: string) => {
    if (!serverId || !serviceId) return;
    const ok = await onConfirm({
      title: "删除远端历史版本",
      message: `确认删除远端历史版本 ${ver} 及其对应归档包？（无法恢复）`,
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.deleteRemoteReleases(serverId, serviceId, {
        env_id: environment?.id,
        workspace_id: workspace?.id,
        versions: [ver],
        delete_package: true,
      });
      onToast(`已删除版本 ${ver}，释放 ${formatBytes(res.freed_bytes || 0)}`);
      await loadRemoteReleases();
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handlePruneRemoteAll = async () => {
    if (!serverId) return;
    const ok = await onConfirm({
      title: "全机历史版本瘦身",
      message: `确认在目标主机上批量清理旧版本，每个服务仅保留最新 ${keepCount} 个版本？`,
      confirmLabel: "开始清理",
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.pruneRemoteReleases(serverId, {
        env_id: environment?.id,
        workspace_id: workspace?.id,
        service_id: "all",
        keep: keepCount,
        delete_packages: true,
      });
      onToast(
        `批量瘦身完成：删除 ${res.deleted_releases_count || 0} 个版本，释放 ${formatBytes(
          res.freed_bytes || 0
        )}`
      );
      if (serviceId) await loadRemoteReleases();
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900/60 p-1 text-xs">
        <button
          onClick={() => setSubTab("remote")}
          className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium cursor-pointer ${
            subTab === "remote" ? "bg-sky-600 text-white" : "text-muted hover:text-slate-100"
          }`}
        >
          <History className="h-3.5 w-3.5" />
          远端历史版本与秒级回滚
        </button>
        <button
          onClick={() => setSubTab("local")}
          className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium cursor-pointer ${
            subTab === "local" ? "bg-sky-600 text-white" : "text-muted hover:text-slate-100"
          }`}
        >
          <Archive className="h-3.5 w-3.5" />
          本机离线交付包
        </button>
      </div>

      {subTab === "remote" && (
        <div className="surface-card rounded-xl border p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={serverId}
                onChange={(e) => setServerId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 outline-none"
              >
                {boundServers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.host})
                  </option>
                ))}
              </select>
              <select
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 outline-none"
              >
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id} ({s.name})
                  </option>
                ))}
              </select>
              <button
                onClick={loadRemoteReleases}
                disabled={loadingRemote || !serverId || !serviceId}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-white hover:bg-sky-500 disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingRemote ? "animate-spin" : ""}`} />
                查询版本
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted">保留份数：</span>
              <input
                type="number"
                min={1}
                value={keepCount}
                onChange={(e) => setKeepCount(Math.max(1, Number(e.target.value) || 1))}
                className="w-16 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono outline-none"
              />
              <button
                onClick={handlePruneRemoteAll}
                disabled={!serverId}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-amber-300 hover:bg-amber-500/20 disabled:opacity-40 cursor-pointer"
              >
                全机历史版本瘦身
              </button>
            </div>
          </div>

          {!remoteData ? (
            <div className="py-10 text-center text-xs text-muted">
              选择目标服务器和服务后，点击「查询版本」查看历史版本并支持一键指定版本回滚。
            </div>
          ) : !remoteData.initialized ? (
            <div className="py-10 text-center text-xs text-amber-300">
              目标主机尚未初始化（缺少 pkctl），请先在「服务器管家」初始化主机。
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-4 text-xs text-muted">
                <span>
                  当前生效版本：
                  <strong className="ml-1 font-mono text-emerald-300">
                    {remoteData.current_version || "无"}
                  </strong>
                </span>
                <span>目录总占用：{formatBytes(remoteData.total_release_bytes)}</span>
                <span>安装包占用：{formatBytes(remoteData.total_package_bytes)}</span>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-muted">
                  <tr>
                    <th className="py-2 px-2">版本号</th>
                    <th className="py-2 px-2">发布时间</th>
                    <th className="py-2 px-2">解压体积</th>
                    <th className="py-2 px-2">归档包体积</th>
                    <th className="py-2 px-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {remoteData.items.map((it) => (
                    <tr key={it.version} className="hover:bg-slate-800/30">
                      <td className="py-2 px-2 font-mono">
                        {it.version}
                        {it.is_current && (
                          <span className="ml-2 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            当前生效
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-muted">{it.mtime}</td>
                      <td className="py-2 px-2 font-mono">{formatBytes(it.release_bytes)}</td>
                      <td className="py-2 px-2 font-mono">
                        {it.has_package ? formatBytes(it.package_bytes) : "-"}
                      </td>
                      <td className="py-2 px-2 text-right space-x-2">
                        {!it.is_current && (
                          <>
                            <button
                              onClick={() => handleRollbackVersion(it.version)}
                              className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2.5 py-1 text-amber-300 hover:bg-amber-500/25 cursor-pointer"
                            >
                              <RotateCcw className="h-3 w-3" />
                              回滚到此版本
                            </button>
                            <button
                              onClick={() => handleDeleteRemoteVer(it.version)}
                              className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-2 py-1 text-rose-300 hover:bg-rose-500/25 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                              删除
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === "local" && (
        <div className="surface-card rounded-xl border p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <div className="font-medium">
                共 {localData?.total_count || 0} 个离线包 · 总占用{" "}
                {formatBytes(localData?.total_bytes || 0)}
              </div>
              <div className="font-mono text-[11px] text-muted">{localData?.dir || "-"}</div>
            </div>
            <div className="flex items-center gap-2">
              {localData?.dir && (
                <button
                  onClick={() => revealPathInOs(localData.dir)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  打开文件夹
                </button>
              )}
              <button
                onClick={async () => {
                  const ok = await onConfirm({
                    title: "清理本地离线包",
                    message: `确认每个服务仅保留最新 ${keepCount} 个本地离线包，删除其余旧包？`,
                    confirmLabel: "确认清理",
                    danger: true,
                  });
                  if (!ok) return;
                  try {
                    const res = await api.pruneLocalPackages(keepCount, workspace?.id);
                    onToast(
                      `清理完成：删除 ${res.deleted?.length || 0} 个包，释放 ${formatBytes(
                        res.freed_bytes || 0
                      )}`
                    );
                    await loadLocalPackages();
                  } catch (e: any) {
                    onToast(e.message, "err");
                  }
                }}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-amber-300 hover:bg-amber-500/20 cursor-pointer"
              >
                每服务保留最新 {keepCount} 个
              </button>
              <button
                onClick={loadLocalPackages}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingLocal ? "animate-spin" : ""}`} />
                刷新
              </button>
            </div>
          </div>

          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-muted">
              <tr>
                <th className="py-2 px-2">离线包文件名</th>
                <th className="py-2 px-2">所属服务</th>
                <th className="py-2 px-2">版本</th>
                <th className="py-2 px-2">体积</th>
                <th className="py-2 px-2">SHA-256</th>
                <th className="py-2 px-2">生成时间</th>
                <th className="py-2 px-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(localData?.items || []).map((pkg) => (
                <tr key={pkg.filename} className="hover:bg-slate-800/30">
                  <td className="py-2 px-2 font-mono">{pkg.filename}</td>
                  <td className="py-2 px-2">{pkg.project_id}</td>
                  <td className="py-2 px-2 font-mono text-muted">{pkg.version}</td>
                  <td className="py-2 px-2 font-mono">{formatBytes(pkg.size_bytes)}</td>
                  <td className="py-2 px-2">
                    {pkg.has_sha256 ? (
                      <span className="text-emerald-400">已生成</span>
                    ) : (
                      <span className="text-muted">无</span>
                    )}
                  </td>
                  <td className="py-2 px-2 text-muted">{pkg.modified_at}</td>
                  <td className="py-2 px-2 text-right">
                    <button
                      onClick={async () => {
                        await api.deleteLocalPackages([pkg.filename]);
                        onToast(`已删除 ${pkg.filename}`);
                        await loadLocalPackages();
                      }}
                      className="rounded p-1 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {(!localData || localData.items.length === 0) && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-muted">
                    本地暂无离线发布包
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
