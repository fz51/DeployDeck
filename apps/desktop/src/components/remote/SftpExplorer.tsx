import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bookmark,
  ChevronRight,
  ClipboardPaste,
  Copy,
  CornerLeftUp,
  Crosshair,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileArchive,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  HardDrive,
  Home,
  Link as LinkIcon,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  Save,
  Scissors,
  Search,
  Server as ServerIcon,
  Shield,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  api,
  copyToClipboard,
  formatBytes,
  isTauriEnv,
  pickDirectory,
  pickFiles,
  pickSavePath,
} from "../../lib/api";
import type {
  LocalFileEntry,
  RemoteFileEntry,
  Server,
  SftpClipboard,
} from "../../lib/types";
import type { ConfirmDialogOptions } from "../ConfirmDialog";
import { ResizableSplitter } from "./ResizableSplitter";

type SortKey = "name" | "size" | "modified";
type SortDir = "asc" | "desc";

const DEFAULT_REMOTE_BOOKMARKS = [
  { label: "/", path: "/" },
  { label: "~", path: "." },
  { label: "/opt", path: "/opt" },
  { label: "/etc", path: "/etc" },
  { label: "/var/log", path: "/var/log" },
];

const CHMOD_PRESETS = ["644", "755", "600", "700", "777"];

const LS_DUAL_SFTP_RATIO = "dd_split_dual_sftp_ratio";
const DEFAULT_DUAL_SFTP_RATIO = 50;
const MIN_DUAL_SFTP_RATIO = 25;
const MAX_DUAL_SFTP_RATIO = 75;

const ARCHIVE_RE = /\.(tar\.gz|tgz|tar\.xz|txz|tar\.bz2|tbz2|tar|zip)$/i;

function isExtractableArchive(name: string): boolean {
  return ARCHIVE_RE.test(name.trim());
}

function joinRemotePath(base: string, name: string): string {
  if (!base || base === ".") return name;
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

function joinLocalPath(base: string, name: string): string {
  if (!base) return name;
  const sep = base.includes("\\") ? "\\" : "/";
  return base.endsWith(sep) ? `${base}${name}` : `${base}${sep}${name}`;
}

function loadDualSftpRatio(): number {
  try {
    const raw = localStorage.getItem(LS_DUAL_SFTP_RATIO);
    if (!raw) return DEFAULT_DUAL_SFTP_RATIO;
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return Math.min(MAX_DUAL_SFTP_RATIO, Math.max(MIN_DUAL_SFTP_RATIO, n));
    }
  } catch {
    // ignore
  }
  return DEFAULT_DUAL_SFTP_RATIO;
}

function bookmarksStorageKey(serverId: string): string {
  return `dd_sftp_bookmarks_${serverId}`;
}

