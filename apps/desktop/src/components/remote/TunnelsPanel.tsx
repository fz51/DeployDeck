import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  Copy,
  Loader2,
  Network,
  Play,
  RefreshCw,
  Square,
  X,
} from "lucide-react";
import { api, copyToClipboard } from "../../lib/api";
import type { Server, TunnelInfo } from "../../lib/types";

interface Props {
  server: Server;
  allServers: Server[];
  width?: number;
  onClose: () => void;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

const TUNNEL_PRESETS = [
  { label: "MySQL", remotePort: 3306, localPort: 13306 },
  { label: "Redis", remotePort: 6379, localPort: 16379 },
  { label: "PG", remotePort: 5432, localPort: 15432 },
  { label: "HTTP", remotePort: 8080, localPort: 18080 },
];

export const TunnelsPanel: React.FC<Props> = ({
  server,
  allServers,
  width = 300,
  onClose,
  onToast,
}) => {
  const [tunnels, setTunnels] = useState<TunnelInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [showAllServers, setShowAllServers] = useState(false);

  // Create form
  const [name, setName] = useState("");
  const [localHost, setLocalHost] = useState("127.0.0.1");
  const [localPort, setLocalPort] = useState("13306");
  const [remoteHost, setRemoteHost] = useState("127.0.0.1");
  const [remotePort, setRemotePort] = useState("3306");
  const [starting, setStarting] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const loadTunnels = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listTunnels(showAllServers ? undefined : server.id);
      setTunnels(res.tunnels || []);
    } catch {
      // silent during polling
    } finally {
      setLoading(false);
    }
  }, [server.id, showAllServers]);

  useEffect(() => {
    void loadTunnels();
    const timer = setInterval(() => {
      void loadTunnels();
    }, 5000);
    return () => clearInterval(timer);
  }, [loadTunnels]);

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    const lp = Number(localPort);
    const rp = Number(remotePort);
    if (!Number.isFinite(lp) || lp < 0 || lp > 65535) {
      onToast("本地端口需在 0–65535（0 表示自动分配）", "err");
      return;
    }
    if (!Number.isFinite(rp) || rp <= 0 || rp > 65535) {
      onToast("远端端口需在 1–65535", "err");
      return;
    }
    setStarting(true);
    try {
      const res = await api.startTunnel({
        server_id: server.id,
        name: name.trim() || `${remoteHost}:${rp}`,
        local_host: localHost.trim() || "127.0.0.1",
        local_port: lp,
        remote_host: remoteHost.trim() || "127.0.0.1",
        remote_port: rp,
      });
      onToast(
        `端口转发已启动：${res.tunnel.local_host}:${res.tunnel.local_port} → ${res.tunnel.remote_host}:${res.tunnel.remote_port}`
      );
      setName("");
      await loadTunnels();
    } catch (err: any) {
      onToast(`启动隧道失败: ${err.message}`, "err");
    } finally {
      setStarting(false);
    }
  };

  const handleStop = async (tunnel: TunnelInfo) => {
    setStoppingId(tunnel.id);
    try {
      await api.stopTunnel(tunnel.id);
      onToast(`已停止转发：${tunnel.local_host}:${tunnel.local_port}`);
      await loadTunnels();
    } catch (err: any) {
      onToast(`停止失败: ${err.message}`, "err");
    } finally {
      setStoppingId(null);
    }
  };

  const serverNameMap = new Map(allServers.map((s) => [s.id, s.name]));

  return (
    <aside
      data-testid="right-utility-drawer"
      style={{ width }}
      className="surface-panel flex shrink-0 flex-col min-h-0"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-subtle px-3 py-2">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-primary">
          <Network className="h-3.5 w-3.5 text-accent" />
          <span>SSH 隧道转发</span>
          <span className="hex-badge px-1.5 py-0 font-mono text-[10px]">{tunnels.length}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void loadTunnels()}
            title="刷新隧道状态"
            className="hex-btn-icon p-1"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin text-accent" : ""}`} />
          </button>
          <button type="button" onClick={onClose} className="hex-btn-icon p-1">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Create Local Forward Form */}
      <form
        onSubmit={handleStart}
        className="border-b border-subtle bg-[var(--bg-elevated)] p-2.5 space-y-2 text-[11px]"
      >
        <div className="flex items-center justify-between">
          <span className="font-semibold text-primary">新建本地端口转发 (-L)</span>
          <div className="flex items-center gap-1">
            {TUNNEL_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setName(p.label);
                  setLocalPort(String(p.localPort));
                  setRemotePort(String(p.remotePort));
                }}
                className="rounded bg-[var(--bg-card)] border border-subtle px-1.5 py-0.5 text-[9.5px] text-secondary hover:border-[var(--accent-border)] hover:text-accent cursor-pointer"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="备注名称（如 生产 MySQL）"
          className="hex-input !h-7 w-full !py-1 text-[11px]"
        />

        <div className="grid grid-cols-12 gap-1.5 items-end">
          <div className="col-span-7">
            <label className="mb-0.5 block text-[10px] text-muted">本地监听地址</label>
            <input
              value={localHost}
              onChange={(e) => setLocalHost(e.target.value)}
              className="hex-input !h-7 w-full !py-1 font-mono text-[11px]"
            />
          </div>
          <div className="col-span-5">
            <label className="mb-0.5 block text-[10px] text-muted">本地端口 (0=自动)</label>
            <input
              type="number"
              value={localPort}
              onChange={(e) => setLocalPort(e.target.value)}
              className="hex-input !h-7 w-full !py-1 font-mono text-[11px]"
            />
          </div>
        </div>

        <div className="grid grid-cols-12 gap-1.5 items-end">
          <div className="col-span-7">
            <label className="mb-0.5 block text-[10px] text-muted">远端目标主机</label>
            <input
              value={remoteHost}
              onChange={(e) => setRemoteHost(e.target.value)}
              className="hex-input !h-7 w-full !py-1 font-mono text-[11px]"
            />
          </div>
          <div className="col-span-5">
            <label className="mb-0.5 block text-[10px] text-muted">远端端口</label>
            <input
              type="number"
              value={remotePort}
              onChange={(e) => setRemotePort(e.target.value)}
              className="hex-input !h-7 w-full !py-1 font-mono text-[11px]"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={starting}
          className="hex-btn-primary w-full py-1.5 text-[11px]"
        >
          {starting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3 w-3" />
          )}
          启动转发隧道
        </button>
      </form>

      {/* Scope Toggle */}
      <div className="flex items-center justify-between border-b border-subtle px-2.5 py-1.5 text-[10.5px]">
        <span className="text-muted">活跃隧道</span>
        <div className="inline-flex rounded-md border border-subtle bg-[var(--bg-elevated)] p-0.5">
          <button
            type="button"
            onClick={() => setShowAllServers(false)}
            className={`rounded px-2 py-0.5 cursor-pointer ${
              !showAllServers ? "bg-[var(--bg-card)] text-primary font-medium" : "text-muted"
            }`}
          >
            当前主机
          </button>
          <button
            type="button"
            onClick={() => setShowAllServers(true)}
            className={`rounded px-2 py-0.5 cursor-pointer ${
              showAllServers ? "bg-[var(--bg-card)] text-primary font-medium" : "text-muted"
            }`}
          >
            全部
          </button>
        </div>
      </div>

      {/* Active Tunnels List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {tunnels.length === 0 ? (
          <div className="py-10 text-center space-y-1 text-[11.5px] text-muted">
            <div>暂无运行中的 SSH 端口转发</div>
            <div className="text-[10.5px] opacity-75">
              可将远端数据库/内网服务安全映射到 127.0.0.1
            </div>
          </div>
        ) : (
          tunnels.map((t) => {
            const localAddr = `${t.local_host}:${t.local_port}`;
            const isOk = t.status === "running";
            return (
              <div
                key={t.id}
                className="surface-card rounded-lg border border-subtle p-2.5 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          isOk ? "bg-[var(--status-ok)]" : "bg-[var(--status-err)]"
                        }`}
                      />
                      <span className="truncate text-[12px] font-semibold text-primary">
                        {t.name || localAddr}
                      </span>
                    </div>
                    {showAllServers && (
                      <div className="mt-0.5 text-[10px] text-muted">
                        主机：{serverNameMap.get(t.server_id) || t.server_id}
                      </div>
                    )}
                  </div>
                  <span className={isOk ? "hex-badge-ok" : "hex-badge-err"}>
                    {isOk ? `${t.active_conns} 连接` : "异常"}
                  </span>
                </div>

                <div className="surface-code flex items-center justify-between gap-1 rounded border border-subtle px-2 py-1 font-mono text-[10.5px]">
                  <span className="truncate text-accent">{localAddr}</span>
                  <ArrowRight className="h-3 w-3 shrink-0 text-muted" />
                  <span className="truncate text-secondary">
                    {t.remote_host}:{t.remote_port}
                  </span>
                </div>

                {t.error && (
                  <div className="text-[10.5px] text-[var(--status-err-text)] break-all">
                    {t.error}
                  </div>
                )}

                <div className="flex items-center justify-between gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      await copyToClipboard(localAddr);
                      onToast(`已复制本地地址：${localAddr}`);
                    }}
                    className="hex-btn-ghost flex-1 py-1 text-[10.5px]"
                  >
                    <Copy className="h-3 w-3" />
                    复制 {localAddr}
                  </button>
                  <button
                    type="button"
                    disabled={stoppingId === t.id}
                    onClick={() => void handleStop(t)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--status-err-border)] bg-[var(--status-err-soft)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--status-err-text)] hover:brightness-110 cursor-pointer"
                  >
                    {stoppingId === t.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Square className="h-2.5 w-2.5 fill-current" />
                    )}
                    停止
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
