import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Folder,
  FolderOpen,
  FolderSymlink,
  MoreHorizontal,
  PanelLeftClose,
  Plus,
  PlusSquare,
  Search,
  Server as ServerIcon,
  Star,
  Terminal as TermIcon,
  Trash2,
  X,
} from "lucide-react";
import type { Server } from "../../lib/types";

export type OpenSessionMode = "split" | "terminal" | "dual-sftp";

interface Props {
  servers: Server[];
  activeTabServerId: string | null;
  openCountByServerId: Record<string, number>;
  onCollapse: () => void;
  onOpenSession: (server: Server, mode?: OpenSessionMode, forceNewTab?: boolean) => void;
  onAddServer: (defaultGroup?: string) => void;
  onEditServer: (server: Server) => void;
  onDuplicateConfig: (server: Server) => void;
  onToggleFavorite: (server: Server) => void;
  onDeleteServer: (server: Server) => void;
}

interface ContextMenuState {
  server: Server;
  x: number;
  y: number;
}

export const SessionTreeSidebar: React.FC<Props> = ({
  servers,
  activeTabServerId,
  openCountByServerId,
  onCollapse,
  onOpenSession,
  onAddServer,
  onEditServer,
  onDuplicateConfig,
  onToggleFavorite,
  onDeleteServer,
}) => {
  const [search, setSearch] = useState("");
  const [activeTag, setActiveTag] = useState<string>("all");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [favCollapsed, setFavCollapsed] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close context menu on outside click or Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    servers.forEach((s) => (s.tags || []).forEach((t) => set.add(t)));
    return Array.from(set).sort();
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
        (s.group || "").toLowerCase().includes(q) ||
        (s.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [servers, search, activeTag]);

  const favoriteServers = useMemo(
    () => filteredServers.filter((s) => Boolean(s.favorite)),
    [filteredServers]
  );

  const groupedServers = useMemo(() => {
    const map = new Map<string, Server[]>();
    for (const s of filteredServers) {
      const grp = s.group?.trim() || "未分组";
      const list = map.get(grp) || [];
      list.push(s);
      map.set(grp, list);
    }
    const entries = Array.from(map.entries());
    entries.sort(([a], [b]) => {
      if (a === "未分组") return 1;
      if (b === "未分组") return -1;
      return a.localeCompare(b, "zh-CN");
    });
    return entries;
  }, [filteredServers]);

  const totalActiveSessions = useMemo(
    () => Object.values(openCountByServerId).reduce((acc, n) => acc + n, 0),
    [openCountByServerId]
  );

  const toggleGroup = (grp: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [grp]: !prev[grp] }));
  };

  const openContextMenu = (e: React.MouseEvent, server: Server) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 176;
    const menuHeight = 250;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 12);
    setCtxMenu({ server, x: Math.max(8, x), y: Math.max(8, y) });
  };

  const renderHostRow = (srv: Server, keyPrefix: string) => {
    const openCount = openCountByServerId[srv.id] || 0;
    const isActive = activeTabServerId === srv.id;
    const hostColor = srv.color?.trim() || "#4f6ef7";

    return (
      <div
        key={`${keyPrefix}-${srv.id}`}
        onDoubleClick={() => onOpenSession(srv, "split", false)}
        onContextMenu={(e) => openContextMenu(e, srv)}
        title={`双击连接 ${srv.name} (${srv.user}@${srv.host}:${srv.port})`}
        className={`group relative flex items-center gap-2 rounded-md px-2 py-1.5 cursor-pointer transition-colors ${
          isActive
            ? "bg-[var(--bg-active)] text-primary"
            : "text-secondary hover:bg-[var(--bg-hover)] hover:text-primary"
        }`}
      >
        {/* Color dot + live active pulse */}
        <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
          <span
            className="h-2.5 w-2.5 rounded-full shrink-0"
            style={{ backgroundColor: hostColor }}
          />
          {openCount > 0 && (
            <span
              title={`已有 ${openCount} 个活跃会话`}
              className="absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full bg-[var(--status-ok)] ring-2 ring-[var(--bg-sidebar)]"
            />
          )}
        </div>

        {/* Host name + address */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[12px] font-medium leading-tight text-primary">
              {srv.name}
            </span>
            {openCount > 1 && (
              <span className="shrink-0 rounded bg-[var(--status-ok-soft)] px-1 text-[9px] font-mono font-semibold text-[var(--status-ok-text)]">
                ×{openCount}
              </span>
            )}
          </div>
          <div className="truncate font-mono text-[10.5px] leading-tight text-muted">
            {srv.user}@{srv.host}
            {srv.port !== 22 ? `:${srv.port}` : ""}
          </div>
        </div>

        {/* Hover / Star Actions */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(srv);
            }}
            title={srv.favorite ? "取消收藏" : "加入收藏夹"}
            className={`rounded p-1 transition cursor-pointer ${
              srv.favorite
                ? "text-[var(--status-warn)] opacity-100"
                : "text-muted opacity-0 group-hover:opacity-100 hover:text-[var(--status-warn)]"
            }`}
          >
            <Star className={`h-3 w-3 ${srv.favorite ? "fill-current" : ""}`} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenSession(srv, "split", false);
            }}
            title="打开终端"
            className="hex-btn-icon p-1 opacity-0 group-hover:opacity-100"
          >
            <TermIcon className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={(e) => openContextMenu(e, srv)}
            title="更多操作"
            className="hex-btn-icon p-1 opacity-0 group-hover:opacity-100"
          >
            <MoreHorizontal className="h-3 w-3" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <aside className="surface-sidebar flex w-[248px] shrink-0 flex-col border-r border-subtle min-h-0 select-none">
      {/* Top Header */}
      <div className="border-b border-subtle px-2.5 py-2 space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <ServerIcon className="h-3.5 w-3.5 text-accent shrink-0" />
            <span className="truncate text-[12px] font-semibold text-primary">主机会话树</span>
            <span className="hex-badge px-1.5 py-0 text-[10px] font-mono">{servers.length}</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onAddServer()}
              title="新建主机连接"
              className="hex-btn-primary px-2 py-1 text-[11px]"
            >
              <Plus className="h-3 w-3" />
              新建
            </button>
            <button
              type="button"
              onClick={onCollapse}
              title="折叠左侧会话树"
              className="hex-btn-icon p-1"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索主机、IP、分组..."
            className="hex-input w-full py-1 pl-7 pr-6 text-[11px]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 hex-btn-icon p-0.5"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Quick Tag Filter Pills */}
        {allTags.length > 0 && (
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setActiveTag("all")}
              className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                activeTag === "all"
                  ? "bg-[var(--accent-soft)] text-accent border border-[var(--accent-border)]"
                  : "text-muted hover:bg-[var(--bg-hover)] hover:text-primary border border-transparent"
              }`}
            >
              全部
            </button>
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setActiveTag((cur) => (cur === tag ? "all" : tag))}
                className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                  activeTag === tag
                    ? "bg-[var(--accent-soft)] text-accent border border-[var(--accent-border)]"
                    : "text-muted hover:bg-[var(--bg-hover)] hover:text-primary border border-transparent"
                }`}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Tree Content */}
      <div className="flex-1 overflow-y-auto px-1.5 py-2 space-y-2">
        {filteredServers.length === 0 ? (
          <div className="px-3 py-10 text-center space-y-2">
            <ServerIcon className="mx-auto h-7 w-7 text-muted opacity-40" />
            <div className="text-[11px] text-muted">
              {servers.length === 0 ? "尚未配置远程主机" : "无匹配的主机连接"}
            </div>
            {servers.length === 0 && (
              <button
                type="button"
                onClick={() => onAddServer()}
                className="hex-btn-primary text-[11px] px-2.5 py-1"
              >
                <Plus className="h-3 w-3" />
                新建主机
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Favorites Section */}
            {favoriteServers.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setFavCollapsed((v) => !v)}
                  className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] font-semibold text-secondary hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  {favCollapsed ? (
                    <ChevronRight className="h-3 w-3 text-muted" />
                  ) : (
                    <ChevronDown className="h-3 w-3 text-muted" />
                  )}
                  <Star className="h-3 w-3 text-[var(--status-warn)] fill-current" />
                  <span className="flex-1 text-left">收藏夹</span>
                  <span className="font-mono text-[10px] text-muted">{favoriteServers.length}</span>
                </button>
                {!favCollapsed && (
                  <div className="mt-0.5 space-y-0.5 pl-1">
                    {favoriteServers.map((srv) => renderHostRow(srv, "fav"))}
                  </div>
                )}
              </div>
            )}

            {/* Collapsible Group Folders */}
            {groupedServers.map(([groupName, groupList]) => {
              const isCollapsed = Boolean(collapsedGroups[groupName]);
              return (
                <div key={groupName}>
                  <div className="group/grp flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-[var(--bg-hover)]">
                    <button
                      type="button"
                      onClick={() => toggleGroup(groupName)}
                      className="flex flex-1 items-center gap-1.5 min-w-0 text-[11px] font-semibold text-secondary cursor-pointer"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3 w-3 shrink-0 text-muted" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
                      )}
                      {isCollapsed ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
                      ) : (
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
                      )}
                      <span className="truncate text-left">{groupName}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onAddServer(groupName === "未分组" ? "" : groupName)}
                      title={`在「${groupName}」中新建主机`}
                      className="hex-btn-icon p-0.5 opacity-0 group-hover/grp:opacity-100"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <span className="font-mono text-[10px] text-muted px-0.5">
                      {groupList.length}
                    </span>
                  </div>

                  {!isCollapsed && (
                    <div className="mt-0.5 space-y-0.5 pl-1.5">
                      {groupList.map((srv) => renderHostRow(srv, `grp-${groupName}`))}
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* Sidebar Status Footer */}
      <div className="border-t border-subtle px-2.5 py-1.5 flex items-center justify-between text-[10px] text-muted">
        <span>双击主机快速连接</span>
        <span className="font-mono">
          {totalActiveSessions > 0 ? (
            <span className="text-[var(--status-ok-text)]">{totalActiveSessions} 会话活跃</span>
          ) : (
            "0 会话"
          )}
        </span>
      </div>

      {/* Floating Context Menu */}
      {ctxMenu && (
        <div
          ref={menuRef}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="surface-popover fixed z-50 w-44 rounded-lg border py-1 text-[11.5px]"
        >
          <div className="border-b border-subtle px-2.5 py-1.5">
            <div className="truncate font-semibold text-primary">{ctxMenu.server.name}</div>
            <div className="truncate font-mono text-[10px] text-muted">
              {ctxMenu.server.user}@{ctxMenu.server.host}
            </div>
          </div>

          <div className="py-1">
            <button
              type="button"
              onClick={() => {
                onOpenSession(ctxMenu.server, "split", false);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <TermIcon className="h-3.5 w-3.5 text-accent" />
              打开终端
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenSession(ctxMenu.server, "dual-sftp", false);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <FolderSymlink className="h-3.5 w-3.5 text-[var(--status-warn)]" />
              打开 SFTP
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenSession(ctxMenu.server, "split", true);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-primary hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <PlusSquare className="h-3.5 w-3.5 text-[var(--status-info-text)]" />
              新建标签副本
            </button>
          </div>

          <div className="border-t border-subtle py-1">
            <button
              type="button"
              onClick={() => {
                onToggleFavorite(ctxMenu.server);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-secondary hover:bg-[var(--bg-hover)] hover:text-primary cursor-pointer"
            >
              <Star
                className={`h-3.5 w-3.5 ${
                  ctxMenu.server.favorite ? "text-[var(--status-warn)] fill-current" : ""
                }`}
              />
              {ctxMenu.server.favorite ? "取消收藏" : "加入收藏夹"}
            </button>
            <button
              type="button"
              onClick={() => {
                onEditServer(ctxMenu.server);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-secondary hover:bg-[var(--bg-hover)] hover:text-primary cursor-pointer"
            >
              <Edit3 className="h-3.5 w-3.5" />
              编辑主机
            </button>
            <button
              type="button"
              onClick={() => {
                onDuplicateConfig(ctxMenu.server);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-secondary hover:bg-[var(--bg-hover)] hover:text-primary cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" />
              复制配置
            </button>
          </div>

          <div className="border-t border-subtle pt-1">
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.server;
                setCtxMenu(null);
                onDeleteServer(target);
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--status-err-text)] hover:bg-[var(--status-err-soft)] cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除主机
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
