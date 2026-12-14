import React, { useEffect } from "react";
import { AlertTriangle, HelpCircle, X } from "lucide-react";

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface Props {
  open: boolean;
  options: ConfirmDialogOptions | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 替代在 macOS Tauri WKWebView 中失效的浏览器原生 window.confirm() */
export const ConfirmDialog: React.FC<Props> = ({ open, options, onConfirm, onCancel }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        onConfirm();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onConfirm, onCancel]);

  if (!open || !options) return null;

  const isDanger = !!options.danger;

  return (
    <div
      onClick={onCancel}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="surface-card w-full max-w-md rounded-xl border border-slate-700/80 p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 rounded-lg p-2 ${
                isDanger ? "bg-rose-500/15 text-rose-400" : "bg-sky-500/15 text-sky-400"
              }`}
            >
              {isDanger ? (
                <AlertTriangle className="h-4 w-4" />
              ) : (
                <HelpCircle className="h-4 w-4" />
              )}
            </div>
            <div>
              <h3 className="text-sm font-semibold">{options.title}</h3>
              <p className="mt-1.5 text-xs leading-5 text-muted whitespace-pre-wrap">
                {options.message}
              </p>
            </div>
          </div>
          <button
            onClick={onCancel}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
          >
            {options.cancelLabel || "取消"}
          </button>
          <button
            onClick={onConfirm}
            className={`rounded-lg px-4 py-1.5 text-xs font-semibold text-white cursor-pointer ${
              isDanger ? "bg-rose-600 hover:bg-rose-500" : "bg-sky-600 hover:bg-sky-500"
            }`}
          >
            {options.confirmLabel || "确认"}
          </button>
        </div>
      </div>
    </div>
  );
};
