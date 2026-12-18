import React, { useEffect, useImperativeHandle, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { buildTerminalWsUrl, copyToClipboard } from "../../lib/api";
import type { Server } from "../../lib/types";
import { getTerminalThemeById } from "./terminalThemes";

export type TerminalConnStatus = "connecting" | "connected" | "closed";

export interface TerminalPaneHandle {
  sendInput: (data: string) => boolean;
  clear: () => void;
  focus: () => void;
  fit: () => void;
}

interface Props {
  server: Server;
  visible: boolean;
  reconnectSeq: number;
  themeId: string;
  fontSize: number;
  broadcastHighlighted?: boolean;
  onStatusChange?: (status: TerminalConnStatus) => void;
  /** Invoked whenever the user types or pastes directly into this terminal; return true if broadcast handled delivery */
  onUserInput?: (data: string) => boolean;
  onToast?: (msg: string, type?: "ok" | "err") => void;
}

export const TerminalPane = React.forwardRef<TerminalPaneHandle, Props>(
  (
    {
      server,
      visible,
      reconnectSeq,
      themeId,
      fontSize,
      broadcastHighlighted,
      onStatusChange,
      onUserInput,
      onToast,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const termRef = useRef<XTerm | null>(null);
    const fitRef = useRef<FitAddon | null>(null);
    const wsRef = useRef<WebSocket | null>(null);
    const disposedRef = useRef<boolean>(false);
    const [everVisible, setEverVisible] = React.useState<boolean>(visible);

    useEffect(() => {
      if (visible && !everVisible) {
        setEverVisible(true);
      }
    }, [visible, everVisible]);

    // Keep latest callbacks/settings in refs so WebSocket never reconnects on theme/broadcast changes
    const onUserInputRef = useRef(onUserInput);
    const onStatusChangeRef = useRef(onStatusChange);
    const onToastRef = useRef(onToast);
    const themeIdRef = useRef(themeId);
    const fontSizeRef = useRef(fontSize);

    onUserInputRef.current = onUserInput;
    onStatusChangeRef.current = onStatusChange;
    onToastRef.current = onToast;
    themeIdRef.current = themeId;
    fontSizeRef.current = fontSize;

    const sendRaw = (data: string): boolean => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return false;
      }
      ws.send(JSON.stringify({ type: "input", data }));
      return true;
    };

    const doFit = () => {
      const el = containerRef.current;
      const term = termRef.current;
      const fitAddon = fitRef.current;
      if (disposedRef.current || !el || !term || !fitAddon) return;
      if (el.clientWidth < 10 || el.clientHeight < 10) return;
      try {
        fitAddon.fit();
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {
        // ignore layout fit during hidden/transitioning state
      }
    };

    useImperativeHandle(ref, () => ({
      sendInput: (data: string) => sendRaw(data),
      clear: () => {
        if (!disposedRef.current) termRef.current?.clear();
      },
      focus: () => {
        if (!disposedRef.current) termRef.current?.focus();
      },
      fit: () => {
        doFit();
      },
    }));

    // Create xterm instance + WebSocket PTY once container has been visible.
    // Deferred via cancellable rAF so React StrictMode's immediate phantom unmount
    // cancels before term.open()/WebSocket run (avoiding xterm 5.5 Viewport syncScrollArea race & duplicate WS).
    useEffect(() => {
      if (!everVisible) return;
      const el = containerRef.current;
      if (!el) return;

      let disposed = false;
      let rafId = 0;
      let term: XTerm | null = null;
      let ws: WebSocket | null = null;
      let ro: ResizeObserver | null = null;
      let dataDisp: { dispose: () => void } | null = null;

      disposedRef.current = false;
      onStatusChangeRef.current?.("connecting");

      const initRaf = requestAnimationFrame(() => {
        if (disposed) return;

        const preset = getTerminalThemeById(themeIdRef.current);
        const createdTerm = new XTerm({
          cursorBlink: true,
          cursorStyle: "bar",
          fontSize: fontSizeRef.current,
          lineHeight: 1.28,
          letterSpacing: 0,
          scrollback: 5000,
          fontFamily:
            '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, "PingFang SC", monospace',
          theme: preset.theme,
        });

        const fitAddon = new FitAddon();
        createdTerm.loadAddon(fitAddon);
        createdTerm.open(el);
        if (el.clientWidth >= 10 && el.clientHeight >= 10) {
          try {
            fitAddon.fit();
          } catch {
            // ignore
          }
        }

        createdTerm.writeln(
          `\x1b[38;2;79;110;247m[DeployDeck SSH]\x1b[0m 正在连接 \x1b[1m${server.user}@${server.host}:${server.port}\x1b[0m ...`
        );

        // Copy / paste keyboard shortcuts
        createdTerm.attachCustomKeyEventHandler((ev) => {
          if (ev.type !== "keydown") return true;
          const isMeta = ev.metaKey || ev.ctrlKey;
          // Cmd+C / Ctrl+Shift+C when selection exists -> copy
          if (
            ((ev.metaKey && ev.key.toLowerCase() === "c") ||
              (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "c")) &&
            createdTerm.hasSelection()
          ) {
            const sel = createdTerm.getSelection();
            if (sel) {
              void copyToClipboard(sel);
              createdTerm.clearSelection();
            }
            return false;
          }
          // Cmd+K / Ctrl+Shift+L -> clear screen
          if (isMeta && ev.shiftKey && ev.key.toLowerCase() === "k") {
            createdTerm.clear();
            return false;
          }
          return true;
        });

        const wsUrl = buildTerminalWsUrl(
          server.id,
          createdTerm.cols || 100,
          createdTerm.rows || 30
        );
        const createdWs = new WebSocket(wsUrl);

        term = createdTerm;
        ws = createdWs;
        wsRef.current = createdWs;
        fitRef.current = fitAddon;
        termRef.current = createdTerm;

        createdWs.onopen = () => {
          if (disposed) return;
          onStatusChangeRef.current?.("connected");
          if (el.clientWidth >= 10 && el.clientHeight >= 10) {
            try {
              fitAddon.fit();
              createdWs.send(
                JSON.stringify({ type: "resize", cols: createdTerm.cols, rows: createdTerm.rows })
              );
            } catch {
              // ignore
            }
          }
        };

        createdWs.onmessage = (ev) => {
          if (disposed) return;
          if (typeof ev.data === "string") {
            createdTerm.write(ev.data);
          }
        };

        createdWs.onclose = () => {
          if (disposed) return;
          onStatusChangeRef.current?.("closed");
          createdTerm.writeln("\r\n\x1b[33m[会话已断开，点击工具栏「重连」恢复 SSH PTY]\x1b[0m");
        };

        createdWs.onerror = () => {
          if (disposed) return;
          onStatusChangeRef.current?.("closed");
        };

        dataDisp = createdTerm.onData((data) => {
          if (disposed) return;
          if (onUserInputRef.current) {
            const handledByBroadcast = onUserInputRef.current(data);
            if (handledByBroadcast) return;
          }
          if (createdWs.readyState === WebSocket.OPEN) {
            createdWs.send(JSON.stringify({ type: "input", data }));
          }
        });

        ro = new ResizeObserver(() => {
          if (disposed || !el || el.clientWidth < 10 || el.clientHeight < 10) return;
          if (rafId) cancelAnimationFrame(rafId);
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            if (disposed || !el || el.clientWidth < 10 || el.clientHeight < 10) return;
            try {
              fitAddon.fit();
              if (
                createdWs.readyState === WebSocket.OPEN &&
                createdTerm.cols > 0 &&
                createdTerm.rows > 0
              ) {
                createdWs.send(
                  JSON.stringify({ type: "resize", cols: createdTerm.cols, rows: createdTerm.rows })
                );
              }
            } catch {
              // ignore
            }
          });
        });
        ro.observe(el);
      });

      return () => {
        disposed = true;
        disposedRef.current = true;
        cancelAnimationFrame(initRaf);
        if (rafId) cancelAnimationFrame(rafId);
        ro?.disconnect();
        dataDisp?.dispose();
        try {
          ws?.close();
        } catch {
          // ignore
        }
        term?.dispose();
        wsRef.current = null;
        fitRef.current = null;
        termRef.current = null;
      };
    }, [server.id, reconnectSeq, everVisible]);

    // Live theme & font-size update without dropping WebSocket (deferred while hidden to prevent xterm Viewport 0x0 crash)
    useEffect(() => {
      const term = termRef.current;
      const el = containerRef.current;
      if (disposedRef.current || !visible || !term || !el) return;
      if (el.clientWidth < 10 || el.clientHeight < 10) return;
      const preset = getTerminalThemeById(themeId);
      try {
        term.options.theme = preset.theme;
        term.options.fontSize = fontSize;
      } catch {
        // ignore if renderer not ready
      }
      const raf = requestAnimationFrame(() => {
        doFit();
      });
      return () => cancelAnimationFrame(raf);
    }, [themeId, fontSize, visible]);

    // Re-fit when visibility changes
    useEffect(() => {
      if (!visible) return;
      const timer = setTimeout(() => {
        doFit();
      }, 60);
      return () => clearTimeout(timer);
    }, [visible]);

    const preset = getTerminalThemeById(themeId);

    const handleContextMenu = async (e: React.MouseEvent) => {
      e.preventDefault();
      const term = termRef.current;
      if (!term) return;
      if (term.hasSelection()) {
        const text = term.getSelection();
        if (text) {
          await copyToClipboard(text);
          term.clearSelection();
          onToastRef.current?.("已复制选中内容");
        }
        return;
      }
      // Paste from clipboard on right-click when nothing selected
      try {
        if (navigator.clipboard?.readText) {
          const clip = await navigator.clipboard.readText();
          if (clip) {
            if (onUserInputRef.current && onUserInputRef.current(clip)) {
              return;
            }
            sendRaw(clip);
          }
        }
      } catch {
        // clipboard read permission not granted
      }
    };

    return (
      <div
        onContextMenu={handleContextMenu}
        style={{ backgroundColor: preset.swatchBg }}
        className={`relative flex-1 min-h-0 min-w-0 overflow-hidden transition-shadow ${
          broadcastHighlighted ? "ring-1 ring-inset ring-[var(--status-warn)]" : ""
        }`}
      >
        <div ref={containerRef} className="h-full w-full px-2.5 py-2" />
      </div>
    );
  }
);

TerminalPane.displayName = "TerminalPane";
