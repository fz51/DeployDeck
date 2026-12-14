import React, { useEffect, useMemo, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  Activity,
  ArrowUp,
  ChevronRight,
  Columns2,
  Cpu,
  Download,
  Edit3,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Home,
  Link as LinkIcon,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server as ServerIcon,
  Terminal as TermIcon,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import {
  api,
  buildTerminalWsUrl,
  formatBytes,
  openExternalTerminal,
  pickFile,
  pickSavePath,
} from "../lib/api";
import type {
  AppSettings,
  RemoteFileEntry,
  Server,
  ServerMetrics,
} from "../lib/types";
import type { ConfirmDialogOptions } from "../components/ConfirmDialog";

interface Props {
  servers: Server[];
  settings: AppSettings | null;
  onRefreshAll: () => Promise<void>;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

const QUICK_COMMANDS = [
  { label: "磁盘空间", cmd: "df -h" },
  { label: "内存占用", cmd: "free -h" },
  { label: "监听端口", cmd: "ss -tulpn || netstat -tulpn" },
  { label: "Docker 容器", cmd: "docker ps -a" },
  { label: "系统负载", cmd: "uptime && ps aux --sort=-%cpu | head -n 10" },
  { label: "Nginx 状态", cmd: "systemctl status nginx --no-pager | head -n 12" },
];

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
  deploy_root: "/opt/apps",
  gateway_port: 80,
  run_user: "root",
  tags: [],
  notes: "",
});

