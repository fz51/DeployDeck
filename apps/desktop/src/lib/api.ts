import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { check as checkTauriUpdate } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import type {
  AppSettings,
  CommandSnippet,
  DeployPreview,
  EngineConnectionInfo,
  Environment,
  HistoryEntry,
  LocalFsListResult,
  LocalPackagesList,
  LocalToolchainReport,
  PairingInfo,
  RemoteReleasesResponse,
  RemoteStatusResponse,
  Server,
  ServerCheckResult,
  ServerMetrics,
  Service,
  SftpCompressResult,
  SftpCopyFromPayload,
  SftpCopyFromResult,
  SftpDownloadDirResult,
  SftpExtractResult,
  SftpListResult,
  SftpUploadDirResult,
  TaskSummary,
  TransferStatus,
  TunnelInfo,
  Workflow,
  Workspace,
} from "./types";

let engineInfo: EngineConnectionInfo | null = null;

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function initEngineConnection(): Promise<EngineConnectionInfo> {
  if (engineInfo) return engineInfo;
  if (isTauriEnv()) {
    engineInfo = await invoke<EngineConnectionInfo>("get_engine_info");
    return engineInfo;
  }
  // 浏览器独立调试回退
  const fallbackBase =
    (import.meta as any).env?.VITE_API_BASE || "http://127.0.0.1:19820";
  const fallbackToken = (import.meta as any).env?.VITE_API_TOKEN || "";
  engineInfo = {
    base_url: fallbackBase,
    ws_url: fallbackBase.replace(/^http/, "ws"),
    token: fallbackToken,
    app_version: "0.3.1-web",
    platform: "browser",
    bound_addr: fallbackBase,
    remote_enabled: true,
    data_dir: "~/.deploydeck",
  };
  return engineInfo;
}

export function getCachedEngineInfo(): EngineConnectionInfo | null {
  return engineInfo;
}

export async function reloadEmbeddedServer(): Promise<EngineConnectionInfo> {
  if (!isTauriEnv()) {
    return initEngineConnection();
  }
  engineInfo = await invoke<EngineConnectionInfo>("reload_embedded_server");
  return engineInfo;
}

export async function openExternalTerminal(params: {
  host: string;
  port: number;
  user: string;
  key_path?: string;
  terminal_pref?: string;
  custom_cmd?: string;
}): Promise<void> {
  if (!isTauriEnv()) {
    throw new Error("仅桌面端支持直接唤起本机外部终端");
  }
  await invoke("open_external_terminal", {
    host: params.host,
    port: params.port,
    user: params.user,
    keyPath: params.key_path || null,
    terminalPref: params.terminal_pref || "auto",
    customCmd: params.custom_cmd || null,
  });
}

export async function revealPathInOs(path: string): Promise<void> {
  if (!isTauriEnv()) return;
  await invoke("reveal_path_in_os", { path });
}

export async function pickDirectory(title = "选择目录"): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const res = await openDialog({ directory: true, multiple: false, title });
  return typeof res === "string" ? res : null;
}

export async function pickFile(title = "选择文件"): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const res = await openDialog({ directory: false, multiple: false, title });
  return typeof res === "string" ? res : null;
}

export async function pickFiles(title = "选择一个或多个文件"): Promise<string[]> {
  if (!isTauriEnv()) return [];
  const res = await openDialog({ directory: false, multiple: true, title });
  if (Array.isArray(res)) return res;
  if (typeof res === "string") return [res];
  return [];
}

export async function pickSavePath(defaultName: string, title = "选择保存位置"): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const res = await saveDialog({ title, defaultPath: defaultName });
  return typeof res === "string" ? res : null;
}

