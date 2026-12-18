import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Home,
  Link as LinkIcon,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Server as ServerIcon,
  Shield,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  api,
  copyToClipboard,
  formatBytes,
  pickFiles,
  pickSavePath,
} from "../../lib/api";
import type { LocalFileEntry, RemoteFileEntry, Server } from "../../lib/types";
import type { ConfirmDialogOptions } from "../ConfirmDialog";

export interface RemoteClipboardFile {
  serverId: string;
  serverName: string;
  path: string;
  name: string;
}

type SortKey = "name" | "size" | "modified";
type SortDir = "asc" | "desc";

const REMOTE_BOOKMARKS = [
  { label: "/", path: "/" },
  { label: "~", path: "." },
  { label: "/opt", path: "/opt" },
  { label: "/etc", path: "/etc" },
  { label: "/var/log", path: "/var/log" },
];

const CHMOD_PRESETS = ["644", "755", "600", "700", "777"];

function joinRemotePath(base: string, name: string): string {
  if (!base || base === ".") return name;
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

function joinLocalPath(base: string, name: string): string {
  if (!base) return name;
  const sep = base.includes("\\") ? "\\" : "/";
  return base.endsWith(sep) ? `${base}${name}` : `${base}${sep}${name}`;
}

/** Parse either octal ("0755"/"755") or rwx ("-rwxr-xr-x") into 9 permission bits (0..0o777) */
function parseModeToBits(modeStr: string): number {
  const trimmed = (modeStr || "").trim();
  const octMatch = trimmed.match(/^0?([0-7]{3})$/);
  if (octMatch) {
    return parseInt(octMatch[1], 8);
  }
  // Symbolic e.g. -rwxr-xr-x or rwxr-xr-x
  const sym = trimmed.length === 10 ? trimmed.slice(1) : trimmed;
  if (sym.length === 9 && /^[rwxstST-]+$/.test(sym)) {
    let bits = 0;
    const checks = [
      [0, 0o400, "r"],
      [1, 0o200, "w"],
      [2, 0o100, "x"],
      [3, 0o040, "r"],
      [4, 0o020, "w"],
      [5, 0o010, "x"],
      [6, 0o004, "r"],
      [7, 0o002, "w"],
      [8, 0o001, "x"],
    ] as const;
    for (const [idx, mask, ch] of checks) {
      const c = sym[idx];
      if (c === ch || (ch === "x" && (c === "s" || c === "t"))) {
        bits |= mask;
      }
    }
    return bits;
  }
  return 0o644;
}

function bitsToOctal(bits: number): string {
  return (bits & 0o777).toString(8).padStart(3, "0");
}

function bitsToRwx(bits: number): string {
  const seg = (shift: number) =>
    ((bits >> shift) & 4 ? "r" : "-") +
    ((bits >> shift) & 2 ? "w" : "-") +
    ((bits >> shift) & 1 ? "x" : "-");
  return seg(6) + seg(3) + seg(0);
}

interface Props {
  server: Server;
  dualPane: boolean;
  clipboard: RemoteClipboardFile | null;
  onCopyToClipboard: (item: RemoteClipboardFile) => void;
  onClearClipboard: () => void;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

export const SftpExplorer: React.FC<Props> = ({
  server,
  dualPane,
  clipboard,
  onCopyToClipboard,
  onClearClipboard,
  onConfirm,
  onToast,
}) => {
  // Remote SFTP state
  const [cwd, setCwd] = useState<string>(".");
  const [pathInput, setPathInput] = useState<string>(".");
  const [entries, setEntries] = useState<RemoteFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showHidden, setShowHidden] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [busyTransfer, setBusyTransfer] = useState(false);

  // Drag & drop overlay state
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);

  // Local FS state (only loaded when dualPane is enabled)
  const [localCwd, setLocalCwd] = useState<string>("");
  const [localParent, setLocalParent] = useState<string | null>(null);
  const [localPathInput, setLocalPathInput] = useState<string>("");
  const [localEntries, setLocalEntries] = useState<LocalFileEntry[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSearch, setLocalSearch] = useState("");
  const [localShowHidden, setLocalShowHidden] = useState(false);

  // Inline Remote Text Editor Modal
  const [editorFile, setEditorFile] = useState<{
    path: string;
    content: string;
    original: string;
  } | null>(null);
  const [savingEditor, setSavingEditor] = useState(false);

  // Chmod Modal
  const [chmodTarget, setChmodTarget] = useState<{
    entry: RemoteFileEntry;
    bits: number;
    octalInput: string;
  } | null>(null);
  const [savingChmod, setSavingChmod] = useState(false);

  // Input Modal (New Folder / New File / Rename)
  const [inputModal, setInputModal] = useState<{
    title: string;
    placeholder: string;
    value: string;
    onSubmit: (val: string) => Promise<void>;
  } | null>(null);

  const loadRemote = useCallback(
    async (targetPath: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.sftpList(server.id, targetPath);
        setCwd(res.cwd);
        setPathInput(res.cwd);
        setEntries(res.entries || []);
      } catch (e: any) {
        setError(e.message || "加载 SFTP 目录失败");
      } finally {
        setLoading(false);
      }
    },
    [server.id]
  );

  const loadLocal = useCallback(async (targetPath?: string) => {
    setLocalLoading(true);
    setLocalError(null);
    try {
      const res = await api.localFsList(targetPath);
      setLocalCwd(res.cwd);
      setLocalParent(res.parent);
      setLocalPathInput(res.cwd);
      setLocalEntries(res.entries || []);
    } catch (e: any) {
      setLocalError(e.message || "读取本地目录失败");
    } finally {
      setLocalLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRemote(".");
  }, [loadRemote]);

  useEffect(() => {
    if (dualPane && !localCwd && !localLoading && !localError) {
      void loadLocal();
    }
  }, [dualPane, localCwd, localLoading, localError, loadLocal]);

  // Editor Cmd/Ctrl+S shortcut
  useEffect(() => {
    if (!editorFile) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveEditor();
      } else if (e.key === "Escape") {
        setEditorFile(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const goRemoteParent = () => {
    if (!cwd || cwd === "/") return;
    const parts = cwd.replace(/\/+$/, "").split("/");
    parts.pop();
    const next = parts.length <= 1 ? "/" : parts.join("/");
    void loadRemote(next);
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const filteredRemote = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = entries.filter((e) => {
      if (!showHidden && e.name.startsWith(".")) return false;
      if (!q) return true;
      return e.name.toLowerCase().includes(q);
    });
    const mult = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      if (sortKey === "size") return (a.size - b.size) * mult;
      if (sortKey === "modified") return a.modified_at.localeCompare(b.modified_at) * mult;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) * mult;
    });
    return list;
  }, [entries, search, showHidden, sortKey, sortDir]);

  const filteredLocal = useMemo(() => {
    const q = localSearch.trim().toLowerCase();
    return localEntries.filter((e) => {
      if (!localShowHidden && e.name.startsWith(".")) return false;
      if (!q) return true;
      return e.name.toLowerCase().includes(q);
    });
  }, [localEntries, localSearch, localShowHidden]);

  const remoteBreadcrumbs = useMemo(() => {
    if (!cwd || cwd === ".") return [{ label: "/", path: "/" }];
    const parts = cwd.split("/").filter(Boolean);
    const list = [{ label: "/", path: "/" }];
    let acc = "";
    for (const p of parts) {
      acc += "/" + p;
      list.push({ label: p, path: acc });
    }
    return list;
  }, [cwd]);

  const handleOpenRemote = async (entry: RemoteFileEntry) => {
    if (entry.is_dir) {
      void loadRemote(entry.path);
      return;
    }
    try {
      const res = await api.sftpRead(server.id, entry.path);
      setEditorFile({ path: res.path, content: res.content, original: res.content });
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleSaveEditor = async () => {
    if (!editorFile || savingEditor) return;
    setSavingEditor(true);
    try {
      await api.sftpWrite(server.id, editorFile.path, editorFile.content);
      onToast(`已保存远端文件：${editorFile.path}`);
      setEditorFile(null);
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setSavingEditor(false);
    }
  };

  const handleNativeUpload = async () => {
    const localPaths = await pickFiles("选择要上传到当前远端目录的文件");
    if (!localPaths.length) return;
    setBusyTransfer(true);
    try {
      let okCount = 0;
      for (const lp of localPaths) {
        const baseName = lp.split(/[/\\]/).pop() || "upload.bin";
        const remotePath = joinRemotePath(cwd, baseName);
        await api.sftpUpload(server.id, lp, remotePath);
        okCount++;
      }
      onToast(
        okCount === 1
          ? `上传成功：${localPaths[0].split(/[/\\]/).pop()}`
          : `已成功上传 ${okCount} 个文件`
      );
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(`上传失败: ${e.message}`, "err");
    } finally {
      setBusyTransfer(false);
    }
  };

  const handleUploadFromLocalPane = async (entry: LocalFileEntry) => {
    if (entry.is_dir) {
      void loadLocal(entry.path);
      return;
    }
    const remotePath = joinRemotePath(cwd, entry.name);
    setBusyTransfer(true);
    try {
      await api.sftpUpload(server.id, entry.path, remotePath);
      onToast(`已上传至远端：${remotePath}`);
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(`上传失败: ${e.message}`, "err");
    } finally {
      setBusyTransfer(false);
    }
  };

  const handleDownloadToLocalPane = async (entry: RemoteFileEntry) => {
    if (!localCwd) {
      await handleDownloadSaveDialog(entry);
      return;
    }
    const target = joinLocalPath(localCwd, entry.name);
    setBusyTransfer(true);
    try {
      const res = await api.sftpDownload(server.id, entry.path, target);
      onToast(`已下载至本地目录（${formatBytes(res.bytes)}）：${entry.name}`);
      void loadLocal(localCwd);
    } catch (e: any) {
      onToast(`下载失败: ${e.message}`, "err");
    } finally {
      setBusyTransfer(false);
    }
  };

  const handleDownloadSaveDialog = async (entry: RemoteFileEntry) => {
    const savePath = await pickSavePath(entry.name, `下载远端文件：${entry.name}`);
    if (!savePath) return;
    setBusyTransfer(true);
    try {
      const res = await api.sftpDownload(server.id, entry.path, savePath);
      onToast(`下载完成（${formatBytes(res.bytes)}）：${res.local_path}`);
    } catch (e: any) {
      onToast(`下载失败: ${e.message}`, "err");
    } finally {
      setBusyTransfer(false);
    }
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);

    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;

    setBusyTransfer(true);
    try {
      let uploaded = 0;
      let totalBytes = 0;
      for (const file of files) {
        const remotePath = joinRemotePath(cwd, file.name);
        const res = await api.sftpUploadRaw(server.id, remotePath, file);
        uploaded++;
        totalBytes += res.bytes || file.size;
      }
      onToast(
        uploaded === 1
          ? `拖拽上传完成：${files[0].name} (${formatBytes(totalBytes)})`
          : `拖拽上传完成：共 ${uploaded} 个文件 (${formatBytes(totalBytes)})`
      );
      void loadRemote(cwd);
    } catch (err: any) {
      onToast(`拖拽上传失败: ${err.message}`, "err");
    } finally {
      setBusyTransfer(false);
    }
  };

  const handlePasteCrossServer = async () => {
    if (!clipboard) return;
    let targetName = clipboard.name;
    let targetPath = joinRemotePath(cwd, targetName);
    if (clipboard.serverId === server.id && clipboard.path === targetPath) {
      const dotIdx = targetName.lastIndexOf(".");
      targetName =
        dotIdx > 0
          ? `${targetName.slice(0, dotIdx)}.copy${targetName.slice(dotIdx)}`
          : `${targetName}.copy`;
      targetPath = joinRemotePath(cwd, targetName);
    }
    setBusyTransfer(true);
    try {
      const res = await api.sftpCopyFrom(
        server.id,
        clipboard.serverId,
        clipboard.path,
        targetPath
      );
      onToast(
        `粘贴成功：${targetName} (${formatBytes(res.bytes)}) ← ${clipboard.serverName}`
      );
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(`跨主机粘贴失败: ${e.message}`, "err");
    } finally {
      setBusyTransfer(false);
    }
  };

  const handleDeleteRemote = async (entry: RemoteFileEntry) => {
    const ok = await onConfirm({
      title: entry.is_dir ? "删除远端目录" : "删除远端文件",
      message: `确认永久删除远端路径？\n${entry.path}`,
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.sftpRemove(server.id, entry.path, entry.is_dir);
      onToast(`已删除：${entry.name}`);
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const openChmodModal = (entry: RemoteFileEntry) => {
    const bits = parseModeToBits(entry.mode);
    setChmodTarget({
      entry,
      bits,
      octalInput: bitsToOctal(bits),
    });
  };

  const handleSubmitChmod = async () => {
    if (!chmodTarget) return;
    const octal = chmodTarget.octalInput.trim();
    if (!/^0?[0-7]{3}$/.test(octal)) {
      onToast("请输入有效的三位八进制权限（如 755 或 644）", "err");
      return;
    }
    setSavingChmod(true);
    try {
      const res = await api.sftpChmod(server.id, chmodTarget.entry.path, octal);
      onToast(`已修改权限为 ${res.mode}：${chmodTarget.entry.name}`);
      setChmodTarget(null);
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(`修改权限失败: ${e.message}`, "err");
    } finally {
      setSavingChmod(false);
    }
  };

  const SortIndicator: React.FC<{ col: SortKey }> = ({ col }) => {
    if (sortKey !== col) return null;
    return sortDir === "asc" ? (
      <ArrowUp className="h-2.5 w-2.5 inline ml-0.5 text-accent" />
    ) : (
      <ArrowDown className="h-2.5 w-2.5 inline ml-0.5 text-accent" />
    );
  };

  return (
    <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden surface-panel">
      {/* LEFT PANE: Local Filesystem Browser (only in Local <-> Remote Dual-Pane mode) */}
      {dualPane && (
        <div className="flex w-1/2 min-w-0 flex-col border-r border-subtle">
          {/* Local Pane Header */}
          <div className="border-b border-subtle px-2.5 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-primary">
                <HardDrive className="h-3.5 w-3.5 text-[var(--status-info-text)]" />
                <span>本机文件系统</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setLocalShowHidden((v) => !v)}
                  title={localShowHidden ? "隐藏点文件" : "显示隐藏文件"}
                  className={`hex-btn-icon p-1 ${localShowHidden ? "text-accent" : ""}`}
                >
                  {localShowHidden ? (
                    <Eye className="h-3.5 w-3.5" />
                  ) : (
                    <EyeOff className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void loadLocal(localCwd || undefined)}
                  disabled={localLoading}
                  title="刷新本地目录"
                  className="hex-btn-icon p-1"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${localLoading ? "animate-spin text-accent" : ""}`}
                  />
                </button>
              </div>
            </div>

            {/* Local Path Bar */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void loadLocal("~")}
                title="本地主目录"
                className="hex-btn-ghost p-1"
              >
                <Home className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!localParent}
                onClick={() => localParent && void loadLocal(localParent)}
                title="上级目录"
                className="hex-btn-ghost p-1"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadLocal(localPathInput);
                }}
                className="flex-1 min-w-0"
              >
                <input
                  value={localPathInput}
                  onChange={(e) => setLocalPathInput(e.target.value)}
                  placeholder="输入本地目录回车跳转..."
                  className="hex-input w-full py-1 font-mono text-[11px]"
                />
              </form>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted" />
              <input
                value={localSearch}
                onChange={(e) => setLocalSearch(e.target.value)}
                placeholder="过滤本地文件..."
                className="hex-input w-full py-0.5 pl-7 pr-2.5 text-[11px]"
              />
            </div>
          </div>

          {/* Local File Table */}
          <div className="flex-1 overflow-y-auto">
            {localError ? (
              <div className="p-4 text-[11.5px] text-[var(--status-err-text)] space-y-2">
                <div>{localError}</div>
                <button
                  type="button"
                  onClick={() => void loadLocal(localCwd || undefined)}
                  className="hex-btn-ghost text-[11px]"
                >
                  重试
                </button>
              </div>
            ) : localLoading && localEntries.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-[11.5px] text-muted">
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
                读取本地目录...
              </div>
            ) : filteredLocal.length === 0 ? (
              <div className="py-12 text-center text-[11.5px] text-muted">本地目录为空</div>
            ) : (
              <div className="divide-y divide-subtle text-[11.5px]">
                {filteredLocal.map((entry) => (
                  <div
                    key={entry.path}
                    onDoubleClick={() => {
                      if (entry.is_dir) void loadLocal(entry.path);
                      else void handleUploadFromLocalPane(entry);
                    }}
                    className="group flex items-center justify-between gap-2 px-2.5 py-1.5 hover:bg-[var(--bg-hover)]"
                  >
                    <button
                      type="button"
                      onClick={() => entry.is_dir && void loadLocal(entry.path)}
                      className="flex flex-1 items-center gap-2 min-w-0 text-left cursor-pointer"
                    >
                      {entry.is_dir ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
                      ) : entry.is_symlink ? (
                        <LinkIcon className="h-3.5 w-3.5 shrink-0 text-[var(--status-info-text)]" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-[11.5px] text-primary">
                          {entry.name}
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[10px] text-muted">
                          <span>{entry.is_dir ? "目录" : formatBytes(entry.size)}</span>
                          <span>{entry.modified_at}</span>
                        </div>
                      </div>
                    </button>

                    {!entry.is_dir && (
                      <button
                        type="button"
                        disabled={busyTransfer}
                        onClick={() => void handleUploadFromLocalPane(entry)}
                        title={`一键上传到远端 ${cwd}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-accent opacity-80 hover:opacity-100 cursor-pointer"
                      >
                        上传
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* RIGHT (or SINGLE) PANE: Remote SFTP Explorer */}
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current += 1;
          if (e.dataTransfer?.types?.includes("Files")) {
            setIsDragging(true);
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDragging(false);
        }}
        onDrop={handleDropFiles}
        className={`relative flex flex-col min-h-0 min-w-0 ${dualPane ? "w-1/2" : "flex-1"}`}
      >
        {/* OS Drag-and-Drop Overlay */}
        {isDragging && (
          <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--accent)] bg-[var(--accent-soft)] backdrop-blur-xs">
            <Upload className="h-8 w-8 text-accent" />
            <div className="text-[13px] font-semibold text-primary">释放文件直接上传到远端</div>
            <div className="font-mono text-[11px] text-accent">{cwd}</div>
          </div>
        )}

        {/* Remote Header & Navigation */}
        <div className="border-b border-subtle px-2.5 py-2 space-y-1.5">
          {dualPane && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-primary">
                <ServerIcon className="h-3.5 w-3.5 text-accent" />
                <span>远端 SFTP ({server.name})</span>
              </div>
              <span className="text-[10px] text-muted">支持拖拽本地文件直接上传</span>
            </div>
          )}

          {/* Path Bar */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadRemote(".")}
              title="远端用户主目录"
              className="hex-btn-ghost p-1"
            >
              <Home className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={goRemoteParent}
              title="返回上级目录"
              className="hex-btn-ghost p-1"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadRemote(pathInput);
              }}
              className="flex-1 min-w-0"
            >
              <input
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                placeholder="输入远端路径按回车跳转..."
                className="hex-input w-full py-1 font-mono text-[11px]"
              />
            </form>
            <button
              type="button"
              onClick={() => setShowHidden((v) => !v)}
              title={showHidden ? "隐藏点文件" : "显示隐藏文件"}
              className={`hex-btn-ghost p-1 ${showHidden ? "!text-accent" : ""}`}
            >
              {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => void loadRemote(cwd)}
              disabled={loading}
              title="刷新远端目录"
              className="hex-btn-ghost p-1"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin text-accent" : ""}`} />
            </button>
          </div>

          {/* Quick Bookmarks + Breadcrumbs */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1 overflow-x-auto text-[10.5px]">
              {REMOTE_BOOKMARKS.map((bm) => (
                <button
                  key={bm.label}
                  type="button"
                  onClick={() => void loadRemote(bm.path)}
                  className={`shrink-0 rounded px-1.5 py-0.5 font-mono transition cursor-pointer ${
                    cwd === bm.path
                      ? "bg-[var(--accent-soft)] text-accent font-medium"
                      : "bg-[var(--bg-elevated)] text-muted hover:text-primary"
                  }`}
                >
                  {bm.label}
                </button>
              ))}
              <span className="h-3 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />
              <div className="flex items-center gap-0.5 overflow-x-auto text-muted">
                {remoteBreadcrumbs.slice(-4).map((b, idx) => (
                  <React.Fragment key={b.path}>
                    {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 opacity-50" />}
                    <button
                      type="button"
                      onClick={() => void loadRemote(b.path)}
                      className="truncate max-w-[90px] rounded px-1 hover:bg-[var(--bg-hover)] hover:text-accent cursor-pointer"
                    >
                      {b.label}
                    </button>
                  </React.Fragment>
                ))}
              </div>
            </div>
          </div>

          {/* Action Toolbar + Search */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative flex-1 min-w-[120px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选文件... (可拖入文件上传)"
                className="hex-input w-full py-0.5 pl-7 pr-2.5 text-[11px]"
              />
            </div>

            <button
              type="button"
              onClick={() =>
                setInputModal({
                  title: "新建远端文件",
                  placeholder: "输入文件名（如 .env 或 start.sh）",
                  value: "",
                  onSubmit: async (val) => {
                    const name = val.trim();
                    if (!name) return;
                    await api.sftpTouch(server.id, joinRemotePath(cwd, name));
                    onToast(`已新建文件：${name}`);
                    void loadRemote(cwd);
                  },
                })
              }
              title="新建空文件"
              className="hex-btn-ghost px-2 py-1 text-[11px]"
            >
              <FilePlus2 className="h-3 w-3 text-[var(--status-info-text)]" />
              文件
            </button>
            <button
              type="button"
              onClick={() =>
                setInputModal({
                  title: "新建远端文件夹",
                  placeholder: "输入文件夹名称",
                  value: "",
                  onSubmit: async (val) => {
                    const dirName = val.trim();
                    if (!dirName) return;
                    await api.sftpMkdir(server.id, joinRemotePath(cwd, dirName));
                    onToast(`已创建目录：${dirName}`);
                    void loadRemote(cwd);
                  },
                })
              }
              title="新建目录"
              className="hex-btn-ghost px-2 py-1 text-[11px]"
            >
              <FolderPlus className="h-3 w-3 text-[var(--status-warn)]" />
              目录
            </button>
            <button
              type="button"
              disabled={busyTransfer}
              onClick={() => void handleNativeUpload()}
              className="hex-btn-primary px-2.5 py-1 text-[11px]"
            >
              {busyTransfer ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Upload className="h-3 w-3" />
              )}
              上传
            </button>
          </div>

          {/* Cross-Server Clipboard Banner */}
          {clipboard && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0 text-primary">
                <ClipboardPaste className="h-3.5 w-3.5 shrink-0 text-accent" />
                <span className="truncate">
                  来自 <strong className="font-semibold">{clipboard.serverName}</strong>：
                  <span className="font-mono text-accent">{clipboard.name}</span>
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={busyTransfer}
                  onClick={() => void handlePasteCrossServer()}
                  className="hex-btn-primary px-2 py-0.5 text-[10.5px]"
                >
                  粘贴到此处
                </button>
                <button
                  type="button"
                  onClick={onClearClipboard}
                  title="清空跨主机剪贴板"
                  className="hex-btn-icon p-0.5"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Sort Header */}
        <div className="flex items-center justify-between border-b border-subtle bg-[var(--bg-elevated)] px-2.5 py-1 text-[10.5px] font-medium text-muted select-none">
          <button
            type="button"
            onClick={() => toggleSort("name")}
            className="flex-1 text-left hover:text-primary cursor-pointer"
          >
            名称 <SortIndicator col="name" />
          </button>
          <div className="flex items-center gap-3 pr-1">
            <button
              type="button"
              onClick={() => toggleSort("size")}
              className="w-14 text-right hover:text-primary cursor-pointer"
            >
              大小 <SortIndicator col="size" />
            </button>
            <button
              type="button"
              onClick={() => toggleSort("modified")}
              className="hidden sm:block w-24 text-right hover:text-primary cursor-pointer"
            >
              修改时间 <SortIndicator col="modified" />
            </button>
            <span className="w-24 text-right">操作</span>
          </div>
        </div>

        {/* Remote File List */}
        <div className="flex-1 overflow-y-auto">
          {error ? (
            <div className="p-4 text-[11.5px] text-[var(--status-err-text)] space-y-2">
              <div>{error}</div>
              <button
                type="button"
                onClick={() => void loadRemote(cwd)}
                className="hex-btn-ghost text-[11px]"
              >
                重试连接 SFTP
              </button>
            </div>
          ) : loading && entries.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-[11.5px] text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              正在读取远端目录...
            </div>
          ) : filteredRemote.length === 0 ? (
            <div className="py-12 text-center space-y-1 text-[11.5px] text-muted">
              <div>目录为空或无匹配项</div>
              <div className="text-[10.5px] opacity-75">可直接将本机文件拖拽到此区域上传</div>
            </div>
          ) : (
            <div className="divide-y divide-subtle text-[11.5px]">
              {filteredRemote.map((entry) => (
                <div
                  key={entry.path}
                  onDoubleClick={() => void handleOpenRemote(entry)}
                  className="group flex items-center justify-between gap-2 px-2.5 py-1.5 hover:bg-[var(--bg-hover)]"
                >
                  <button
                    type="button"
                    onClick={() => void handleOpenRemote(entry)}
                    className="flex flex-1 items-center gap-2 min-w-0 text-left cursor-pointer"
                  >
                    {entry.is_dir ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
                    ) : entry.is_symlink ? (
                      <LinkIcon className="h-3.5 w-3.5 shrink-0 text-[var(--status-info-text)]" />
                    ) : (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[11.5px] text-primary">
                        {entry.name}
                      </div>
                      <div className="flex items-center gap-2 font-mono text-[10px] text-muted">
                        <span>{entry.is_dir ? "目录" : formatBytes(entry.size)}</span>
                        <span
                          title="点击修改权限"
                          onClick={(e) => {
                            e.stopPropagation();
                            openChmodModal(entry);
                          }}
                          className="rounded px-1 hover:bg-[var(--bg-elevated)] hover:text-accent"
                        >
                          {entry.mode}
                        </span>
                        <span className="truncate">{entry.modified_at}</span>
                      </div>
                    </div>
                  </button>

                  {/* Row Actions */}
                  <div className="flex items-center gap-0.5 shrink-0 opacity-75 group-hover:opacity-100">
                    {!entry.is_dir && (
                      <>
                        {dualPane && (
                          <button
                            type="button"
                            disabled={busyTransfer}
                            onClick={() => void handleDownloadToLocalPane(entry)}
                            title={`一键下载到左侧目录 ${localCwd}`}
                            className="hex-btn-icon p-1 text-[var(--status-ok-text)]"
                          >
                            <ArrowLeft className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleOpenRemote(entry)}
                          title="在线查看 / 编辑文本"
                          className="hex-btn-icon p-1 text-accent"
                        >
                          <FileCode2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busyTransfer}
                          onClick={() => void handleDownloadSaveDialog(entry)}
                          title="下载并另存为..."
                          className="hex-btn-icon p-1 text-[var(--status-ok-text)]"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onCopyToClipboard({
                              serverId: server.id,
                              serverName: server.name,
                              path: entry.path,
                              name: entry.name,
                            });
                            onToast(`已复制到跨主机剪贴板：${entry.name}`);
                          }}
                          title="复制文件（跨主机粘贴）"
                          className="hex-btn-icon p-1 text-[var(--status-info-text)]"
                        >
                          <ClipboardCopy className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => openChmodModal(entry)}
                      title="修改权限 (chmod)"
                      className="hex-btn-icon p-1"
                    >
                      <Shield className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await copyToClipboard(entry.path);
                        onToast(`已复制路径：${entry.path}`);
                      }}
                      title="复制远端完整路径"
                      className="hex-btn-icon p-1"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setInputModal({
                          title: `重命名 ${entry.name}`,
                          placeholder: "输入新名称",
                          value: entry.name,
                          onSubmit: async (val) => {
                            const nextName = val.trim();
                            if (!nextName || nextName === entry.name) return;
                            await api.sftpRename(
                              server.id,
                              entry.path,
                              joinRemotePath(cwd, nextName)
                            );
                            onToast("重命名成功");
                            void loadRemote(cwd);
                          },
                        })
                      }
                      title="重命名"
                      className="hex-btn-icon p-1"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteRemote(entry)}
                      title="删除"
                      className="hex-btn-icon p-1 hover:!bg-[var(--status-err-soft)] hover:!text-[var(--status-err-text)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Bottom Status Bar */}
        <div className="border-t border-subtle px-2.5 py-1 flex items-center justify-between text-[10px] text-muted font-mono">
          <span>{filteredRemote.length} 项</span>
          <span className="truncate max-w-[65%]">{cwd}</span>
        </div>
      </div>

      {/* Inline Remote Text File Editor Modal */}
      {editorFile && (
        <div
          onClick={() => setEditorFile(null)}
          className="hex-backdrop fixed inset-0 z-50 flex items-center justify-center p-5"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card flex h-[82vh] w-full max-w-4xl flex-col rounded-xl border border-strong p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-subtle pb-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[13.5px] font-semibold text-primary">
                  <span>远端文件在线编辑</span>
                  {editorFile.content !== editorFile.original && (
                    <span className="hex-badge-warn">未保存</span>
                  )}
                </div>
                <div className="truncate font-mono text-[11px] text-accent">{editorFile.path}</div>
              </div>
              <div className="flex items-center gap-2">
                <span className="hidden sm:inline font-mono text-[10.5px] text-muted">
                  {editorFile.content.split("\n").length} 行 · ⌘S 保存
                </span>
                <button
                  type="button"
                  disabled={savingEditor}
                  onClick={() => void handleSaveEditor()}
                  className="hex-btn-primary"
                >
                  {savingEditor ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  保存回服务器
                </button>
                <button
                  type="button"
                  onClick={() => setEditorFile(null)}
                  className="hex-btn-icon p-1.5"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <textarea
              value={editorFile.content}
              onChange={(e) => setEditorFile({ ...editorFile, content: e.target.value })}
              spellCheck={false}
              className="surface-code mt-3 flex-1 rounded-lg border border-strong p-3 font-mono text-[12px] leading-5 outline-none focus:border-[var(--accent)]"
            />
          </div>
        </div>
      )}

      {/* Chmod Permission Modal */}
      {chmodTarget && (
        <div
          onClick={() => setChmodTarget(null)}
          className="hex-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card w-full max-w-md rounded-xl border border-strong p-4 space-y-4 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-subtle pb-2.5">
              <div className="min-w-0">
                <h3 className="text-[13.5px] font-semibold text-primary">修改文件权限 (chmod)</h3>
                <div className="truncate font-mono text-[11px] text-muted">
                  {chmodTarget.entry.path}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setChmodTarget(null)}
                className="hex-btn-icon p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* RWX Matrix */}
            <div className="rounded-lg border border-subtle overflow-hidden">
              <table className="w-full text-center text-[11.5px]">
                <thead className="bg-[var(--bg-elevated)] text-muted">
                  <tr>
                    <th className="py-1.5 px-3 text-left font-medium">角色</th>
                    <th className="py-1.5 font-medium">读 (R / 4)</th>
                    <th className="py-1.5 font-medium">写 (W / 2)</th>
                    <th className="py-1.5 font-medium">执行 (X / 1)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {[
                    { label: "所有者 (Owner)", shift: 6 },
                    { label: "用户组 (Group)", shift: 3 },
                    { label: "其他人 (Other)", shift: 0 },
                  ].map((row) => (
                    <tr key={row.label}>
                      <td className="py-2 px-3 text-left text-primary font-medium">{row.label}</td>
                      {[4, 2, 1].map((val) => {
                        const mask = val << row.shift;
                        const checked = (chmodTarget.bits & mask) !== 0;
                        return (
                          <td key={val} className="py-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const nextBits = e.target.checked
                                  ? chmodTarget.bits | mask
                                  : chmodTarget.bits & ~mask;
                                setChmodTarget({
                                  ...chmodTarget,
                                  bits: nextBits,
                                  octalInput: bitsToOctal(nextBits),
                                });
                              }}
                              className="cursor-pointer"
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Octal Input + Presets */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-secondary">八进制：</span>
                <input
                  value={chmodTarget.octalInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    const parsed = /^0?[0-7]{3}$/.test(val.trim())
                      ? parseInt(val.trim(), 8)
                      : chmodTarget.bits;
                    setChmodTarget({ ...chmodTarget, octalInput: val, bits: parsed });
                  }}
                  className="hex-input w-20 font-mono text-center font-semibold"
                />
                <span className="font-mono text-[11px] text-accent">
                  {bitsToRwx(chmodTarget.bits)}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {CHMOD_PRESETS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() =>
                      setChmodTarget({
                        ...chmodTarget,
                        bits: parseInt(p, 8),
                        octalInput: p,
                      })
                    }
                    className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] cursor-pointer ${
                      chmodTarget.octalInput === p
                        ? "bg-[var(--accent-soft)] text-accent font-semibold"
                        : "bg-[var(--bg-elevated)] text-muted hover:text-primary"
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setChmodTarget(null)}
                className="hex-btn-ghost"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingChmod}
                onClick={() => void handleSubmitChmod()}
                className="hex-btn-primary px-4"
              >
                {savingChmod && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                应用权限
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Simple Input Modal (New Folder / New File / Rename) */}
      {inputModal && (
        <div
          onClick={() => setInputModal(null)}
          className="hex-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card w-full max-w-sm rounded-xl border border-strong p-4 space-y-3 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold text-primary">{inputModal.title}</h3>
              <button
                type="button"
                onClick={() => setInputModal(null)}
                className="hex-btn-icon p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              autoFocus
              value={inputModal.value}
              onChange={(e) => setInputModal({ ...inputModal, value: e.target.value })}
              placeholder={inputModal.placeholder}
              onKeyDown={async (e) => {
                if (e.key === "Enter") {
                  try {
                    await inputModal.onSubmit(inputModal.value);
                    setInputModal(null);
                  } catch (err: any) {
                    onToast(err.message, "err");
                  }
                } else if (e.key === "Escape") {
                  setInputModal(null);
                }
              }}
              className="hex-input w-full font-mono"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setInputModal(null)}
                className="hex-btn-ghost"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await inputModal.onSubmit(inputModal.value);
                    setInputModal(null);
                  } catch (err: any) {
                    onToast(err.message, "err");
                  }
                }}
                className="hex-btn-primary px-4"
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
