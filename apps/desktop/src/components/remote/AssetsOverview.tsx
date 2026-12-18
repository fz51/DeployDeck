import React, { useMemo, useState } from "react";
import {
  Clock,
  Edit3,
  ExternalLink,
  Folder,
  FolderOpen,
  Plus,
  Search,
  Server as ServerIcon,
  Star,
  Terminal as TermIcon,
  Trash2,
} from "lucide-react";
import { openExternalTerminal } from "../../lib/api";
import type { AppSettings, Server } from "../../lib/types";
import type { OpenSessionMode } from "./SessionTreeSidebar";

interface Props {
  servers: Server[];
  settings: AppSettings | null;
  recentServerIds: string[];
  openCountByServerId: Record<string, number>;
  onOpenSession: (server: Server, mode?: OpenSessionMode, forceNewTab?: boolean) => void;
  onAddServer: (defaultGroup?: string) => void;
  onEditServer: (server: Server) => void;
  onToggleFavorite: (server: Server) => void;
  onDeleteServer: (server: Server) => void;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

export const AssetsOverview: React.FC<Props> = ({
  servers,
  settings,
  recentServerIds,
  openCountByServerId,
  onOpenSession,
  onAddServer,
  onEditServer,
  onToggleFavorite,
  onDeleteServer,
  onToast,
}) => {
  const [search, setSearch] = useState("");
  const [activeGroup, setActiveGroup] = useState<string>("all");
  const [activeTag, setActiveTag] = useState<string>("all");

  const groups = useMemo(() => {
    const counts = new Map<string, number>();
    servers.forEach((s) => {
      const g = s.group?.trim() || "未分组";
      counts.set(g, (counts.get(g) || 0) + 1);
    });
    return Array.from(counts.entries()).sort(([a], [b]) => {
      if (a === "未分组") return 1;
      if (b === "未分组") return -1;
      return a.localeCompare(b, "zh-CN");
    });
  }, [servers]);

  const favCount = useMemo(() => servers.filter((s) => Boolean(s.favorite)).length, [servers]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    servers.forEach((s) => (s.tags || []).forEach((t) => set.add(t)));
    return Array.from(set).sort();
  }, [servers]);

  const recentServers = useMemo(() => {
    const byId = new Map(servers.map((s) => [s.id, s]));
    return recentServerIds
      .map((id) => byId.get(id))
      .filter((s): s is Server => Boolean(s))
      .slice(0, 6);
  }, [servers, recentServerIds]);

