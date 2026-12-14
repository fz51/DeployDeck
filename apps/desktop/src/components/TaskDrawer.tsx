import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Loader2,
  Minimize2,
  Search,
  Settings,
  Square,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { api, copyToClipboard, subscribeTaskStream } from "../lib/api";
import type { TaskSummary } from "../lib/types";

interface Props {
  taskId: string | null;
  onClose: () => void;
  onTaskFinished?: (task: TaskSummary) => void;
  onOpenToolchainCheck?: () => void;
}

export const TaskDrawer: React.FC<Props> = ({
  taskId,
  onClose,
  onTaskFinished,
  onOpenToolchainCheck,
}) => {
  const [task, setTask] = useState<TaskSummary | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!taskId) return;
    setLogs([]);
    setTask(null);

    const unsubscribe = subscribeTaskStream(taskId, {
      onProgress: (t) => setTask(t),
      onLog: (line) => setLogs((prev) => [...prev.slice(-4000), line]),
      onDone: (payload) => {
        setTask(payload.task);
        onTaskFinished?.(payload.task);
      },
      onError: () => {
        api
          .getTask(taskId)
          .then((snap) => {
            setTask(snap.task);
            setLogs(snap.logs);
          })
          .catch(() => {});
      },
    });
    return () => unsubscribe();
  }, [taskId]);

  useEffect(() => {
    if (!taskId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [taskId, onClose]);

  useEffect(() => {
    if (autoScroll) {
      logEndRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [logs, autoScroll]);

  if (!taskId) return null;

  const filteredLogs = filter.trim()
    ? logs.filter((l) => l.toLowerCase().includes(filter.trim().toLowerCase()))
    : logs;

  const hasCmdNotFound =
    task?.status === "failed" &&
    (logs.some((l) => l.includes("command not found") || l.includes("not recognized")) ||
      (task.error || "").includes("command not found"));

  const handleCancel = async () => {
    if (!task || task.status !== "running") return;
    try {
      await api.cancelTask(task.id);
    } catch {}
  };

  const handleCopy = async () => {
    const ok = await copyToClipboard(logs.join("\n"));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const colorizeLine = (line: string) => {
    if (line.includes("[ERROR]") || line.includes("错误") || line.includes("失败")) {
      return "text-rose-400";
    }
    if (line.includes("[WARN]") || line.includes("警告") || line.includes("提示")) {
      return "text-amber-300";
    }
    if (line.startsWith("===") || line.startsWith(">>>") || line.startsWith("---")) {
      return "text-sky-300 font-semibold";
    }
    if (line.includes("[SFTP]") || line.includes("打包完成") || line.includes("就绪")) {
      return "text-emerald-300";
    }
    return "text-slate-300";
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-black/35 backdrop-blur-[1px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="surface-panel flex h-full w-full max-w-2xl flex-col border-l shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            {task?.status === "running" && (
              <Loader2 className="h-5 w-5 shrink-0 animate-spin text-sky-400" />
            )}
            {task?.status === "success" && (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
            )}
            {(task?.status === "failed" || task?.status === "cancelled") && (
              <XCircle className="h-5 w-5 shrink-0 text-rose-400" />
            )}
            {!task && <Terminal className="h-5 w-5 shrink-0 text-slate-400" />}
            <div className="min-w-0">
              <div className="truncate font-semibold text-sm">
                {task?.title || `任务 ${taskId}`}
              </div>
              <div className="text-xs text-muted truncate">
                {task?.stage || "连接实时日志流..."} · {logs.length} 行日志 · 点击空白处或按 ESC 收起
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {task?.status === "running" && (
              <button
                onClick={handleCancel}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/25 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5" />
                中止
              </button>
            )}
            <button
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700/70 px-2.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" />
              {copied ? "已复制" : "复制"}
            </button>
            <button
              onClick={onClose}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700 cursor-pointer"
            >
              {task?.status === "running" ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  后台运行
                </>
              ) : (
                <>
                  <X className="h-3.5 w-3.5" />
                  关闭
                </>
              )}
            </button>
          </div>
        </div>

        {/* Progress Bar */}
        {task && (
          <div className="border-b border-slate-800/70 px-5 py-2.5">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="text-muted">
                进度 {task.completed}/{task.total}
                {task.current_service ? ` · 当前: ${task.current_service}` : ""}
              </span>
              <span className="font-mono font-semibold text-sky-400">{task.percent}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full transition-all duration-300 ${
                  task.status === "failed"
                    ? "bg-rose-500"
                    : task.status === "success"
                    ? "bg-emerald-500"
                    : "bg-sky-500"
                }`}
                style={{ width: `${Math.max(4, task.percent)}%` }}
              />
            </div>
            {task.error && (
              <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 space-y-1.5">
                <div>{task.error}</div>
                {hasCmdNotFound && onOpenToolchainCheck && (
                  <div className="flex items-center justify-between gap-2 border-t border-rose-500/20 pt-1.5 text-[11px] text-amber-200">
                    <span>检测到本机构建命令缺失（如 pnpm / mvn / node），可前往自检本机 PATH：</span>
                    <button
                      onClick={() => {
                        onClose();
                        onOpenToolchainCheck();
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-amber-200 hover:bg-amber-500/30 cursor-pointer"
                    >
                      <Settings className="h-3 w-3" />
                      检查本机工具链
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Filter Bar */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-800/70 px-5 py-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="过滤日志关键字（如 ERROR / port / pkctl）..."
              className="w-full rounded-md border border-slate-700/70 bg-slate-900/70 py-1 pl-8 pr-3 text-xs outline-none focus:border-sky-500"
            />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="accent-sky-500"
            />
            自动滚动到底部
          </label>
        </div>

        {/* Log Stream */}
        <div className="flex-1 overflow-auto bg-[#070b12] p-4 font-mono text-[12px] leading-5">
          {filteredLogs.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              {logs.length === 0 ? "等待任务输出..." : "没有匹配的日志行"}
            </div>
          ) : (
            filteredLogs.map((line, idx) => (
              <div key={idx} className={`whitespace-pre-wrap break-all ${colorizeLine(line)}`}>
                <span className="mr-3 inline-block w-9 select-none text-right text-slate-600">
                  {idx + 1}
                </span>
                {line}
              </div>
            ))
          )}
          <div ref={logEndRef} />
        </div>
      </div>
    </div>
  );
};
