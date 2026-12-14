import React, { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ExternalLink, RefreshCw, Terminal as TermIcon, X } from "lucide-react";
import { buildTerminalWsUrl, openExternalTerminal } from "../lib/api";
import type { AppSettings, Server } from "../lib/types";

interface Props {
  server: Server | null;
  settings: AppSettings | null;
  onClose: () => void;
  onToast?: (msg: string, type?: "ok" | "err") => void;
}

export const TerminalModal: React.FC<Props> = ({ server, settings, onClose, onToast }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"connecting" | "connected" | "closed">("connecting");
  const [reconnectSeq, setReconnectSeq] = useState(0);

  useEffect(() => {
    if (!server || !containerRef.current) return;
    setStatus("connecting");

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "JetBrains Mono, Menlo, Monaco, Consolas, monospace",
      theme: {
        background: "#080c14",
        foreground: "#e2e8f0",
        cursor: "#38bdf8",
        selectionBackground: "rgba(56, 189, 248, 0.3)",
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef.current);
    fitAddon.fit();
    term.writeln(`\x1b[36m[DeployDeck 应急终端] 正在连接 ${server.user}@${server.host}:${server.port} ...\x1b[0m`);

    const wsUrl = buildTerminalWsUrl(server.id, term.cols, term.rows);
    const ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      setStatus("connected");
      ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        term.write(ev.data);
      }
    };
    ws.onclose = () => {
      setStatus("closed");
      term.writeln("\r\n\x1b[33m[连接已断开]\x1b[0m");
    };
    ws.onerror = () => {
      setStatus("closed");
    };

    const dataDisp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    const onResize = () => {
      try {
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {}
    };
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      dataDisp.dispose();
      try {
        ws.close();
      } catch {}
      term.dispose();
    };
  }, [server, reconnectSeq]);

  if (!server) return null;

  const handleOpenExternal = async () => {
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
      onToast?.(e?.message || String(e), "err");
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-5 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-[#080c14] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
          <div className="flex items-center gap-2.5 text-sm">
            <TermIcon className="h-4 w-4 text-sky-400" />
            <span className="font-semibold text-slate-100">{server.name}</span>
            <span className="font-mono text-xs text-slate-400">
              {server.user}@{server.host}:{server.port}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                status === "connected"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : status === "connecting"
                  ? "bg-sky-500/20 text-sky-300"
                  : "bg-rose-500/20 text-rose-300"
              }`}
            >
              {status === "connected" ? "已连接" : status === "connecting" ? "连接中" : "已断开"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleOpenExternal}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              外部终端打开
            </button>
            <button
              onClick={() => setReconnectSeq((n) => n + 1)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重连
            </button>
            <button
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div ref={containerRef} className="flex-1 p-2" />
      </div>
    </div>
  );
};