  const filteredServers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return servers.filter((s) => {
      if (activeGroup === "__fav__" && !s.favorite) return false;
      if (activeGroup !== "all" && activeGroup !== "__fav__") {
        const g = s.group?.trim() || "未分组";
        if (g !== activeGroup) return false;
      }
      if (activeTag !== "all" && !(s.tags || []).includes(activeTag)) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.host.toLowerCase().includes(q) ||
        s.user.toLowerCase().includes(q) ||
        (s.group || "").toLowerCase().includes(q) ||
        (s.notes || "").toLowerCase().includes(q) ||
        (s.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [servers, search, activeGroup, activeTag]);

  const handleLaunchExternal = async (srv: Server) => {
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
  };

  return (
    <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[15px] font-semibold tracking-tight text-primary">资产总览</h1>
          <p className="text-[11.5px] text-muted">
            多标签并发 SSH 终端、双栏 SFTP 与跨主机传输、命令广播与端口隧道工作台
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-60">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索主机名、IP、分组、备注..."
              className="hex-input w-full pl-8 pr-3 py-1.5"
            />
          </div>
          <button
            type="button"
            onClick={() =>
              onAddServer(
                activeGroup !== "all" && activeGroup !== "__fav__" && activeGroup !== "未分组"
                  ? activeGroup
                  : undefined
              )
            }
            className="hex-btn-primary"
          >
            <Plus className="h-3.5 w-3.5" />
            新建主机
          </button>
        </div>
      </div>

      {/* Recent Connections Strip */}
      {recentServers.length > 0 && (
        <div className="surface-panel rounded-lg border border-subtle px-3 py-2">
          <div className="flex items-center gap-2 overflow-x-auto">
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted">
              <Clock className="h-3 w-3" />
              最近连接
            </span>
            <span className="h-3.5 w-px bg-[var(--border-subtle)] shrink-0" />
            {recentServers.map((srv) => {
              const isOpen = (openCountByServerId[srv.id] || 0) > 0;
              return (
                <button
                  key={srv.id}
                  type="button"
                  onClick={() => onOpenSession(srv, "split", false)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-subtle bg-[var(--bg-card)] px-2.5 py-1 text-[11px] text-primary transition hover:border-[var(--accent-border)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: srv.color || "#4f6ef7" }}
                  />
                  <span className="font-medium">{srv.name}</span>
                  <span className="font-mono text-[10px] text-muted">{srv.host}</span>
                  {isOpen && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Group Filter Tabs + Tag Pills */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveGroup("all")}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition cursor-pointer ${
              activeGroup === "all"
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-accent"
                : "border-subtle bg-[var(--bg-panel)] text-secondary hover:bg-[var(--bg-hover)] hover:text-primary"
            }`}
          >
            全部主机
            <span className="font-mono text-[10px] opacity-80">{servers.length}</span>
          </button>

          {favCount > 0 && (
            <button
              type="button"
              onClick={() => setActiveGroup("__fav__")}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition cursor-pointer ${
                activeGroup === "__fav__"
                  ? "border-[var(--status-warn-border)] bg-[var(--status-warn-soft)] text-[var(--status-warn-text)]"
                  : "border-subtle bg-[var(--bg-panel)] text-secondary hover:bg-[var(--bg-hover)] hover:text-primary"
              }`}
            >
              <Star className="h-3 w-3 text-[var(--status-warn)] fill-current" />
              收藏夹
              <span className="font-mono text-[10px] opacity-80">{favCount}</span>
            </button>
          )}

          {groups.map(([grp, count]) => (
            <button
              key={grp}
              type="button"
              onClick={() => setActiveGroup(grp)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition cursor-pointer ${
                activeGroup === grp
                  ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-accent"
                  : "border-subtle bg-[var(--bg-panel)] text-secondary hover:bg-[var(--bg-hover)] hover:text-primary"
              }`}
            >
              <Folder className="h-3 w-3 text-[var(--status-warn)]" />
              {grp}
              <span className="font-mono text-[10px] opacity-80">{count}</span>
            </button>
          ))}
        </div>

        {allTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setActiveTag((cur) => (cur === tag ? "all" : tag))}
                className={`rounded-md border px-2 py-0.5 text-[10.5px] transition cursor-pointer ${
                  activeTag === tag
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-accent"
                    : "border-subtle text-muted hover:text-primary"
                }`}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Host Cards Grid */}
      {filteredServers.length === 0 ? (
        <div className="surface-card rounded-xl border border-dashed border-strong py-14 text-center space-y-2.5">
          <ServerIcon className="mx-auto h-9 w-9 text-muted opacity-40" />
          <div className="text-[13px] font-medium text-primary">
            {servers.length === 0 ? "暂无远程主机连接" : "没有匹配当前筛选条件的主机"}
          </div>
          <div className="text-[11.5px] text-muted">
            添加 Linux 服务器后即可双击开启 SSH 终端 + SFTP 文件浏览，也可供发布空间直接选用
          </div>
          {servers.length === 0 && (
            <button type="button" onClick={() => onAddServer()} className="hex-btn-primary mt-1">
              <Plus className="h-3.5 w-3.5" />
              添加第一台主机
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredServers.map((srv) => {
            const openCount = openCountByServerId[srv.id] || 0;
            const color = srv.color?.trim() || "#4f6ef7";
            return (
              <div
                key={srv.id}
                onDoubleClick={() => onOpenSession(srv, "split", false)}
                className="surface-card group relative flex flex-col justify-between overflow-hidden rounded-lg border p-3.5 transition hover:border-[var(--accent-border)]"
              >
                {/* Top Color Accent Strip */}
                <span
                  className="absolute left-0 top-0 bottom-0 w-[3px]"
                  style={{ backgroundColor: color }}
                />

                <div className="pl-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
                        style={{
                          backgroundColor: `${color}1f`,
                          color,
                        }}
                      >
                        <TermIcon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] font-semibold text-primary">
                            {srv.name}
                          </span>
                          {openCount > 0 && (
                            <span
                              title={`已有 ${openCount} 个活跃会话`}
                              className="hex-badge-ok shrink-0 whitespace-nowrap px-1.5 py-0 text-[9.5px]"
                            >
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-ok)]" />
                              {openCount > 1 ? `×${openCount}` : "在线"}
                            </span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[11px] text-muted">
                          {srv.user}@{srv.host}:{srv.port}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(srv)}
                        title={srv.favorite ? "取消收藏" : "加入收藏夹"}
                        className={`hex-btn-icon p-1 ${
                          srv.favorite ? "text-[var(--status-warn)]" : ""
                        }`}
                      >
                        <Star className={`h-3.5 w-3.5 ${srv.favorite ? "fill-current" : ""}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onEditServer(srv)}
                        title="编辑主机"
                        className="hex-btn-icon p-1"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteServer(srv)}
                        title="删除主机"
                        className="hex-btn-icon p-1 hover:!text-[var(--status-err-text)] hover:!bg-[var(--status-err-soft)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Metadata Badges */}
                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {srv.group?.trim() && (
                      <span className="hex-badge">
                        <Folder className="h-2.5 w-2.5 text-[var(--status-warn)]" />
                        {srv.group.trim()}
                      </span>
                    )}
                    <span className="hex-badge">
                      {srv.auth_type === "key" ? "SSH 密钥" : "密码"}
                    </span>
                    {srv.jump_host_id && (
                      <span className="hex-badge-info">跳板机</span>
                    )}
                    {(srv.tags || []).map((t) => (
                      <span key={t} className="hex-badge-accent">
                        #{t}
                      </span>
                    ))}
                  </div>

                  {srv.notes?.trim() && (
                    <p className="mt-2 line-clamp-2 text-[11px] text-muted">{srv.notes}</p>
                  )}
                </div>

                {/* Action Bar */}
                <div className="mt-3 flex items-center gap-1.5 border-t border-subtle pl-1 pt-2.5">
                  <button
                    type="button"
                    onClick={() => onOpenSession(srv, "split", false)}
                    className="hex-btn-primary flex-1 py-1 text-[11.5px]"
                  >
                    <TermIcon className="h-3.5 w-3.5" />
                    {openCount > 0 ? "切换会话" : "连接终端"}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenSession(srv, "dual-sftp", false)}
                    title="打开本地↔远端双栏 SFTP"
                    className="hex-btn-ghost px-2 py-1 text-[11px]"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                    SFTP
                  </button>
                  <button
                    type="button"
                    onClick={() => handleLaunchExternal(srv)}
                    title="在系统外部终端打开"
                    className="hex-btn-ghost px-2 py-1"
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
  );
};