/** 单个主机多标签会话面板（HexHub 风格：终端 + SFTP 文件浏览器 + 实时监控条） */
const HostSessionPane: React.FC<{
  server: Server;
  active: boolean;
  settings: AppSettings | null;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}> = ({ server, active, settings, onConfirm, onToast }) => {
  const termContainerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<XTerm | null>(null);

  const [connStatus, setConnStatus] = useState<"connecting" | "connected" | "closed">("connecting");
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [layout, setLayout] = useState<"split" | "terminal" | "sftp">("split");
  const [showSnippets, setShowSnippets] = useState(true);

  // Live metrics
  const [metrics, setMetrics] = useState<ServerMetrics | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  // SFTP Explorer state
  const [cwd, setCwd] = useState<string>(".");
  const [pathInput, setPathInput] = useState<string>(".");
  const [entries, setEntries] = useState<RemoteFileEntry[]>([]);
  const [loadingSftp, setLoadingSftp] = useState(false);
  const [sftpError, setSftpError] = useState<string | null>(null);
  const [sftpSearch, setSftpSearch] = useState("");
  const [uploading, setUploading] = useState(false);

  // Remote text editor modal
  const [editorFile, setEditorFile] = useState<{ path: string; content: string } | null>(null);
  const [savingEditor, setSavingEditor] = useState(false);

  // Mkdir / Rename prompt modal (avoiding broken window.prompt)
  const [inputModal, setInputModal] = useState<{
    title: string;
    placeholder: string;
    value: string;
    onSubmit: (val: string) => Promise<void>;
  } | null>(null);

  // Initialize xterm + WebSocket PTY
  useEffect(() => {
    if (!termContainerRef.current) return;
    setConnStatus("connecting");

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.25,
      fontFamily: "JetBrains Mono, Menlo, Monaco, Consolas, monospace",
      theme: {
        background: "#090d16",
        foreground: "#e2e8f0",
        cursor: "#38bdf8",
        selectionBackground: "rgba(56, 189, 248, 0.3)",
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(termContainerRef.current);
    try {
      fitAddon.fit();
    } catch {}
    term.writeln(
      `\x1b[36m[DeployDeck SSH] 正在连接 ${server.user}@${server.host}:${server.port} ...\x1b[0m`
    );

    const wsUrl = buildTerminalWsUrl(server.id, term.cols || 100, term.rows || 30);
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;
    fitRef.current = fitAddon;
    termRef.current = term;

    ws.onopen = () => {
      setConnStatus("connected");
      ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === "string") term.write(ev.data);
    };
    ws.onclose = () => {
      setConnStatus("closed");
      term.writeln("\r\n\x1b[33m[会话已断开，可点击右上角「重连」恢复]\x1b[0m");
    };
    ws.onerror = () => setConnStatus("closed");

    const dataDisp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    const ro = new ResizeObserver(() => {
      try {
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {}
    });
    ro.observe(termContainerRef.current);

    return () => {
      ro.disconnect();
      dataDisp.dispose();
      try {
        ws.close();
      } catch {}
      term.dispose();
      wsRef.current = null;
      fitRef.current = null;
      termRef.current = null;
    };
  }, [server.id, reconnectSeq]);

  // Refit terminal whenever tab becomes active or layout changes
  useEffect(() => {
    if (!active || layout === "sftp") return;
    const t = setTimeout(() => {
      try {
        fitRef.current?.fit();
        const term = termRef.current;
        const ws = wsRef.current;
        if (term && ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {}
    }, 60);
    return () => clearTimeout(t);
  }, [active, layout, showSnippets]);

  const loadMetrics = async () => {
    setLoadingMetrics(true);
    try {
      const m = await api.getServerMetrics(server.id);
      setMetrics(m);
    } catch {
      // silent
    } finally {
      setLoadingMetrics(false);
    }
  };

  const loadSftp = async (targetPath: string) => {
    setLoadingSftp(true);
    setSftpError(null);
    try {
      const res = await api.sftpList(server.id, targetPath);
      setCwd(res.cwd);
      setPathInput(res.cwd);
      setEntries(res.entries || []);
    } catch (e: any) {
      setSftpError(e.message || "加载 SFTP 目录失败");
    } finally {
      setLoadingSftp(false);
    }
  };

  useEffect(() => {
    loadMetrics();
    loadSftp(".");
  }, [server.id]);

  const sendCommand = (cmd: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      onToast("终端未连接，请先重连", "err");
      return;
    }
    ws.send(JSON.stringify({ type: "input", data: cmd + "\n" }));
    termRef.current?.focus();
  };

  const goParentDir = () => {
    if (!cwd || cwd === "/") return;
    const parts = cwd.replace(/\/+$/, "").split("/");
    parts.pop();
    const next = parts.length <= 1 ? "/" : parts.join("/");
    loadSftp(next);
  };

  const handleOpenFile = async (entry: RemoteFileEntry) => {
    if (entry.is_dir) {
      loadSftp(entry.path);
      return;
    }
    try {
      const res = await api.sftpRead(server.id, entry.path);
      setEditorFile({ path: res.path, content: res.content });
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleSaveEditor = async () => {
    if (!editorFile) return;
    setSavingEditor(true);
    try {
      await api.sftpWrite(server.id, editorFile.path, editorFile.content);
      onToast(`已保存远端文件：${editorFile.path}`);
      setEditorFile(null);
      loadSftp(cwd);
    } catch (e: any) {
      onToast(e.message, "err");
    } finally {
      setSavingEditor(false);
    }
  };

  const handleUploadLocal = async () => {
    const localPath = await pickFile("选择要上传到当前远端目录的文件");
    if (!localPath) return;
    const baseName = localPath.split(/[/\\]/).pop() || "upload.bin";
    const remotePath = cwd.endsWith("/") ? `${cwd}${baseName}` : `${cwd}/${baseName}`;
    setUploading(true);
    try {
      await api.sftpUpload(server.id, localPath, remotePath);
      onToast(`上传成功：${remotePath}`);
      loadSftp(cwd);
    } catch (e: any) {
      onToast(`上传失败: ${e.message}`, "err");
    } finally {
      setUploading(false);
    }
  };

  const handleDownloadRemote = async (entry: RemoteFileEntry) => {
    const savePath = await pickSavePath(entry.name, `下载远端文件：${entry.name}`);
    if (!savePath) return;
    try {
      const res = await api.sftpDownload(server.id, entry.path, savePath);
      onToast(`下载完成（${formatBytes(res.bytes)}）：${res.local_path}`);
    } catch (e: any) {
      onToast(`下载失败: ${e.message}`, "err");
    }
  };

  const handleDeleteEntry = async (entry: RemoteFileEntry) => {
    const ok = await onConfirm({
      title: entry.is_dir ? "删除远端目录" : "删除远端文件",
      message: `确认永久删除远端路径？\n${entry.path}`,
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.sftpRemove(server.id, entry.path, entry.is_dir);
      onToast(`已删除 ${entry.name}`);
      loadSftp(cwd);
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const filteredEntries = useMemo(() => {
    const q = sftpSearch.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, sftpSearch]);

  const breadcrumbs = useMemo(() => {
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

  return (
    <div className={active ? "flex flex-1 flex-col min-h-0 overflow-hidden" : "hidden"}>
      {/* Session Toolbar + Live Metrics Strip */}
      <div className="surface-panel flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-full ${
                connStatus === "connected"
                  ? "bg-emerald-400"
                  : connStatus === "connecting"
                  ? "bg-sky-400 animate-pulse"
                  : "bg-rose-400"
              }`}
            />
            <span className="font-mono font-medium">
              {server.user}@{server.host}:{server.port}
            </span>
          </div>

          {metrics && metrics.online && (
            <div className="hidden xl:flex items-center gap-3 rounded-lg border border-slate-800/80 bg-slate-900/50 px-2.5 py-1 text-[11px] font-mono">
              <span className="flex items-center gap-1 text-sky-300">
                <Cpu className="h-3 w-3" /> CPU {metrics.cpu_percent.toFixed(0)}%
              </span>
              <span className="text-indigo-300">
                RAM {metrics.mem_percent.toFixed(0)}% ({Math.round(metrics.mem_used_mb)}M)
              </span>
              <span className="flex items-center gap-1 text-emerald-300">
                <HardDrive className="h-3 w-3" /> {metrics.disk_percent.toFixed(0)}%
              </span>
              <span className="text-muted">Load {metrics.load_1.toFixed(2)}</span>
            </div>
          )}
          <button
            onClick={loadMetrics}
            disabled={loadingMetrics}
            title="刷新主机资源监控"
            className="rounded-md border border-slate-700/70 p-1 text-muted hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
          >
            <Activity className={`h-3.5 w-3.5 ${loadingMetrics ? "animate-spin text-sky-400" : ""}`} />
          </button>
        </div>

        <div className="flex items-center gap-2">
          {/* HexHub Split View Selector */}
          <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-900/60 p-0.5 text-[11px]">
            <button
              onClick={() => setLayout("split")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 cursor-pointer ${
                layout === "split" ? "bg-sky-600 text-white" : "text-muted hover:text-slate-100"
              }`}
            >
              <Columns2 className="h-3 w-3" />
              分屏
            </button>
            <button
              onClick={() => setLayout("terminal")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 cursor-pointer ${
                layout === "terminal" ? "bg-sky-600 text-white" : "text-muted hover:text-slate-100"
              }`}
            >
              <TermIcon className="h-3 w-3" />
              终端
            </button>
            <button
              onClick={() => setLayout("sftp")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 cursor-pointer ${
                layout === "sftp" ? "bg-sky-600 text-white" : "text-muted hover:text-slate-100"
              }`}
            >
              <FolderOpen className="h-3 w-3" />
              文件
            </button>
          </div>

          <button
            onClick={() => setShowSnippets((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] cursor-pointer ${
              showSnippets
                ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                : "border-slate-700/80 text-muted hover:bg-slate-800"
            }`}
          >
            <Zap className="h-3 w-3" />
            快捷命令
          </button>
          <button
            onClick={async () => {
              try {
                await openExternalTerminal({
                  host: server.host,
                  port: server.port,
                  user: server.user,
                  key_path: server.key_path,
                  terminal_pref: settings?.external_terminal,
                  custom_cmd: settings?.external_terminal_cmd,
                });
              } catch (e: any) {
                onToast(e.message, "err");
              }
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 px-2 py-1 text-[11px] hover:bg-slate-800 cursor-pointer"
          >
            <ExternalLink className="h-3 w-3" />
            外部终端
          </button>
          <button
            onClick={() => setReconnectSeq((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 px-2 py-1 text-[11px] hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
            重连
          </button>
        </div>
      </div>

      {/* Main Split Workspace: Left SSH Terminal + Right SFTP Explorer */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* SSH Terminal Pane */}
        <div
          className={
            layout === "sftp"
              ? "hidden"
              : layout === "terminal"
              ? "flex flex-1 flex-col min-w-0 bg-[#090d16]"
              : "flex flex-1 flex-col min-w-0 border-r border-slate-800/80 bg-[#090d16]"
          }
        >
          {showSnippets && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/80 bg-[#0d1322] px-3 py-1.5 text-[11px]">
              <span className="text-slate-500">一键执行：</span>
              {QUICK_COMMANDS.map((q) => (
                <button
                  key={q.label}
                  onClick={() => sendCommand(q.cmd)}
                  className="rounded-md border border-slate-700/80 bg-slate-900/70 px-2 py-0.5 text-slate-300 hover:border-sky-500/60 hover:text-sky-300 cursor-pointer"
                  title={q.cmd}
                >
                  {q.label}
                </button>
              ))}
            </div>
          )}
          <div ref={termContainerRef} className="flex-1 min-h-0 p-2" />
        </div>

        {/* SFTP File Browser Pane */}
        {layout !== "terminal" && (
          <div
            className={`surface-panel flex flex-col min-h-0 ${
              layout === "sftp" ? "flex-1" : "w-[440px] xl:w-[500px] shrink-0"
            }`}
          >
            {/* SFTP Path & Actions Bar */}
            <div className="border-b border-slate-800/80 p-2.5 space-y-2 text-xs">
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => loadSftp(".")}
                  title="用户主目录"
                  className="rounded-md border border-slate-700/80 p-1.5 hover:bg-slate-800 cursor-pointer"
                >
                  <Home className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={goParentDir}
                  title="返回上级目录"
                  className="rounded-md border border-slate-700/80 p-1.5 hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    loadSftp(pathInput);
                  }}
                  className="flex-1"
                >
                  <input
                    value={pathInput}
                    onChange={(e) => setPathInput(e.target.value)}
                    placeholder="输入远端路径按回车跳转..."
                    className="w-full rounded-md border border-slate-700/80 bg-slate-950/70 px-2.5 py-1 font-mono text-[11px] outline-none focus:border-sky-500"
                  />
                </form>
                <button
                  onClick={() => loadSftp(cwd)}
                  disabled={loadingSftp}
                  title="刷新目录"
                  className="rounded-md border border-slate-700/80 p-1.5 hover:bg-slate-800 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingSftp ? "animate-spin text-sky-400" : ""}`} />
                </button>
              </div>

              {/* Breadcrumbs + Action Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-0.5 overflow-x-auto text-[11px] text-muted max-w-[230px]">
                  {breadcrumbs.slice(-4).map((b, idx) => (
                    <React.Fragment key={b.path}>
                      {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 opacity-50" />}
                      <button
                        onClick={() => loadSftp(b.path)}
                        className="truncate rounded px-1 hover:bg-slate-800 hover:text-sky-300 cursor-pointer"
                      >
                        {b.label}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() =>
                      setInputModal({
                        title: "新建远端文件夹",
                        placeholder: "输入文件夹名称",
                        value: "",
                        onSubmit: async (val) => {
                          const dirName = val.trim();
                          if (!dirName) return;
                          const target = cwd.endsWith("/") ? `${cwd}${dirName}` : `${cwd}/${dirName}`;
                          await api.sftpMkdir(server.id, target);
                          onToast(`已创建目录：${dirName}`);
                          loadSftp(cwd);
                        },
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 px-2 py-1 text-[11px] hover:bg-slate-800 cursor-pointer"
                  >
                    <FolderPlus className="h-3 w-3 text-amber-400" />
                    新建目录
                  </button>
                  <button
                    disabled={uploading}
                    onClick={handleUploadLocal}
                    className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
                  >
                    {uploading ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Upload className="h-3 w-3" />
                    )}
                    上传文件
                  </button>
                </div>
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3 w-3 text-slate-500" />
                <input
                  value={sftpSearch}
                  onChange={(e) => setSftpSearch(e.target.value)}
                  placeholder="过滤当前目录文件..."
                  className="w-full rounded-md border border-slate-800 bg-slate-950/50 py-1 pl-7 pr-2.5 text-[11px] outline-none focus:border-sky-500"
                />
              </div>
            </div>

            {/* SFTP File List */}
            <div className="flex-1 overflow-auto">
              {sftpError ? (
                <div className="p-4 text-xs text-rose-300 space-y-2">
                  <div>{sftpError}</div>
                  <button
                    onClick={() => loadSftp(cwd)}
                    className="rounded border border-rose-500/40 px-2.5 py-1 hover:bg-rose-500/15 cursor-pointer"
                  >
                    重试连接 SFTP
                  </button>
                </div>
              ) : loadingSftp && entries.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  正在读取远端目录...
                </div>
              ) : filteredEntries.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted">目录为空或无匹配项</div>
              ) : (
                <div className="divide-y divide-slate-800/50 text-xs">
                  {filteredEntries.map((entry) => (
                    <div
                      key={entry.path}
                      onDoubleClick={() => handleOpenFile(entry)}
                      className="group flex items-center justify-between gap-2 px-3 py-1.5 hover:bg-slate-800/40"
                    >
                      <button
                        onClick={() => handleOpenFile(entry)}
                        className="flex flex-1 items-center gap-2 min-w-0 text-left cursor-pointer"
                      >
                        {entry.is_dir ? (
                          <Folder className="h-4 w-4 shrink-0 text-amber-400" />
                        ) : entry.is_symlink ? (
                          <LinkIcon className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                        ) : (
                          <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[12px]">{entry.name}</div>
                          <div className="flex items-center gap-2 text-[10px] text-muted font-mono">
                            <span>{entry.is_dir ? "目录" : formatBytes(entry.size)}</span>
                            <span>{entry.mode}</span>
                            <span>{entry.modified_at}</span>
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-0.5 shrink-0 opacity-75 group-hover:opacity-100">
                        {!entry.is_dir && (
                          <>
                            <button
                              onClick={() => handleOpenFile(entry)}
                              title="在线查看 / 编辑文本"
                              className="rounded p-1 hover:bg-slate-700/70 text-sky-300 cursor-pointer"
                            >
                              <FileCode2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => handleDownloadRemote(entry)}
                              title="下载到本地"
                              className="rounded p-1 hover:bg-slate-700/70 text-emerald-300 cursor-pointer"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          onClick={() =>
                            setInputModal({
                              title: `重命名 ${entry.name}`,
                              placeholder: "输入新名称",
                              value: entry.name,
                              onSubmit: async (val) => {
                                const nextName = val.trim();
                                if (!nextName || nextName === entry.name) return;
                                const newPath = cwd.endsWith("/")
                                  ? `${cwd}${nextName}`
                                  : `${cwd}/${nextName}`;
                                await api.sftpRename(server.id, entry.path, newPath);
                                onToast("重命名成功");
                                loadSftp(cwd);
                              },
                            })
                          }
                          title="重命名"
                          className="rounded p-1 hover:bg-slate-700/70 text-slate-300 cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteEntry(entry)}
                          title="删除"
                          className="rounded p-1 hover:bg-rose-500/20 text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Inline Remote Text File Editor Modal */}
      {editorFile && (
        <div
          onClick={() => setEditorFile(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-5 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card flex h-[82vh] w-full max-w-4xl flex-col rounded-xl border border-slate-700 p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold">远端文件在线编辑</div>
                <div className="truncate font-mono text-[11px] text-sky-400">{editorFile.path}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  disabled={savingEditor}
                  onClick={handleSaveEditor}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
                >
                  {savingEditor ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  保存回服务器
                </button>
                <button
                  onClick={() => setEditorFile(null)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <textarea
              value={editorFile.content}
              onChange={(e) => setEditorFile({ ...editorFile, content: e.target.value })}
              spellCheck={false}
              className="mt-3 flex-1 rounded-lg border border-slate-700 bg-[#070b12] p-3 font-mono text-xs leading-5 text-slate-200 outline-none focus:border-sky-500"
            />
          </div>
        </div>
      )}

      {/* Simple Input Modal (mkdir / rename) */}
      {inputModal && (
        <div
          onClick={() => setInputModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card w-full max-w-sm rounded-xl border border-slate-700 p-4 space-y-3 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{inputModal.title}</h3>
              <button
                onClick={() => setInputModal(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 cursor-pointer"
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
                }
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none focus:border-sky-500"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setInputModal(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={async () => {
                  try {
                    await inputModal.onSubmit(inputModal.value);
                    setInputModal(null);
                  } catch (err: any) {
                    onToast(err.message, "err");
                  }
                }}
                className="rounded-lg bg-sky-600 px-3.5 py-1.5 font-medium text-white cursor-pointer"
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

export const RemoteHubPage: React.FC<Props> = ({
  servers,
  settings,
  onRefreshAll,
  onConfirm,
  onToast,
}) => {
  // Opened session tabs: each stores { tabId, serverId }
  const [tabs, setTabs] = useState<Array<{ tabId: string; serverId: string }>>([]);
  const [activeTabId, setActiveTabId] = useState<string>("assets");

  // Assets view filters
  const [search, setSearch] = useState("");
  const [activeTag, setActiveTag] = useState<string>("all");

  // Add/Edit server modal
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Partial<Server>>(emptyServerForm());
  const [tagsInput, setTagsInput] = useState("");
  const [isEditMode, setIsEditMode] = useState(false);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    servers.forEach((s) => (s.tags || []).forEach((t) => set.add(t)));
    return Array.from(set);
  }, [servers]);

  const filteredServers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return servers.filter((s) => {
      if (activeTag !== "all" && !(s.tags || []).includes(activeTag)) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.host.toLowerCase().includes(q) ||
        s.user.toLowerCase().includes(q) ||
        (s.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [servers, search, activeTag]);

  const openSession = (srv: Server) => {
    const existing = tabs.find((t) => t.serverId === srv.id);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    const tabId = `sess-${srv.id}-${Date.now()}`;
    setTabs((prev) => [...prev, { tabId, serverId: srv.id }]);
    setActiveTabId(tabId);
  };

  const closeTab = (tabId: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.tabId !== tabId);
      if (activeTabId === tabId) {
        setActiveTabId(next[next.length - 1]?.tabId || "assets");
      }
      return next;
    });
  };

  const openAddModal = () => {
    setEditing(emptyServerForm());
    setTagsInput("");
    setIsEditMode(false);
    setShowModal(true);
  };

  const openEditModal = (srv: Server) => {
    setEditing({ ...srv, password: "", key_passphrase: "" });
    setTagsInput((srv.tags || []).join(", "));
    setIsEditMode(true);
    setShowModal(true);
  };

  const handleSaveServer = async () => {
    try {
      const tags = tagsInput
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const payload = {
        ...editing,
        tags,
        key_path: editing.auth_type === "password" ? "" : editing.key_path || "",
        jump_host_id: editing.jump_host_id || null,
      };
      await api.saveServer(payload, isEditMode);
      setShowModal(false);
      await onRefreshAll();
      onToast(isEditMode ? "主机配置已更新" : "已添加新主机");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleDeleteServer = async (srv: Server) => {
    const ok = await onConfirm({
      title: "删除远程主机",
      message: `确认从主机池删除「${srv.name}」(${srv.host})？`,
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteServer(srv.id);
      setTabs((prev) => prev.filter((t) => t.serverId !== srv.id));
      await onRefreshAll();
      onToast("主机已删除");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  return (
    <div className="flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden">
      {/* HexHub Multi-Tab Bar */}
      <div className="surface-panel flex items-center justify-between gap-2 border-b px-3 pt-2">
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            onClick={() => setActiveTabId("assets")}
            className={`inline-flex items-center gap-1.5 rounded-t-lg border-x border-t px-3.5 py-2 text-xs font-medium transition cursor-pointer ${
              activeTabId === "assets"
                ? "border-slate-700/80 bg-[var(--bg-app)] text-sky-400"
                : "border-transparent text-muted hover:text-slate-100"
            }`}
          >
            <ServerIcon className="h-3.5 w-3.5" />
            主机资产 ({servers.length})
          </button>

          {tabs.map((tab) => {
            const srv = servers.find((s) => s.id === tab.serverId);
            if (!srv) return null;
            const active = activeTabId === tab.tabId;
            return (
              <div
                key={tab.tabId}
                onClick={() => setActiveTabId(tab.tabId)}
                className={`group inline-flex items-center gap-2 rounded-t-lg border-x border-t px-3 py-2 text-xs cursor-pointer transition max-w-[200px] ${
                  active
                    ? "border-slate-700/80 bg-[var(--bg-app)] text-slate-100 font-medium"
                    : "border-transparent text-muted hover:bg-slate-800/40"
                }`}
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                <span className="truncate">{srv.name}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.tabId);
                  }}
                  className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-100 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        <button
          onClick={openAddModal}
          className="mb-1.5 inline-flex shrink-0 items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          新建主机连接
        </button>
      </div>

      {/* Tab 0: HexHub Host Assets Hub */}
      <div className={activeTabId === "assets" ? "flex-1 overflow-auto p-5 space-y-4" : "hidden"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight">远程连接工作台</h1>
            <p className="text-xs text-muted">
              支持多标签页并发 SSH 终端、SFTP 可视化文件互传与在线配置编辑、实时资源监控与跳板机
            </p>
          </div>
          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索主机名、IP、分组标签..."
              className="w-full rounded-lg border border-slate-700/80 bg-slate-900/60 py-1.5 pl-8 pr-3 text-xs outline-none focus:border-sky-500"
            />
          </div>
        </div>

        {allTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              onClick={() => setActiveTag("all")}
              className={`rounded-full px-3 py-1 cursor-pointer ${
                activeTag === "all"
                  ? "bg-sky-600 text-white"
                  : "border border-slate-700/80 text-muted hover:text-slate-100"
              }`}
            >
              全部主机 ({servers.length})
            </button>
            {allTags.map((tag) => (
              <button
                key={tag}
                onClick={() => setActiveTag(tag)}
                className={`rounded-full px-3 py-1 cursor-pointer ${
                  activeTag === tag
                    ? "bg-sky-600 text-white"
                    : "border border-slate-700/80 text-muted hover:text-slate-100"
                }`}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}

        {filteredServers.length === 0 ? (
          <div className="surface-card rounded-2xl border border-dashed py-16 text-center space-y-3">
            <ServerIcon className="mx-auto h-10 w-10 text-slate-600" />
            <div className="text-sm font-medium">暂无远程服务器连接</div>
            <div className="text-xs text-muted">
              添加 Linux 服务器后即可双击打开多标签 SSH 终端 + SFTP 文件管理器，也可供发布空间直接选用
            </div>
            <button
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              添加第一台主机
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredServers.map((srv) => {
              const isOpen = tabs.some((t) => t.serverId === srv.id);
              return (
                <div
                  key={srv.id}
                  onDoubleClick={() => openSession(srv)}
                  className="surface-card group flex flex-col justify-between rounded-xl border p-4 transition hover:border-sky-500/60 hover:shadow-lg"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
                          <TermIcon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-sm flex items-center gap-1.5">
                            {srv.name}
                            {isOpen && (
                              <span className="h-2 w-2 rounded-full bg-emerald-400" title="已打开会话" />
                            )}
                          </div>
                          <div className="truncate font-mono text-[11px] text-muted">
                            {srv.user}@{srv.host}:{srv.port}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          onClick={() => openEditModal(srv)}
                          title="编辑"
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteServer(srv)}
                          title="删除"
                          className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5 text-[10px]">
                      <span className="rounded bg-slate-800/80 px-2 py-0.5 text-slate-300">
                        {srv.auth_type === "key" ? "SSH 密钥" : "密码认证"}
                      </span>
                      {srv.jump_host_id && (
                        <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-indigo-300">
                          跳板机: {srv.jump_host_id}
                        </span>
                      )}
                      {(srv.tags || []).map((t) => (
                        <span key={t} className="rounded bg-sky-500/10 px-2 py-0.5 text-sky-300">
                          #{t}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="mt-4 flex items-center gap-2 border-t border-slate-800/70 pt-3">
                    <button
                      onClick={() => openSession(srv)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600/90 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                    >
                      <TermIcon className="h-3.5 w-3.5" />
                      {isOpen ? "切换到会话" : "SSH + SFTP 连接"}
                    </button>
                    <button
                      onClick={async () => {
                        try {
                          await openExternalTerminal({
                            host: srv.host,
                            port: srv.port,
                            user: srv.user,
                            key_path: srv.key_path,
                            terminal_pref: settings?.external_terminal,
                            custom_cmd: settings?.external_terminal_cmd,
                          });
                        } catch (e: any) {
                          onToast(e.message, "err");
                        }
                      }}
                      title="唤起外部终端"
                      className="rounded-lg border border-slate-700/80 p-1.5 text-muted hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Live Multi-Tab Host Sessions (kept mounted to preserve SSH PTY state) */}
      {tabs.map((tab) => {
        const srv = servers.find((s) => s.id === tab.serverId);
        if (!srv) return null;
        return (
          <HostSessionPane
            key={tab.tabId}
            server={srv}
            active={activeTabId === tab.tabId}
            settings={settings}
            onConfirm={onConfirm}
            onToast={onToast}
          />
        );
      })}

      {/* Add / Edit Server Modal */}
      {showModal && (
        <div
          onClick={() => setShowModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card max-h-[90vh] w-full max-w-xl overflow-auto rounded-xl border border-slate-700 p-5 shadow-2xl text-xs space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">
                {isEditMode ? "编辑远程主机" : "新建远程主机连接"}
              </h3>
              <button
                onClick={() => setShowModal(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-muted">主机名称 *</label>
                <input
                  value={editing.name || ""}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="例如：阿里云测试机"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">分组标签（逗号分隔）</label>
                <input
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder="测试, 阿里云, 网关"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">主机 IP / 域名 *</label>
                <input
                  value={editing.host || ""}
                  onChange={(e) => setEditing({ ...editing, host: e.target.value })}
                  placeholder="8.130.119.12"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none focus:border-sky-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-muted">端口</label>
                  <input
                    type="number"
                    value={editing.port || 22}
                    onChange={(e) => setEditing({ ...editing, port: Number(e.target.value) || 22 })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-muted">用户名</label>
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
                    <label className="mb-1 block text-muted">私钥文件路径</label>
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
                      私钥口令 / sudo 密码（AES-256-GCM 加密存储）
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
                  <label className="mb-1 block text-muted">SSH 登录密码（AES-256-GCM 本地加密）</label>
                  <input
                    type="password"
                    value={editing.password || ""}
                    onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                    placeholder={editing.has_password ? "已加密保存（留空不变）" : "输入 SSH 密码"}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 outline-none"
                  />
                </div>
              )}

              <div className="col-span-2">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!editing.use_sudo}
                    onChange={(e) => setEditing({ ...editing, use_sudo: e.target.checked })}
                    className="accent-sky-500"
                  />
                  非 root 登录时自动启用 sudo 提权
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setShowModal(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 hover:bg-slate-800 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleSaveServer}
                className="rounded-lg bg-sky-600 px-4 py-1.5 font-semibold text-white hover:bg-sky-500 cursor-pointer"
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