function loadServerBookmarks(serverId: string): string[] {
  try {
    const raw = localStorage.getItem(bookmarksStorageKey(serverId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function saveServerBookmarks(serverId: string, paths: string[]): void {
  try {
    localStorage.setItem(bookmarksStorageKey(serverId), JSON.stringify(paths));
  } catch {
    // ignore
  }
}

function shortBookmarkLabel(path: string): string {
  if (path === "/" || path === ".") return path;
  const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join("/")}`;
}

/** Parse either octal ("0755"/"755") or rwx ("-rwxr-xr-x") into 9 permission bits (0..0o777) */
function parseModeToBits(modeStr: string): number {
  const trimmed = (modeStr || "").trim();
  const octMatch = trimmed.match(/^0?([0-7]{3})$/);
  if (octMatch) {
    return parseInt(octMatch[1], 8);
  }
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

interface ContextMenuState {
  x: number;
  y: number;
  targetEntry: RemoteFileEntry | null;
}

interface Props {
  server: Server;
  dualPane: boolean;
  clipboard: SftpClipboard | null;
  onSetClipboard: (clip: SftpClipboard) => void;
  onClearClipboard: () => void;
  externalRefreshSeq?: number;
  onNotifyServerMutated?: (serverId: string) => void;
  onCdToTerminal?: (dirPath: string) => void;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

export const SftpExplorer: React.FC<Props> = ({
  server,
  dualPane,
  clipboard,
  onSetClipboard,
  onClearClipboard,
  externalRefreshSeq = 0,
  onNotifyServerMutated,
  onCdToTerminal,
  onConfirm,
  onToast,
}) => {
  // Dual-pane Local ↔ Remote resizable split ratio
  const dualContainerRef = useRef<HTMLDivElement>(null);
  const [dualRatio, setDualRatio] = useState<number>(loadDualSftpRatio);

  // Remote SFTP state
  const remotePaneRef = useRef<HTMLDivElement>(null);
  const [cwd, setCwd] = useState<string>(".");
  const [pathInput, setPathInput] = useState<string>(".");
  const [entries, setEntries] = useState<RemoteFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showHidden, setShowHidden] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [transferStatus, setTransferStatus] = useState<string | null>(null);
  const busyTransfer = transferStatus !== null;

  // Multi-selection state
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const lastAnchorIdxRef = useRef<number | null>(null);

  // Per-server pinned path bookmarks
  const [pinnedBookmarks, setPinnedBookmarks] = useState<string[]>(() =>
    loadServerBookmarks(server.id)
  );
  const [bookmarksPopOpen, setBookmarksPopOpen] = useState(false);
  const bookmarksPopRef = useRef<HTMLDivElement>(null);

  // Right-click HexHub Context Menu state
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [ctxPos, setCtxPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [moreOpen, setMoreOpen] = useState(false);
  const [submenuFlipLeft, setSubmenuFlipLeft] = useState(false);
  const [submenuFlipUp, setSubmenuFlipUp] = useState(false);
  const ctxMenuRef = useRef<HTMLDivElement>(null);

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

  // Persist dual-pane ratio
  useEffect(() => {
    try {
      localStorage.setItem(LS_DUAL_SFTP_RATIO, String(Math.round(dualRatio * 10) / 10));
    } catch {
      // ignore
    }
  }, [dualRatio]);

  // Reload per-server bookmarks when server changes
  useEffect(() => {
    setPinnedBookmarks(loadServerBookmarks(server.id));
  }, [server.id]);

  const loadRemote = useCallback(
    async (targetPath: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.sftpList(server.id, targetPath);
        setCwd(res.cwd);
        setPathInput(res.cwd);
        setEntries(res.entries || []);
        const validSet = new Set((res.entries || []).map((e) => e.path));
        setSelectedPaths((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set<string>();
          prev.forEach((p) => {
            if (validSet.has(p)) next.add(p);
          });
          return next.size === prev.size ? prev : next;
        });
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

  // Initial load on mount / server change
  useEffect(() => {
    setSelectedPaths(new Set());
    lastAnchorIdxRef.current = null;
    void loadRemote(".");
  }, [loadRemote]);

  // External refresh trigger (e.g. when a cross-tab `cut` paste removed files on this server)
  const lastExtRefreshRef = useRef(externalRefreshSeq);
  useEffect(() => {
    if (externalRefreshSeq !== lastExtRefreshRef.current) {
      lastExtRefreshRef.current = externalRefreshSeq;
      void loadRemote(cwd);
    }
  }, [externalRefreshSeq, cwd, loadRemote]);

  useEffect(() => {
    if (dualPane && !localCwd && !localLoading && !localError) {
      void loadLocal();
    }
  }, [dualPane, localCwd, localLoading, localError, loadLocal]);

  // Clamp context menu strictly inside viewport after render
  useLayoutEffect(() => {
    if (!ctxMenu) return;
    const el = ctxMenuRef.current;
    const pad = 8;
    const w = el ? el.offsetWidth : 230;
    const h = el ? el.offsetHeight : 380;
    const clampedX = Math.max(pad, Math.min(ctxMenu.x, window.innerWidth - w - pad));
    const clampedY = Math.max(pad, Math.min(ctxMenu.y, window.innerHeight - h - pad));
    setCtxPos({ x: clampedX, y: clampedY });
    setSubmenuFlipLeft(clampedX + w + 190 > window.innerWidth - pad);
    setSubmenuFlipUp(clampedY + h > window.innerHeight - 110);
  }, [ctxMenu]);

  // Dismiss context menu & bookmarks popover on outside click / Escape / resize
  useEffect(() => {
    if (!ctxMenu && !bookmarksPopOpen) return;
    const onDown = (e: MouseEvent) => {
      if (ctxMenu && ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
        setMoreOpen(false);
      }
      if (
        bookmarksPopOpen &&
        bookmarksPopRef.current &&
        !bookmarksPopRef.current.contains(e.target as Node)
      ) {
        setBookmarksPopOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCtxMenu(null);
        setMoreOpen(false);
        setBookmarksPopOpen(false);
      }
    };
    const onWinChange = () => {
      setCtxMenu(null);
      setMoreOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onWinChange);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onWinChange);
    };
  }, [ctxMenu, bookmarksPopOpen]);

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

  const navigateRemote = useCallback(
    (nextPath: string) => {
      setSelectedPaths(new Set());
      lastAnchorIdxRef.current = null;
      void loadRemote(nextPath);
    },
    [loadRemote]
  );

  const goRemoteParent = useCallback(() => {
    if (!cwd || cwd === "/") return;
    const parts = cwd.replace(/\/+$/, "").split("/");
    parts.pop();
    const next = parts.length <= 1 ? "/" : parts.join("/");
    navigateRemote(next);
  }, [cwd, navigateRemote]);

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

  const selectedEntries = useMemo(
    () => filteredRemote.filter((e) => selectedPaths.has(e.path)),
    [filteredRemote, selectedPaths]
  );

  const dirStats = useMemo(() => {
    let files = 0;
    let dirs = 0;
    let totalSize = 0;
    for (const e of filteredRemote) {
      if (e.is_dir) {
        dirs++;
      } else {
        files++;
        totalSize += e.size || 0;
      }
    }
    return { files, dirs, totalSize };
  }, [filteredRemote]);

  const cutPathsOnThisServer = useMemo(() => {
    if (!clipboard || clipboard.mode !== "cut" || clipboard.sourceServerId !== server.id) {
      return new Set<string>();
    }
    return new Set(clipboard.items.map((it) => it.path));
  }, [clipboard, server.id]);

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

  const toggleBookmarkPath = useCallback(
    (targetPath: string) => {
      const normalized = targetPath.trim() || "/";
      setPinnedBookmarks((prev) => {
        const exists = prev.includes(normalized);
        const next = exists
          ? prev.filter((p) => p !== normalized)
          : [normalized, ...prev].slice(0, 16);
        saveServerBookmarks(server.id, next);
        onToast(exists ? `已取消收藏路径：${normalized}` : `已收藏路径：${normalized}`);
        return next;
      });
    },
    [server.id, onToast]
  );

  const handleOpenRemote = useCallback(
    async (entry: RemoteFileEntry) => {
      if (entry.is_dir) {
        navigateRemote(entry.path);
        return;
      }
      try {
        const res = await api.sftpRead(server.id, entry.path);
        setEditorFile({ path: res.path, content: res.content, original: res.content });
      } catch (e: any) {
        onToast(e.message, "err");
      }
    },
    [server.id, navigateRemote, onToast]
  );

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

  const handleNativeUploadFiles = async () => {
    if (!isTauriEnv()) {
      onToast("当前为浏览器调试模式，请使用拖拽上传或在桌面端选择文件", "err");
      return;
    }
    const localPaths = await pickFiles("选择要上传到当前远端目录的文件");
    if (!localPaths.length) return;
    setTransferStatus(
      localPaths.length === 1
        ? `正在上传 ${localPaths[0].split(/[/\\]/).pop()}...`
        : `正在上传 ${localPaths.length} 个文件...`
    );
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
      setTransferStatus(null);
    }
  };

  const handleNativeUploadFolder = async () => {
    if (!isTauriEnv()) {
      onToast("仅桌面端支持通过系统目录选择器上传文件夹", "err");
      return;
    }
    const localDir = await pickDirectory("选择要上传到当前远端目录的本地文件夹");
    if (!localDir) return;
    const folderName = localDir.split(/[/\\]/).filter(Boolean).pop() || "folder";
    setTransferStatus(`正在打包并上传文件夹 ${folderName}...`);
    try {
      const res = await api.sftpUploadDir(server.id, localDir, cwd);
      onToast(
        `文件夹上传完成：${res.folder_name || folderName} (${formatBytes(res.bytes)})`
      );
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(`上传文件夹失败: ${e.message}`, "err");
    } finally {
      setTransferStatus(null);
    }
  };

  const handleUploadFromLocalPane = async (entry: LocalFileEntry) => {
    if (entry.is_dir) {
      setTransferStatus(`正在上传文件夹 ${entry.name}...`);
      try {
        const res = await api.sftpUploadDir(server.id, entry.path, cwd);
        onToast(`已上传目录至远端：${res.folder_name || entry.name} (${formatBytes(res.bytes)})`);
        void loadRemote(cwd);
      } catch (e: any) {
        onToast(`上传目录失败: ${e.message}`, "err");
      } finally {
        setTransferStatus(null);
      }
      return;
    }
    const remotePath = joinRemotePath(cwd, entry.name);
    setTransferStatus(`正在上传 ${entry.name}...`);
    try {
      await api.sftpUpload(server.id, entry.path, remotePath);
      onToast(`已上传至远端：${remotePath}`);
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(`上传失败: ${e.message}`, "err");
    } finally {
      setTransferStatus(null);
    }
  };

  const handleDownloadToLocalPane = async (entry: RemoteFileEntry) => {
    if (!localCwd) {
      await handleDownloadSaveDialog(entry);
      return;
    }
    if (entry.is_dir) {
      const targetArchive = joinLocalPath(localCwd, `${entry.name}.tar.gz`);
      setTransferStatus(`正在打包下载目录 ${entry.name}...`);
      try {
        const res = await api.sftpDownloadDir(server.id, entry.path, targetArchive);
        onToast(`已下载目录归档（${formatBytes(res.bytes)}）：${entry.name}.tar.gz`);
        void loadLocal(localCwd);
      } catch (e: any) {
        onToast(`下载目录失败: ${e.message}`, "err");
      } finally {
        setTransferStatus(null);
      }
      return;
    }
    const target = joinLocalPath(localCwd, entry.name);
    setTransferStatus(`正在下载 ${entry.name}...`);
    try {
      const res = await api.sftpDownload(server.id, entry.path, target);
      onToast(`已下载至本地目录（${formatBytes(res.bytes)}）：${entry.name}`);
      void loadLocal(localCwd);
    } catch (e: any) {
      onToast(`下载失败: ${e.message}`, "err");
    } finally {
      setTransferStatus(null);
    }
  };

  const handleDownloadSaveDialog = async (entry: RemoteFileEntry) => {
    if (!isTauriEnv()) {
      onToast("仅桌面端支持通过系统保存框下载到本地路径", "err");
      return;
    }
    if (entry.is_dir) {
      const defaultName = `${entry.name}.tar.gz`;
      const savePath = await pickSavePath(defaultName, `打包下载远端目录：${entry.name}`);
      if (!savePath) return;
      setTransferStatus(`正在打包下载目录 ${entry.name}...`);
      try {
        const res = await api.sftpDownloadDir(server.id, entry.path, savePath);
        onToast(`目录打包下载完成（${formatBytes(res.bytes)}）：${res.local_path}`);
      } catch (e: any) {
        onToast(`下载目录失败: ${e.message}`, "err");
      } finally {
        setTransferStatus(null);
      }
      return;
    }
    const savePath = await pickSavePath(entry.name, `下载远端文件：${entry.name}`);
    if (!savePath) return;
    setTransferStatus(`正在下载 ${entry.name}...`);
    try {
      const res = await api.sftpDownload(server.id, entry.path, savePath);
      onToast(`下载完成（${formatBytes(res.bytes)}）：${res.local_path}`);
    } catch (e: any) {
      onToast(`下载失败: ${e.message}`, "err");
    } finally {
      setTransferStatus(null);
    }
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);

    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;

    setTransferStatus(
      files.length === 1 ? `正在上传 ${files[0].name}...` : `正在拖拽上传 ${files.length} 个文件...`
    );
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
      setTransferStatus(null);
    }
  };

  // Copy or Cut selected items into shared clipboard
  const handleClipboardWrite = useCallback(
    (mode: "copy" | "cut", items: RemoteFileEntry[]) => {
      if (items.length === 0) return;
      onSetClipboard({
        mode,
        sourceServerId: server.id,
        sourceServerName: server.name,
        items: items.map((e) => ({
          path: e.path,
          name: e.name,
          is_dir: e.is_dir,
        })),
      });
      const verb = mode === "cut" ? "剪切" : "复制";
      onToast(
        items.length === 1
          ? `已${verb}：${items[0].name}（按 ⌘V 粘贴到当前或其他主机）`
          : `已${verb} ${items.length} 项到剪贴板（按 ⌘V 粘贴到当前或其他主机）`
      );
    },
    [server.id, server.name, onSetClipboard, onToast]
  );

  // Paste from shared clipboard (supports same-server & cross-server, files + folders + multi-select + cut!)
  const handlePasteClipboard = useCallback(async () => {
    if (!clipboard || clipboard.items.length === 0 || busyTransfer) return;
    const isCross = clipboard.sourceServerId !== server.id;
    const isCut = clipboard.mode === "cut";
    const count = clipboard.items.length;

    setTransferStatus(
      isCross
        ? `正在跨主机${isCut ? "移动" : "传输"} ${count} 项...`
        : isCut
        ? `正在移动 ${count} 项...`
        : `正在粘贴 ${count} 项...`
    );

    try {
      const res = await api.sftpCopyFrom(server.id, {
        source_server_id: clipboard.sourceServerId,
        target_dir: cwd,
        items: clipboard.items,
        cut: isCut,
      });

      const copiedCount = res.copied || count;
      const bytesInfo = res.bytes > 0 ? ` (${formatBytes(res.bytes)})` : "";
      if (isCut) {
        onToast(
          isCross
            ? `跨主机移动成功：${copiedCount} 项${bytesInfo} ← ${clipboard.sourceServerName}`
            : `移动成功：${copiedCount} 项`
        );
        const sourceId = clipboard.sourceServerId;
        onClearClipboard();
        if (sourceId !== server.id) {
          onNotifyServerMutated?.(sourceId);
        }
      } else {
        onToast(
          isCross
            ? `跨主机粘贴成功：${copiedCount} 项${bytesInfo} ← ${clipboard.sourceServerName}`
            : `粘贴成功：${copiedCount} 项${bytesInfo}`
        );
      }
      void loadRemote(cwd);
    } catch (e: any) {
      onToast(`粘贴失败: ${e.message}`, "err");
    } finally {
      setTransferStatus(null);
    }
  }, [
    clipboard,
    busyTransfer,
    server.id,
    cwd,
    onToast,
    onClearClipboard,
    onNotifyServerMutated,
    loadRemote,
  ]);

  // Compress selected files/folders into <name>.tar.gz
  const handleCompressItems = useCallback(
    async (items: RemoteFileEntry[]) => {
      if (items.length === 0 || busyTransfer) return;
      const existingNames = new Set(entries.map((e) => e.name));
      const baseTitle =
        items.length === 1
          ? items[0].name.replace(/\/+$/, "")
          : `${items[0].name.replace(/\/+$/, "")}_and_${items.length - 1}_more`;
      let archiveName = `${baseTitle}.tar.gz`;
      let suffix = 1;
      while (existingNames.has(archiveName)) {
        archiveName = `${baseTitle}-${suffix}.tar.gz`;
        suffix++;
      }

      setTransferStatus(`正在压缩 ${items.length} 项 → ${archiveName}...`);
      try {
        const res = await api.sftpCompress(server.id, {
          base_dir: cwd,
          names: items.map((e) => e.name),
          archive_name: archiveName,
          format: "tar.gz",
        });
        onToast(`压缩完成：${res.archive_path || archiveName}`);
        void loadRemote(cwd);
      } catch (e: any) {
        onToast(`压缩失败: ${e.message}`, "err");
      } finally {
        setTransferStatus(null);
      }
    },
    [busyTransfer, entries, server.id, cwd, onToast, loadRemote]
  );

  // Extract selected archive into current cwd
  const handleExtractArchive = useCallback(
    async (entry: RemoteFileEntry) => {
      if (entry.is_dir || !isExtractableArchive(entry.name) || busyTransfer) return;
      setTransferStatus(`正在解压 ${entry.name}...`);
      try {
        const res = await api.sftpExtract(server.id, entry.path, cwd);
        onToast(`解压完成：${entry.name} → ${res.target_dir || cwd}`);
        void loadRemote(cwd);
      } catch (e: any) {
        onToast(`解压失败: ${e.message}`, "err");
      } finally {
        setTransferStatus(null);
      }
    },
    [busyTransfer, server.id, cwd, onToast, loadRemote]
  );

  // Delete single or multiple items via ConfirmDialog (NEVER window.confirm!)
  const handleDeleteItems = useCallback(
    async (items: RemoteFileEntry[]) => {
      if (items.length === 0) return;
      const single = items.length === 1 ? items[0] : null;
      const ok = await onConfirm({
        title: single
          ? single.is_dir
            ? "删除远端目录"
            : "删除远端文件"
          : `批量删除 ${items.length} 个远端项目`,
        message: single
          ? `确认永久删除远端路径？\n${single.path}`
          : `确认永久删除所选 ${items.length} 项？此操作不可恢复：\n${items
              .slice(0, 5)
              .map((i) => `• ${i.name}${i.is_dir ? "/" : ""}`)
              .join("\n")}${items.length > 5 ? `\n…等共 ${items.length} 项` : ""}`,
        confirmLabel: "确认删除",
        danger: true,
      });
      if (!ok) return;

      setTransferStatus(
        single ? `正在删除 ${single.name}...` : `正在删除 ${items.length} 项...`
      );
      try {
        for (const item of items) {
          await api.sftpRemove(server.id, item.path, item.is_dir);
        }
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          items.forEach((i) => next.delete(i.path));
          return next;
        });
        onToast(single ? `已删除：${single.name}` : `已删除 ${items.length} 项`);
        void loadRemote(cwd);
      } catch (e: any) {
        onToast(`删除失败: ${e.message}`, "err");
      } finally {
        setTransferStatus(null);
      }
    },
    [onConfirm, server.id, cwd, onToast, loadRemote]
  );

  const openRenameModal = useCallback(
    (entry: RemoteFileEntry) => {
      setInputModal({
        title: `重命名 ${entry.name}`,
        placeholder: "输入新名称",
        value: entry.name,
        onSubmit: async (val) => {
          const nextName = val.trim();
          if (!nextName || nextName === entry.name) return;
          await api.sftpRename(server.id, entry.path, joinRemotePath(cwd, nextName));
          onToast(`已重命名为：${nextName}`);
          void loadRemote(cwd);
        },
      });
    },
    [server.id, cwd, onToast, loadRemote]
  );

  const openNewFileModal = useCallback(() => {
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
    });
  }, [server.id, cwd, onToast, loadRemote]);

  const openNewFolderModal = useCallback(() => {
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
    });
  }, [server.id, cwd, onToast, loadRemote]);

  const openChmodModal = useCallback((entry: RemoteFileEntry) => {
    const bits = parseModeToBits(entry.mode);
    setChmodTarget({
      entry,
      bits,
      octalInput: bitsToOctal(bits),
    });
  }, []);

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

  // Multi-select click handler (Click, Cmd/Ctrl+Click, Shift+Click)
  const handleRowClick = (e: React.MouseEvent, entry: RemoteFileEntry, idx: number) => {
    e.stopPropagation();
    remotePaneRef.current?.focus();

    if (e.shiftKey && lastAnchorIdxRef.current !== null) {
      const start = Math.min(lastAnchorIdxRef.current, idx);
      const end = Math.max(lastAnchorIdxRef.current, idx);
      const next = new Set<string>();
      for (let i = start; i <= end; i++) {
        const item = filteredRemote[i];
        if (item) next.add(item.path);
      }
      setSelectedPaths(next);
      return;
    }

    if (e.metaKey || e.ctrlKey) {
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        if (next.has(entry.path)) {
          next.delete(entry.path);
        } else {
          next.add(entry.path);
        }
        return next;
      });
      lastAnchorIdxRef.current = idx;
      return;
    }

    setSelectedPaths(new Set([entry.path]));
    lastAnchorIdxRef.current = idx;
  };

  // Right-click on a file/folder row
  const handleRowContextMenu = (e: React.MouseEvent, entry: RemoteFileEntry, idx: number) => {
    e.preventDefault();
    e.stopPropagation();
    remotePaneRef.current?.focus();
    if (!selectedPaths.has(entry.path)) {
      setSelectedPaths(new Set([entry.path]));
      lastAnchorIdxRef.current = idx;
    }
    setMoreOpen(false);
    setCtxMenu({ x: e.clientX, y: e.clientY, targetEntry: entry });
  };

  // Right-click on empty area of SFTP list
  const handleEmptyContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    remotePaneRef.current?.focus();
    setSelectedPaths(new Set());
    lastAnchorIdxRef.current = null;
    setMoreOpen(false);
    setCtxMenu({ x: e.clientX, y: e.clientY, targetEntry: null });
  };

  // Keyboard shortcuts when Remote SFTP pane has focus
  const handleRemoteKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editorFile || chmodTarget || inputModal) return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if ((e.target as HTMLElement)?.isContentEditable) return;

    const meta = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (meta && !e.shiftKey && !e.altKey && key === "c") {
      if (selectedEntries.length > 0) {
        e.preventDefault();
        handleClipboardWrite("copy", selectedEntries);
      }
      return;
    }
    if (meta && !e.shiftKey && !e.altKey && key === "x") {
      if (selectedEntries.length > 0) {
        e.preventDefault();
        handleClipboardWrite("cut", selectedEntries);
      }
      return;
    }
    if (meta && !e.shiftKey && !e.altKey && key === "v") {
      if (clipboard && clipboard.items.length > 0) {
        e.preventDefault();
        void handlePasteClipboard();
      }
      return;
    }
    if (meta && !e.shiftKey && !e.altKey && key === "r") {
      e.preventDefault();
      void loadRemote(cwd);
      return;
    }
    if (meta && !e.shiftKey && !e.altKey && key === "a") {
      e.preventDefault();
      setSelectedPaths(new Set(filteredRemote.map((item) => item.path)));
      return;
    }
    if (e.altKey && e.shiftKey && key === "e") {
      if (selectedEntries.length === 1 && !selectedEntries[0].is_dir) {
        e.preventDefault();
        void handleOpenRemote(selectedEntries[0]);
      }
      return;
    }
    if (e.key === "F2") {
      if (selectedEntries.length === 1) {
        e.preventDefault();
        openRenameModal(selectedEntries[0]);
      }
      return;
    }
    if (e.key === "Enter") {
      if (selectedEntries.length === 1) {
        e.preventDefault();
        void handleOpenRemote(selectedEntries[0]);
      }
      return;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      if (selectedEntries.length > 0) {
        e.preventDefault();
        void handleDeleteItems(selectedEntries);
      }
      return;
    }
    if (e.key === "Escape") {
      if (ctxMenu) {
        setCtxMenu(null);
        setMoreOpen(false);
      } else if (selectedPaths.size > 0) {
        setSelectedPaths(new Set());
      }
    }
  };

  // Derived targets for active context menu
  const ctxSelection: RemoteFileEntry[] = useMemo(() => {
    if (!ctxMenu) return [];
    if (!ctxMenu.targetEntry) return [];
    if (selectedPaths.has(ctxMenu.targetEntry.path)) {
      return selectedEntries;
    }
    return [ctxMenu.targetEntry];
  }, [ctxMenu, selectedPaths, selectedEntries]);

  const ctxSingle = ctxSelection.length === 1 ? ctxSelection[0] : null;
  const ctxBookmarkTarget = ctxSingle?.is_dir ? ctxSingle.path : cwd;
  const ctxBookmarkPinned = pinnedBookmarks.includes(ctxBookmarkTarget);
  const ctxCdTarget = ctxSingle?.is_dir ? ctxSingle.path : cwd;
  const ctxCanExtract = Boolean(
    ctxSingle && !ctxSingle.is_dir && isExtractableArchive(ctxSingle.name) && !busyTransfer
  );
  const ctxCanPaste = Boolean(clipboard && clipboard.items.length > 0 && !busyTransfer);

  const closeMenu = () => {
    setCtxMenu(null);
    setMoreOpen(false);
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
    <div
      ref={dualContainerRef}
      className="flex flex-1 min-h-0 min-w-0 overflow-hidden surface-panel"
    >
      {/* LEFT PANE: Local Filesystem Browser (only in Local <-> Remote Dual-Pane mode) */}
      {dualPane && (
        <>
          <div
            data-testid="sftp-local-pane"
            style={{ width: `${dualRatio}%` }}
            className="flex shrink-0 min-w-0 flex-col"
          >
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
                    className="hex-input !h-7 w-full !py-1 font-mono text-[11px]"
                  />
                </form>
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted" />
                <input
                  value={localSearch}
                  onChange={(e) => setLocalSearch(e.target.value)}
                  placeholder="过滤本地文件..."
                  className="hex-input !h-7 w-full !py-0.5 pl-7 pr-2.5 text-[11px]"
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

                      <button
                        type="button"
                        disabled={busyTransfer}
                        onClick={() => void handleUploadFromLocalPane(entry)}
                        title={
                          entry.is_dir
                            ? `递归上传整个文件夹到远端 ${cwd}`
                            : `一键上传到远端 ${cwd}`
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-accent opacity-80 hover:opacity-100 cursor-pointer"
                      >
                        上传
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Draggable Splitter: Local ↔ Remote Dual-Pane SFTP */}
          <ResizableSplitter
            orientation="horizontal"
            data-testid="splitter-dual-sftp"
            title="拖动调整本地与远端 SFTP 比例，双击重置为 50%"
            onDragStart={() => dualRatio}
            onDragDelta={(deltaPx, startRatio) => {
              const totalW = dualContainerRef.current?.getBoundingClientRect().width || 0;
              if (totalW <= 0) return;
              const next = Math.min(
                MAX_DUAL_SFTP_RATIO,
                Math.max(MIN_DUAL_SFTP_RATIO, startRatio + (deltaPx / totalW) * 100)
              );
              setDualRatio(next);
            }}
            onDoubleClickReset={() => setDualRatio(DEFAULT_DUAL_SFTP_RATIO)}
          />
        </>
      )}

      {/* RIGHT (or SINGLE) PANE: Remote SFTP Explorer */}
      <div
        ref={remotePaneRef}
        tabIndex={0}
        onKeyDown={handleRemoteKeyDown}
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
        className="relative flex flex-1 flex-col min-h-0 min-w-0 outline-none"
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
              <span className="text-[10px] text-muted">右键菜单 · 支持拖拽上传与跨主机复制/剪切</span>
            </div>
          )}

          {/* Path Bar */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => navigateRemote(".")}
              title="远端用户主目录"
              className="hex-btn-ghost p-1"
            >
              <Home className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={goRemoteParent}
              disabled={!cwd || cwd === "/" || cwd === "."}
              title="返回上级目录"
              className="hex-btn-ghost p-1"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                navigateRemote(pathInput);
              }}
              className="flex-1 min-w-0"
            >
              <input
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                placeholder="输入远端路径按回车跳转..."
                className="hex-input !h-7 w-full !py-1 font-mono text-[11px]"
              />
            </form>

            {/* Saved Path Bookmarks Popover Button */}
            <div ref={bookmarksPopRef} className="relative">
              <button
                type="button"
                onClick={() => setBookmarksPopOpen((v) => !v)}
                title="收藏路径书签"
                className={`hex-btn-ghost p-1 ${
                  pinnedBookmarks.includes(cwd) || bookmarksPopOpen ? "!text-[var(--status-warn)]" : ""
                }`}
              >
                <Star
                  className={`h-3.5 w-3.5 ${
                    pinnedBookmarks.includes(cwd) ? "fill-current" : ""
                  }`}
                />
              </button>

              {bookmarksPopOpen && (
                <div className="hex-context-menu absolute right-0 top-full z-40 mt-1.5 w-64 p-2 space-y-1.5">
                  <div className="flex items-center justify-between px-1 pb-1 border-b border-subtle">
                    <span className="text-[11px] font-semibold text-primary">
                      已收藏路径 ({pinnedBookmarks.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleBookmarkPath(cwd)}
                      className="text-[10.5px] font-medium text-accent hover:underline cursor-pointer"
                    >
                      {pinnedBookmarks.includes(cwd) ? "取消收藏当前" : "+ 收藏当前目录"}
                    </button>
                  </div>
                  {pinnedBookmarks.length === 0 ? (
                    <div className="py-3 text-center text-[11px] text-muted">
                      暂无收藏路径，可在目录上右键「收藏路径」
                    </div>
                  ) : (
                    <div className="max-h-48 overflow-y-auto space-y-0.5">
                      {pinnedBookmarks.map((bp) => (
                        <div
                          key={bp}
                          className="group flex items-center justify-between gap-1 rounded-md px-2 py-1 hover:bg-[var(--bg-hover)]"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              navigateRemote(bp);
                              setBookmarksPopOpen(false);
                            }}
                            title={bp}
                            className="flex flex-1 items-center gap-1.5 min-w-0 text-left font-mono text-[11px] text-primary cursor-pointer"
                          >
                            <Bookmark className="h-3 w-3 shrink-0 text-[var(--status-warn)]" />
                            <span className="truncate">{bp}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleBookmarkPath(bp)}
                            title="移除收藏"
                            className="hex-btn-icon p-0.5 opacity-60 group-hover:opacity-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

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
              title="刷新远端目录 (⌘R)"
              className="hex-btn-ghost p-1"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin text-accent" : ""}`} />
            </button>
          </div>

          {/* Quick Bookmarks + Pinned Paths + Breadcrumbs */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1 overflow-x-auto text-[10.5px]">
              {DEFAULT_REMOTE_BOOKMARKS.map((bm) => (
                <button
                  key={bm.label}
                  type="button"
                  onClick={() => navigateRemote(bm.path)}
                  className={`shrink-0 rounded px-1.5 py-0.5 font-mono transition cursor-pointer ${
                    cwd === bm.path
                      ? "bg-[var(--accent-soft)] text-accent font-medium"
                      : "bg-[var(--bg-elevated)] text-muted hover:text-primary"
                  }`}
                >
                  {bm.label}
                </button>
              ))}
              {pinnedBookmarks.map((bp) => (
                <span
                  key={bp}
                  className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono transition ${
                    cwd === bp
                      ? "bg-[var(--status-warn-soft)] text-[var(--status-warn-text)] font-medium"
                      : "bg-[var(--bg-elevated)] text-secondary hover:text-primary"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => navigateRemote(bp)}
                    title={`跳转到收藏路径：${bp}`}
                    className="inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Star className="h-2.5 w-2.5 text-[var(--status-warn)] fill-current" />
                    <span>{shortBookmarkLabel(bp)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleBookmarkPath(bp)}
                    title="移除收藏"
                    className="opacity-50 hover:opacity-100 cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
              <span className="h-3 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />
              <div className="flex items-center gap-0.5 overflow-x-auto text-muted">
                {remoteBreadcrumbs.slice(-4).map((b, idx) => (
                  <React.Fragment key={b.path}>
                    {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 opacity-50" />}
                    <button
                      type="button"
                      onClick={() => navigateRemote(b.path)}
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
            <div className="relative flex-1 min-w-[110px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选文件... (右键打开菜单)"
                className="hex-input !h-7 w-full !py-0.5 pl-7 pr-2.5 text-[11px]"
              />
            </div>

            <button
              type="button"
              onClick={openNewFileModal}
              title="新建空文件"
              className="hex-btn-ghost px-2 py-1 text-[11px]"
            >
              <FilePlus2 className="h-3 w-3 text-[var(--status-info-text)]" />
              文件
            </button>
            <button
              type="button"
              onClick={openNewFolderModal}
              title="新建目录"
              className="hex-btn-ghost px-2 py-1 text-[11px]"
            >
              <FolderPlus className="h-3 w-3 text-[var(--status-warn)]" />
              目录
            </button>
            <button
              type="button"
              disabled={busyTransfer}
              onClick={() => void handleNativeUploadFiles()}
              title="上传文件..."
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

          {/* Non-Blocking Transfer Progress Bar */}
          {transferStatus && (
            <div className="flex items-center gap-2 rounded-md border border-[var(--status-info-border)] bg-[var(--status-info-soft)] px-2.5 py-1 text-[11px] text-[var(--status-info-text)]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              <span className="truncate font-medium">{transferStatus}</span>
            </div>
          )}

          {/* Cross-Server & Same-Server Clipboard Banner */}
          {clipboard && clipboard.items.length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px]">
              <div
                className="flex items-center gap-1.5 min-w-0 text-primary"
                title={clipboard.items.map((it) => it.path).join("\n")}
              >
                {clipboard.mode === "cut" ? (
                  <Scissors className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
                ) : (
                  <ClipboardPaste className="h-3.5 w-3.5 shrink-0 text-accent" />
                )}
                <span className="truncate">
                  剪贴板({clipboard.mode === "cut" ? "剪切" : "复制"})：
                  <strong className="font-semibold">{clipboard.items.length} 项</strong>来自{" "}
                  <strong className="font-semibold">{clipboard.sourceServerName}</strong>
                  {clipboard.items.length === 1 && (
                    <span className="ml-1 font-mono text-accent">
                      ({clipboard.items[0].name})
                    </span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={busyTransfer}
                  onClick={() => void handlePasteClipboard()}
                  className="hex-btn-primary px-2 py-0.5 text-[10.5px]"
                >
                  一键粘贴到当前目录 (⌘V)
                </button>
                <button
                  type="button"
                  onClick={onClearClipboard}
                  title="清空剪贴板"
                  className="hex-btn-icon p-0.5"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* HexHub Crisp Status Summary Line above File Table */}
        <div
          data-testid="sftp-status-summary"
          className="flex items-center justify-between gap-2 border-b border-subtle bg-[var(--bg-panel)] px-2.5 py-1 text-[10.5px] text-muted select-none"
        >
          <span className="truncate">
            已选 <span className="font-mono font-medium text-primary">{selectedEntries.length}</span>{" "}
            项，共 <span className="font-mono">{dirStats.files}</span> 个文件，
            <span className="font-mono">{dirStats.dirs}</span> 个文件夹，总大小{" "}
            <span className="font-mono">{formatBytes(dirStats.totalSize)}</span>
          </span>
          <span className="hidden sm:inline shrink-0 text-[10px] opacity-75">
            ⌘C/⌘X/⌘V · F2 · 右键菜单
          </span>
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
            <span className="w-16 text-right">操作</span>
          </div>
        </div>

        {/* Remote File List (Right-click on empty space opens empty-area HexHub context menu!) */}
        <div
          data-testid="sftp-file-list"
          onClick={() => {
            if (selectedPaths.size > 0) setSelectedPaths(new Set());
            remotePaneRef.current?.focus();
          }}
          onContextMenu={handleEmptyContextMenu}
          className="flex-1 overflow-y-auto select-none"
        >
          {error ? (
            <div className="p-4 text-[11.5px] text-[var(--status-err-text)] space-y-2">
              <div>{error}</div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void loadRemote(cwd);
                }}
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
          ) : (
            <div className="divide-y divide-subtle text-[11.5px]">
              {/* Parent Directory `..` Navigation Row */}
              {cwd && cwd !== "/" && cwd !== "." && (
                <div
                  data-testid="sftp-parent-row"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedPaths(new Set());
                    remotePaneRef.current?.focus();
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    goRemoteParent();
                  }}
                  className="group flex items-center justify-between gap-2 px-2.5 py-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <CornerLeftUp className="h-3.5 w-3.5 shrink-0 text-muted" />
                    <span className="font-mono text-[11.5px] font-medium text-secondary">..</span>
                    <span className="text-[10px] text-muted">返回上级目录</span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      goRemoteParent();
                    }}
                    className="hex-btn-icon px-1.5 py-0.5 text-[10px] opacity-0 group-hover:opacity-100"
                  >
                    进入
                  </button>
                </div>
              )}

              {filteredRemote.length === 0 ? (
                <div className="py-12 text-center space-y-1 text-[11.5px] text-muted">
                  <div>目录为空或无匹配项</div>
                  <div className="text-[10.5px] opacity-75">
                    右键打开操作菜单，或直接拖拽本机文件到此区域上传
                  </div>
                </div>
              ) : (
                filteredRemote.map((entry, idx) => {
                  const isSelected = selectedPaths.has(entry.path);
                  const isCutPending = cutPathsOnThisServer.has(entry.path);
                  const isArch = !entry.is_dir && isExtractableArchive(entry.name);

                  return (
                    <div
                      key={entry.path}
                      data-testid="sftp-entry-row"
                      data-selected={isSelected ? "true" : "false"}
                      onClick={(e) => handleRowClick(e, entry, idx)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        void handleOpenRemote(entry);
                      }}
                      onContextMenu={(e) => handleRowContextMenu(e, entry, idx)}
                      className={`group flex items-center justify-between gap-2 px-2.5 py-1.5 cursor-pointer transition-colors ${
                        isSelected
                          ? "bg-[var(--bg-active)]"
                          : "hover:bg-[var(--bg-hover)]"
                      } ${isCutPending ? "opacity-55" : ""}`}
                    >
                      <div className="flex flex-1 items-center gap-2 min-w-0">
                        {entry.is_dir ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
                        ) : entry.is_symlink ? (
                          <LinkIcon className="h-3.5 w-3.5 shrink-0 text-[var(--status-info-text)]" />
                        ) : isArch ? (
                          <FileArchive className="h-3.5 w-3.5 shrink-0 text-accent" />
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
                              title="点击修改权限 (chmod)"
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
                      </div>

                      {/* Compact Quick Row Actions + Context Menu Trigger */}
                      <div
                        className="flex items-center gap-0.5 shrink-0 opacity-70 group-hover:opacity-100"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {dualPane && (
                          <button
                            type="button"
                            disabled={busyTransfer}
                            onClick={() => void handleDownloadToLocalPane(entry)}
                            title={
                              entry.is_dir
                                ? `打包下载到左侧目录 ${localCwd}`
                                : `一键下载到左侧目录 ${localCwd}`
                            }
                            className="hex-btn-icon p-1 text-[var(--status-ok-text)]"
                          >
                            <ArrowLeft className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {!entry.is_dir && (
                          <button
                            type="button"
                            onClick={() => void handleOpenRemote(entry)}
                            title="在线编辑 (⌥⇧E)"
                            className="hex-btn-icon p-1 text-accent"
                          >
                            <FileCode2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyTransfer}
                          onClick={() => void handleDownloadSaveDialog(entry)}
                          title={entry.is_dir ? "打包下载目录 (.tar.gz)" : "下载到..."}
                          className="hex-btn-icon p-1 text-[var(--status-ok-text)]"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const rect = e.currentTarget.getBoundingClientRect();
                            if (!selectedPaths.has(entry.path)) {
                              setSelectedPaths(new Set([entry.path]));
                              lastAnchorIdxRef.current = idx;
                            }
                            setMoreOpen(false);
                            setCtxMenu({
                              x: rect.left,
                              y: rect.bottom + 4,
                              targetEntry: entry,
                            });
                          }}
                          title="更多操作（右键菜单）"
                          className="hex-btn-icon p-1"
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Bottom Status Bar */}
        <div className="border-t border-subtle px-2.5 py-1 flex items-center justify-between text-[10px] text-muted font-mono">
          <span>{filteredRemote.length} 项</span>
          <span className="truncate max-w-[65%]">{cwd}</span>
        </div>
      </div>

      {/* Full HexHub Right-Click Context Menu */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          data-testid="sftp-context-menu"
          style={{ left: ctxPos.x, top: ctxPos.y }}
          onContextMenu={(e) => e.preventDefault()}
          className="hex-context-menu fixed z-[60]"
        >
          {/* Top Quick-Action Strip: 操作 + 4 Compact Icon Buttons */}
          <div className="hex-menu-quickbar">
            <span className="text-[11px] font-medium text-muted">操作</span>
            <div className="flex items-center gap-0.5">
              {/* 1. Locate in Terminal (cd) */}
              <button
                type="button"
                disabled={!onCdToTerminal}
                title={`定位到终端 (cd ${ctxCdTarget})`}
                aria-label="定位到终端"
                onClick={() => {
                  const dir = ctxCdTarget;
                  closeMenu();
                  onCdToTerminal?.(dir);
                }}
                className="hex-menu-quickbtn"
              >
                <Crosshair className="h-3.5 w-3.5" />
              </button>

              {/* 2. Paste (⌘V) */}
              <button
                type="button"
                disabled={!ctxCanPaste}
                title={
                  clipboard && clipboard.items.length > 0
                    ? `粘贴来自 ${clipboard.sourceServerName} 的 ${clipboard.items.length} 项 (⌘V)`
                    : "粘贴 (⌘V)"
                }
                aria-label="粘贴"
                onClick={() => {
                  closeMenu();
                  void handlePasteClipboard();
                }}
                className="hex-menu-quickbtn"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
              </button>

              {/* 3. Cut (⌘X) */}
              <button
                type="button"
                disabled={ctxSelection.length === 0}
                title={
                  ctxSelection.length > 0
                    ? `剪切所选 ${ctxSelection.length} 项 (⌘X)`
                    : "剪切 (⌘X)"
                }
                aria-label="剪切"
                onClick={() => {
                  const list = ctxSelection;
                  closeMenu();
                  handleClipboardWrite("cut", list);
                }}
                className="hex-menu-quickbtn"
              >
                <Scissors className="h-3.5 w-3.5" />
              </button>

              {/* 4. Copy (⌘C) */}
              <button
                type="button"
                disabled={ctxSelection.length === 0}
                title={
                  ctxSelection.length > 0
                    ? `复制所选 ${ctxSelection.length} 项 (⌘C)`
                    : "复制 (⌘C)"
                }
                aria-label="复制"
                onClick={() => {
                  const list = ctxSelection;
                  closeMenu();
                  handleClipboardWrite("copy", list);
                }}
                className="hex-menu-quickbtn"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Primary Actions: 打开 / 编辑 / 刷新 */}
          <button
            type="button"
            disabled={!ctxSingle}
            onClick={() => {
              if (!ctxSingle) return;
              const target = ctxSingle;
              closeMenu();
              void handleOpenRemote(target);
            }}
            className="hex-menu-item"
          >
            <FolderOpen className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>打开</span>
            <span className="hex-menu-shortcut">Enter</span>
          </button>

          <button
            type="button"
            disabled={!ctxSingle || ctxSingle.is_dir}
            onClick={() => {
              if (!ctxSingle || ctxSingle.is_dir) return;
              const target = ctxSingle;
              closeMenu();
              void handleOpenRemote(target);
            }}
            className="hex-menu-item"
          >
            <FileCode2 className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>编辑</span>
            <span className="hex-menu-shortcut">⌥⇧E</span>
          </button>

          <button
            type="button"
            onClick={() => {
              closeMenu();
              void loadRemote(cwd);
            }}
            className="hex-menu-item"
          >
            <RefreshCw className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>刷新</span>
            <span className="hex-menu-shortcut">⌘R</span>
          </button>

          <div className="hex-menu-sep" />

          {/* Bookmark & Transfer Actions */}
          <button
            type="button"
            onClick={() => {
              const path = ctxBookmarkTarget;
              closeMenu();
              toggleBookmarkPath(path);
            }}
            className="hex-menu-item"
          >
            <Star
              className={`h-3.5 w-3.5 shrink-0 ${
                ctxBookmarkPinned ? "text-[var(--status-warn)] fill-current" : "text-secondary"
              }`}
            />
            <span>{ctxBookmarkPinned ? "取消收藏路径" : "收藏路径"}</span>
          </button>

          <button
            type="button"
            disabled={!ctxSingle || busyTransfer}
            onClick={() => {
              if (!ctxSingle) return;
              const target = ctxSingle;
              closeMenu();
              void handleDownloadSaveDialog(target);
            }}
            className="hex-menu-item"
          >
            <Download className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>下载到...</span>
          </button>

          <button
            type="button"
            disabled={busyTransfer}
            onClick={() => {
              closeMenu();
              void handleNativeUploadFiles();
            }}
            className="hex-menu-item"
          >
            <Upload className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>上传文件...</span>
          </button>

          <button
            type="button"
            disabled={busyTransfer}
            onClick={() => {
              closeMenu();
              void handleNativeUploadFolder();
            }}
            className="hex-menu-item"
          >
            <FolderUp className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>上传文件夹...</span>
          </button>

          <div className="hex-menu-sep" />

          {/* Archive Operations: 压缩 / 解压 */}
          <button
            type="button"
            disabled={ctxSelection.length === 0 || busyTransfer}
            onClick={() => {
              const list = ctxSelection;
              closeMenu();
              void handleCompressItems(list);
            }}
            className="hex-menu-item"
          >
            <Archive className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>
              压缩{ctxSelection.length > 1 ? ` (${ctxSelection.length} 项)` : ""}
            </span>
          </button>

          <button
            type="button"
            disabled={!ctxCanExtract}
            onClick={() => {
              if (!ctxSingle) return;
              const target = ctxSingle;
              closeMenu();
              void handleExtractArchive(target);
            }}
            className="hex-menu-item"
          >
            <FileArchive className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>解压</span>
          </button>

          <div className="hex-menu-sep" />

          {/* Rename / Delete / More Submenu */}
          <button
            type="button"
            disabled={!ctxSingle}
            onClick={() => {
              if (!ctxSingle) return;
              const target = ctxSingle;
              closeMenu();
              openRenameModal(target);
            }}
            className="hex-menu-item"
          >
            <Edit3 className="h-3.5 w-3.5 text-secondary shrink-0" />
            <span>重命名</span>
            <span className="hex-menu-shortcut">F2</span>
          </button>

          <button
            type="button"
            disabled={ctxSelection.length === 0 || busyTransfer}
            title="删除 (Backspace)"
            onClick={() => {
              const list = ctxSelection;
              closeMenu();
              void handleDeleteItems(list);
            }}
            className="hex-menu-item hex-menu-item-danger"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>
              删除{ctxSelection.length > 1 ? ` (${ctxSelection.length} 项)` : ""}
            </span>
            <span className="hex-menu-shortcut">⌫</span>
          </button>

          {/* 更多 ▸ Submenu */}
          <div
            className="relative"
            onMouseEnter={() => setMoreOpen(true)}
            onMouseLeave={() => setMoreOpen(false)}
          >
            <button
              type="button"
              data-active={moreOpen ? "true" : "false"}
              onClick={(e) => {
                e.stopPropagation();
                setMoreOpen((v) => !v);
              }}
              className="hex-menu-item"
            >
              <MoreHorizontal className="h-3.5 w-3.5 text-secondary shrink-0" />
              <span>更多</span>
              <ChevronRight className="ml-auto h-3.5 w-3.5 text-muted" />
            </button>

            {moreOpen && (
              <div
                data-testid="sftp-more-submenu-bridge"
                className={`absolute z-[60] ${
                  submenuFlipLeft ? "right-full pr-1" : "left-full pl-1"
                } ${submenuFlipUp ? "bottom-0" : "top-0"}`}
              >
                <div
                  data-testid="sftp-more-submenu"
                  className="hex-context-menu !min-w-[184px]"
                >
                  <button
                    type="button"
                    disabled={!ctxSingle}
                    onClick={() => {
                      if (!ctxSingle) return;
                      const target = ctxSingle;
                      closeMenu();
                      openChmodModal(target);
                    }}
                    className="hex-menu-item"
                  >
                    <Shield className="h-3.5 w-3.5 text-secondary shrink-0" />
                    <span>修改权限 (chmod)</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const text =
                        ctxSelection.length > 0
                          ? ctxSelection.map((i) => i.path).join("\n")
                          : cwd;
                      closeMenu();
                      await copyToClipboard(text);
                      onToast(
                        ctxSelection.length > 1
                          ? `已复制 ${ctxSelection.length} 条完整路径`
                          : `已复制路径：${text}`
                      );
                    }}
                    className="hex-menu-item"
                  >
                    <Copy className="h-3.5 w-3.5 text-secondary shrink-0" />
                    <span>复制完整路径</span>
                  </button>
                  <div className="hex-menu-sep" />
                  <button
                    type="button"
                    onClick={() => {
                      closeMenu();
                      openNewFileModal();
                    }}
                    className="hex-menu-item"
                  >
                    <FilePlus2 className="h-3.5 w-3.5 text-[var(--status-info-text)] shrink-0" />
                    <span>新建文件</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeMenu();
                      openNewFolderModal();
                    }}
                    className="hex-menu-item"
                  >
                    <FolderPlus className="h-3.5 w-3.5 text-[var(--status-warn)] shrink-0" />
                    <span>新建文件夹</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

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