/** 兼容 macOS Tauri WKWebView 与浏览器的安全剪贴板复制 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** 通过系统保存框导出文本文件（解决 WKWebView 不支持 Blob <a download> 的问题） */
export async function saveTextFileWithDialog(
  defaultFilename: string,
  content: string,
  title = "保存导出文件"
): Promise<boolean> {
  if (isTauriEnv()) {
    const targetPath = await saveDialog({
      title,
      defaultPath: defaultFilename,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!targetPath) return false;
    await invoke("save_text_file", { path: targetPath, content });
    return true;
  }
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultFilename;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}

export interface UpdateCheckStatus {
  available: boolean;
  currentVersion: string;
  version?: string;
  body?: string;
  date?: string;
  install?: (onProgress: (downloaded: number, total?: number) => void) => Promise<void>;
}

export async function checkDesktopUpdate(): Promise<UpdateCheckStatus> {
  const info = await initEngineConnection();
  if (!isTauriEnv()) {
    return { available: false, currentVersion: info.app_version };
  }
  const update = await checkTauriUpdate();
  if (!update) {
    return { available: false, currentVersion: info.app_version };
  }
  return {
    available: true,
    currentVersion: update.currentVersion,
    version: update.version,
    body: update.body ?? "",
    date: update.date ?? "",
    install: async (onProgress) => {
      let downloaded = 0;
      let total: number | undefined;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength;
          onProgress(0, total);
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          onProgress(downloaded, total);
        } else if (event.event === "Finished") {
          onProgress(total ?? downloaded, total);
        }
      });
      await relaunch();
    },
  };
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const info = await initEngineConnection();
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (info.token) {
    headers["Authorization"] = `Bearer ${info.token}`;
  }
  if (init?.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`${info.base_url}${path}`, {
    ...init,
    headers,
  });
  const text = await res.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`) as Error & {
      status?: number;
      code?: string;
      running_task?: TaskSummary;
    };
    err.status = res.status;
    err.code = data?.code;
    err.running_task = data?.running_task;
    throw err;
  }
  return data as T;
}

export function buildTerminalWsUrl(serverId: string, cols: number, rows: number): string {
  const info = getCachedEngineInfo();
  if (!info) return "";
  const q = new URLSearchParams({
    cols: String(cols),
    rows: String(rows),
    token: info.token,
  });
  return `${info.ws_url}/api/v1/servers/${encodeURIComponent(serverId)}/terminal?${q.toString()}`;
}

export function subscribeTaskStream(
  taskId: string,
  handlers: {
    onProgress?: (task: TaskSummary) => void;
    onLog?: (line: string) => void;
    onDone?: (payload: { status: string; error?: string | null; task: TaskSummary }) => void;
    onError?: () => void;
  }
): () => void {
  const info = getCachedEngineInfo();
  if (!info) return () => {};
  const url = `${info.base_url}/api/v1/tasks/${encodeURIComponent(taskId)}/stream?token=${encodeURIComponent(info.token)}`;
  const es = new EventSource(url);
  es.addEventListener("progress", (e) => {
    try {
      const d = JSON.parse((e as MessageEvent).data);
      if (d.task) handlers.onProgress?.(d.task);
    } catch {}
  });
  es.addEventListener("log", (e) => {
    try {
      const d = JSON.parse((e as MessageEvent).data);
      if (typeof d.line === "string") handlers.onLog?.(d.line);
    } catch {}
  });
  es.addEventListener("done", (e) => {
    try {
      const d = JSON.parse((e as MessageEvent).data);
      handlers.onDone?.(d);
    } catch {}
    es.close();
  });
  es.onerror = () => {
    handlers.onError?.();
    es.close();
  };
  return () => es.close();
}

export const api = {
  // Settings, Toolchain & Pairing
  getSettings: () => req<AppSettings>("/api/v1/settings"),
  updateSettings: (body: AppSettings) =>
    req<AppSettings>("/api/v1/settings", { method: "PUT", body: JSON.stringify(body) }),
  rotateToken: () => req<{ token: string }>("/api/v1/settings/rotate-token", { method: "POST" }),
  getPairingInfo: () => req<PairingInfo>("/api/v1/mobile/pairing-info"),
  getToolchain: (refresh = false) =>
    req<{ toolchain: LocalToolchainReport | null }>(
      `/api/v1/system/toolchain${refresh ? "?refresh=true" : ""}`
    ),
  exportBackup: (includeSecrets = false) =>
    req<any>(`/api/v1/backup/export?include_secrets=${includeSecrets ? "true" : "false"}`),
  importBackup: (bundle: any) =>
    req<{ ok: boolean }>("/api/v1/backup/import", { method: "POST", body: JSON.stringify(bundle) }),

  // Workspaces
  listWorkspaces: () => req<{ workspaces: Workspace[] }>("/api/v1/workspaces"),
  createWorkspace: (body: Partial<Workspace>) =>
    req<{ workspace: Workspace }>("/api/v1/workspaces", { method: "POST", body: JSON.stringify(body) }),
  updateWorkspace: (id: string, body: Partial<Workspace>) =>
    req<{ workspace: Workspace }>(`/api/v1/workspaces/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  deleteWorkspace: (id: string) =>
    req<{ ok: boolean }>(`/api/v1/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" }),
  importProKeeperPreset: (repo_root: string, name?: string) =>
    req<{
      workspace: Workspace;
      environments: Environment[];
      services: Service[];
      workflows: Workflow[];
    }>("/api/v1/workspaces/import-prokeeper", {
      method: "POST",
      body: JSON.stringify({ repo_root, name }),
    }),
  createWorkspaceFromTemplate: (template_id: string, name: string, repo_root: string) =>
    req<{
      workspace: Workspace;
      environments: Environment[];
      services: Service[];
      workflows: Workflow[];
    }>("/api/v1/workspaces/from-template", {
      method: "POST",
      body: JSON.stringify({ template_id, name, repo_root }),
    }),
  listWorkflowTemplates: () => req<{ templates: Workflow[] }>("/api/v1/presets/workflows"),

  // Environments
  listEnvironments: (workspaceId?: string) =>
    req<{ environments: Environment[] }>(
      `/api/v1/environments${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ""}`
    ),
  createEnvironment: (body: Partial<Environment>) =>
    req<{ environment: Environment }>("/api/v1/environments", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateEnvironment: (id: string, body: Partial<Environment>) =>
    req<{ environment: Environment }>(`/api/v1/environments/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  deleteEnvironment: (id: string) =>
    req<{ ok: boolean }>(`/api/v1/environments/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Services
  listServices: (workspaceId?: string) =>
    req<{ services: Service[] }>(
      `/api/v1/services${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ""}`
    ),
  saveService: (svc: Partial<Service>, isEdit: boolean) =>
    isEdit && svc.id
      ? req<{ service: Service }>(`/api/v1/services/${encodeURIComponent(svc.id)}`, {
          method: "PUT",
          body: JSON.stringify(svc),
        })
      : req<{ service: Service }>("/api/v1/services", {
          method: "POST",
          body: JSON.stringify(svc),
        }),
  deleteService: (workspaceId: string, id: string) =>
    req<{ ok: boolean }>(
      `/api/v1/services/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: "DELETE" }
    ),
  getMicroApps: (workspaceId: string, envId?: string, serverId?: string) => {
    const q = new URLSearchParams({ workspace_id: workspaceId });
    if (envId) q.set("env_id", envId);
    if (serverId) q.set("server_id", serverId);
    return req<any>(`/api/v1/microapps?${q.toString()}`);
  },

  // Servers
  listServers: () => req<{ servers: Server[] }>("/api/v1/servers"),
  saveServer: (srv: Partial<Server>, isEdit: boolean) =>
    isEdit && srv.id
      ? req<{ server: Server }>(`/api/v1/servers/${encodeURIComponent(srv.id)}`, {
          method: "PUT",
          body: JSON.stringify(srv),
        })
      : req<{ server: Server }>("/api/v1/servers", {
          method: "POST",
          body: JSON.stringify(srv),
        }),
  deleteServer: (id: string) =>
    req<{ ok: boolean }>(`/api/v1/servers/${encodeURIComponent(id)}`, { method: "DELETE" }),
  checkServer: (id: string, envId?: string) =>
    req<ServerCheckResult>(
      `/api/v1/servers/${encodeURIComponent(id)}/check${envId ? `?env_id=${encodeURIComponent(envId)}` : ""}`,
      { method: "POST" }
    ),
  getServerMetrics: (id: string, envId?: string) =>
    req<ServerMetrics>(
      `/api/v1/servers/${encodeURIComponent(id)}/metrics${envId ? `?env_id=${encodeURIComponent(envId)}` : ""}`
    ),
  initServer: (id: string, workspaceId?: string, envId?: string) => {
    const q = new URLSearchParams();
    if (workspaceId) q.set("workspace_id", workspaceId);
    if (envId) q.set("env_id", envId);
    return req<{ task: TaskSummary }>(
      `/api/v1/servers/${encodeURIComponent(id)}/init?${q.toString()}`,
      { method: "POST" }
    );
  },
  getServerStatus: (id: string, envId?: string) =>
    req<RemoteStatusResponse>(
      `/api/v1/servers/${encodeURIComponent(id)}/status${envId ? `?env_id=${encodeURIComponent(envId)}` : ""}`
    ),
  getServiceLogs: (serverId: string, serviceId: string, lines = 200, envId?: string) => {
    const q = new URLSearchParams({ lines: String(lines) });
    if (envId) q.set("env_id", envId);
    return req<{ logs: string }>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/logs/${encodeURIComponent(serviceId)}?${q.toString()}`
    );
  },
  readRemoteConfig: (serverId: string, serviceId: string, envId?: string) =>
    req<{ application_properties: string; service_env: string }>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/config/${encodeURIComponent(serviceId)}${envId ? `?env_id=${encodeURIComponent(envId)}` : ""}`
    ),
  saveRemoteConfig: (
    serverId: string,
    serviceId: string,
    body: {
      env_id?: string;
      workspace_id?: string;
      application_properties?: string;
      service_env?: string;
      restart_after?: boolean;
    }
  ) =>
    req<any>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/config/${encodeURIComponent(serviceId)}`,
      { method: "POST", body: JSON.stringify(body) }
    ),

  // Remote Releases & Local Packages
  listRemoteReleases: (serverId: string, serviceId: string, workspaceId?: string, envId?: string) => {
    const q = new URLSearchParams();
    if (workspaceId) q.set("workspace_id", workspaceId);
    if (envId) q.set("env_id", envId);
    return req<RemoteReleasesResponse>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/releases/${encodeURIComponent(serviceId)}?${q.toString()}`
    );
  },
  deleteRemoteReleases: (
    serverId: string,
    serviceId: string,
    body: { env_id?: string; workspace_id?: string; versions: string[]; delete_package?: boolean }
  ) =>
    req<any>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/releases/${encodeURIComponent(serviceId)}/delete`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  pruneRemoteReleases: (
    serverId: string,
    body: {
      env_id?: string;
      workspace_id?: string;
      service_id: string;
      keep: number;
      delete_packages?: boolean;
    }
  ) =>
    req<any>(`/api/v1/servers/${encodeURIComponent(serverId)}/releases/prune`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listLocalPackages: (workspaceId?: string, projectId?: string) => {
    const q = new URLSearchParams();
    if (workspaceId) q.set("workspace_id", workspaceId);
    if (projectId) q.set("project_id", projectId);
    return req<LocalPackagesList>(`/api/v1/packages?${q.toString()}`);
  },
  deleteLocalPackages: (filenames: string[]) =>
    req<any>("/api/v1/packages/delete", { method: "POST", body: JSON.stringify({ filenames }) }),
  pruneLocalPackages: (keep: number, workspaceId?: string, projectId?: string) =>
    req<any>("/api/v1/packages/prune", {
      method: "POST",
      body: JSON.stringify({ keep, workspace_id: workspaceId, project_id: projectId }),
    }),

  // Workflows
  listWorkflows: (workspaceId?: string) =>
    req<{ workflows: Workflow[] }>(
      `/api/v1/workflows${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ""}`
    ),
  saveWorkflow: (wf: Partial<Workflow>, isEdit: boolean) =>
    isEdit && wf.id
      ? req<{ workflow: Workflow }>(`/api/v1/workflows/${encodeURIComponent(wf.id)}`, {
          method: "PUT",
          body: JSON.stringify(wf),
        })
      : req<{ workflow: Workflow }>("/api/v1/workflows", {
          method: "POST",
          body: JSON.stringify(wf),
        }),
  deleteWorkflow: (id: string) =>
    req<{ ok: boolean }>(`/api/v1/workflows/${encodeURIComponent(id)}`, { method: "DELETE" }),
  workflowToYaml: (wf: Workflow) =>
    req<{ yaml: string }>("/api/v1/workflows/to-yaml", { method: "POST", body: JSON.stringify(wf) }),
  workflowFromYaml: (workspace_id: string, yaml: string) =>
    req<{ workflow: Workflow }>("/api/v1/workflows/from-yaml", {
      method: "POST",
      body: JSON.stringify({ workspace_id, yaml }),
    }),

  // Deploy & Tasks
  previewDeploy: (body: {
    workspace_id: string;
    env_id?: string;
    server_id?: string;
    service_ids: string[];
    version?: string;
    package_only?: boolean;
  }) => req<DeployPreview>("/api/v1/deploy/preview", { method: "POST", body: JSON.stringify(body) }),
  launchDeploy: (body: {
    workspace_id: string;
    env_id?: string;
    server_id?: string;
    service_ids: string[];
    version?: string;
    skip_build?: boolean;
    sync_config?: boolean;
    update_nginx?: boolean;
    allow_placeholder?: boolean;
    package_only?: boolean;
  }) => req<{ task: TaskSummary }>("/api/v1/tasks/deploy", { method: "POST", body: JSON.stringify(body) }),
  launchAction: (body: {
    workspace_id?: string;
    env_id?: string;
    server_id: string;
    action: string;
    service_id?: string;
    target_release?: string;
  }) => req<{ task: TaskSummary }>("/api/v1/tasks/action", { method: "POST", body: JSON.stringify(body) }),
  launchWorkflow: (body: {
    workflow_id: string;
    env_id?: string;
    server_id?: string;
    version?: string;
    variables?: Record<string, string>;
    service_ids?: string[];
  }) => req<{ task: TaskSummary }>("/api/v1/tasks/workflow", { method: "POST", body: JSON.stringify(body) }),
  listTasks: (workspaceId?: string) =>
    req<{ tasks: TaskSummary[]; history: HistoryEntry[] }>(
      `/api/v1/tasks${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ""}`
    ),
  getTask: (taskId: string) =>
    req<{ task: TaskSummary; logs: string[] }>(`/api/v1/tasks/${encodeURIComponent(taskId)}`),
  cancelTask: (taskId: string) =>
    req<{ task: TaskSummary }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: "POST",
    }),

  // SFTP Remote File Explorer
  sftpList: (serverId: string, path = ".") =>
    req<SftpListResult>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/list?path=${encodeURIComponent(path)}`
    ),
  sftpRead: (serverId: string, path: string) =>
    req<{ path: string; content: string }>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/read?path=${encodeURIComponent(path)}`
    ),
  sftpWrite: (serverId: string, path: string, content: string) =>
    req<{ ok: boolean }>(`/api/v1/servers/${encodeURIComponent(serverId)}/sftp/write`, {
      method: "POST",
      body: JSON.stringify({ path, content }),
    }),
  sftpUpload: (serverId: string, local_path: string, remote_path: string, mode?: number) =>
    req<{ ok: boolean }>(`/api/v1/servers/${encodeURIComponent(serverId)}/sftp/upload`, {
      method: "POST",
      body: JSON.stringify({ local_path, remote_path, mode }),
    }),
  sftpDownload: (serverId: string, remote_path: string, local_path: string) =>
    req<{ ok: boolean; local_path: string; bytes: number }>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/download`,
      {
        method: "POST",
        body: JSON.stringify({ remote_path, local_path }),
      }
    ),
  sftpMkdir: (serverId: string, path: string) =>
    req<{ ok: boolean }>(`/api/v1/servers/${encodeURIComponent(serverId)}/sftp/mkdir`, {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  sftpRemove: (serverId: string, path: string, is_dir: boolean) =>
    req<{ ok: boolean }>(`/api/v1/servers/${encodeURIComponent(serverId)}/sftp/remove`, {
      method: "POST",
      body: JSON.stringify({ path, is_dir }),
    }),
  sftpRename: (serverId: string, old_path: string, new_path: string) =>
    req<{ ok: boolean }>(`/api/v1/servers/${encodeURIComponent(serverId)}/sftp/rename`, {
      method: "POST",
      body: JSON.stringify({ old_path, new_path }),
    }),
  sftpChmod: (serverId: string, path: string, mode: string | number) =>
    req<{ ok: boolean; path: string; mode: string }>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/chmod`,
      {
        method: "POST",
        body: JSON.stringify({ path, mode }),
      }
    ),
  sftpTouch: (serverId: string, path: string) =>
    req<{ ok: boolean; path: string }>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/touch`,
      {
        method: "POST",
        body: JSON.stringify({ path }),
      }
    ),
  sftpUploadRaw: (
    serverId: string,
    remotePath: string,
    data: Blob | File | ArrayBuffer,
    mode?: string
  ) => {
    const q = new URLSearchParams({ path: remotePath });
    if (mode) q.set("mode", mode);
    return req<{ ok: boolean; path: string; bytes: number }>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/upload-raw?${q.toString()}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: data,
      }
    );
  },
  sftpCopyFrom: (targetServerId: string, body: SftpCopyFromPayload) =>
    req<SftpCopyFromResult>(
      `/api/v1/servers/${encodeURIComponent(targetServerId)}/sftp/copy-from`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    ),
  sftpUploadDir: (serverId: string, local_dir: string, remote_dir: string) =>
    req<SftpUploadDirResult>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/upload-dir`,
      {
        method: "POST",
        body: JSON.stringify({ local_dir, remote_dir }),
      }
    ),
  sftpDownloadDir: (serverId: string, remote_path: string, local_archive_path: string) =>
    req<SftpDownloadDirResult>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/download-dir`,
      {
        method: "POST",
        body: JSON.stringify({ remote_path, local_archive_path }),
      }
    ),
  sftpCompress: (
    serverId: string,
    body: {
      base_dir: string;
      names: string[];
      archive_name: string;
      format?: "tar.gz" | "zip";
    }
  ) =>
    req<SftpCompressResult>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/compress`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    ),
  sftpExtract: (serverId: string, archive_path: string, target_dir?: string) =>
    req<SftpExtractResult>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/sftp/extract`,
      {
        method: "POST",
        body: JSON.stringify(target_dir ? { archive_path, target_dir } : { archive_path }),
      }
    ),

  // Local Filesystem Browser (for Local <-> Remote Dual-Pane SFTP)
  localFsList: (path?: string) =>
    req<LocalFsListResult>(
      `/api/v1/local/fs/list${path ? `?path=${encodeURIComponent(path)}` : ""}`
    ),

  // Command Snippets Library
  listSnippets: () => req<{ snippets: CommandSnippet[] }>("/api/v1/snippets"),
  saveSnippet: (snippet: Partial<CommandSnippet>, isEdit: boolean) =>
    isEdit && snippet.id
      ? req<{ snippet: CommandSnippet }>(`/api/v1/snippets/${encodeURIComponent(snippet.id)}`, {
          method: "PUT",
          body: JSON.stringify({
            name: snippet.name,
            group: snippet.group ?? "",
            command: snippet.command,
            description: snippet.description ?? "",
            auto_enter: snippet.auto_enter ?? true,
          }),
        })
      : req<{ snippet: CommandSnippet }>("/api/v1/snippets", {
          method: "POST",
          body: JSON.stringify({
            name: snippet.name,
            group: snippet.group ?? "",
            command: snippet.command,
            description: snippet.description ?? "",
            auto_enter: snippet.auto_enter ?? true,
          }),
        }),
  deleteSnippet: (id: string) =>
    req<{ ok: boolean }>(`/api/v1/snippets/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // SSH Local Port-Forwarding Tunnels
  listTunnels: (serverId?: string) =>
    req<{ tunnels: TunnelInfo[] }>(
      `/api/v1/tunnels${serverId ? `?server_id=${encodeURIComponent(serverId)}` : ""}`
    ),
  startTunnel: (body: {
    server_id: string;
    name?: string;
    local_host?: string;
    local_port: number;
    remote_host?: string;
    remote_port: number;
  }) =>
    req<{ tunnel: TunnelInfo }>("/api/v1/tunnels/start", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  stopTunnel: (id: string) =>
    req<{ ok: boolean; id: string }>(`/api/v1/tunnels/${encodeURIComponent(id)}/stop`, {
      method: "POST",
    }),

  // LAN File Transfer Hub
  transferStatus: () => req<TransferStatus>("/api/v1/transfer/status"),
  transferStart: (body: { port?: number; receive_dir?: string; require_pin?: boolean }) =>
    req<TransferStatus>("/api/v1/transfer/start", { method: "POST", body: JSON.stringify(body) }),
  transferStop: () => req<TransferStatus>("/api/v1/transfer/stop", { method: "POST" }),
  transferShare: (paths: string[]) =>
    req<TransferStatus>("/api/v1/transfer/share", {
      method: "POST",
      body: JSON.stringify({ paths }),
    }),
  transferUnshare: (id: string) =>
    req<TransferStatus>(`/api/v1/transfer/share/${encodeURIComponent(id)}`, { method: "DELETE" }),
  transferRemoveReceived: (id: string) =>
    req<TransferStatus>(`/api/v1/transfer/received/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  transferAddClip: (text: string, sender = "本机桌面端") =>
    req<TransferStatus>("/api/v1/transfer/clips", {
      method: "POST",
      body: JSON.stringify({ text, sender }),
    }),
  transferRemoveClip: (id: string) =>
    req<TransferStatus>(`/api/v1/transfer/clips/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}
