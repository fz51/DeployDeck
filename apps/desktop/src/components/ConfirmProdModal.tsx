import React, { useState } from "react";
import { AlertTriangle, ShieldAlert, X } from "lucide-react";

interface Props {
  open: boolean;
  envName: string;
  actionLabel: string;
  summary: string;
  onCancel: () => void;
  onConfirm: () => void;
}

/** 受保护环境（如生产环境）高危操作防误触确认弹窗 */
export const ConfirmProdModal: React.FC<Props> = ({
  open,
  envName,
  actionLabel,
  summary,
  onCancel,
  onConfirm,
}) => {
  const [typed, setTyped] = useState("");
  if (!open) return null;

  const matched = typed.trim() === envName.trim();

  return (
    <div
      onClick={() => {
        setTyped("");
        onCancel();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="surface-card w-full max-w-md rounded-xl border border-rose-500/40 p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-rose-300">受保护环境操作确认</h3>
              <p className="text-xs text-muted">目标环境「{envName}」已开启生产防误触保护</p>
            </div>
          </div>
          <button
            onClick={() => {
              setTyped("");
              onCancel();
            }}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
          <div>
            <div className="font-medium">即将执行：{actionLabel}</div>
            <div className="mt-1 opacity-90">{summary}</div>
          </div>
        </div>

        <div className="mt-4">
          <label className="block text-xs text-muted mb-1.5">
            请输入环境名称 <span className="font-mono font-semibold text-rose-300">{envName}</span> 以确认继续：
          </label>
          <input
            autoFocus
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={envName}
            className="w-full rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-2 text-sm outline-none focus:border-rose-500"
          />
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={() => {
              setTyped("");
              onCancel();
            }}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
          >
            取消
          </button>
          <button
            disabled={!matched}
            onClick={() => {
              setTyped("");
              onConfirm();
            }}
            className="rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            确认执行
          </button>
        </div>
      </div>
    </div>
  );
};
