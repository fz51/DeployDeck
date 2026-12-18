import React, { useEffect, useMemo, useState } from "react";
import {
  Box,
  CornerDownLeft,
  Layers,
  Rocket,
  Search,
  Settings,
  Terminal,
  Wrench,
} from "lucide-react";
import type { Environment, Workspace } from "../lib/types";

interface Props {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
  environments: Environment[];
  onNavigate: (tab: string) => void;
  onSelectWorkspace: (id: string) => void;
  onSelectEnv: (id: string) => void;
  onCheckUpdate: () => void;
}

export const CommandPalette: React.FC<Props> = ({
  open,
  onClose,
  workspaces,
  environments,
  onNavigate,
  onSelectWorkspace,
  onSelectEnv,
  onCheckUpdate,
}) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  const items = useMemo(() => {
    const base = [
      {
        id: "nav-spaces",
        label: "前往：发布空间（选择空间与步骤发布中心）",
        group: "导航",
        icon: Layers,
        run: () => onNavigate("spaces"),
      },
      {
        id: "nav-remote",
        label: "前往：远程连接（多标签 SSH 终端 + SFTP 文件浏览）",
        group: "导航",
        icon: Terminal,
        run: () => onNavigate("remote"),
      },
      {
        id: "nav-toolkit",
        label: "前往：工具集（本地局域网文件互传 / 配置转换 / 编解码）",
        group: "导航",
        icon: Wrench,
        run: () => onNavigate("toolkit"),
      },
      {
        id: "nav-settings",
        label: "前往：软件设置与自动更新",
        group: "导航",
        icon: Settings,
        run: () => onNavigate("settings"),
      },
      {
        id: "act-update",
        label: "检查 DeployDeck 新版本更新",
        group: "动作",
        icon: Box,
        run: () => onCheckUpdate(),
      },
      ...workspaces.map((w) => ({
        id: `ws-${w.id}`,
        label: `进入发布空间：${w.name}`,
        group: "发布空间",
        icon: Layers,
        run: () => onSelectWorkspace(w.id),
      })),
      ...environments.map((e) => ({
        id: `env-${e.id}`,
        label: `切换当前空间环境：${e.name} (${e.code})`,
        group: "环境切换",
        icon: Rocket,
        run: () => onSelectEnv(e.id),
      })),
    ];
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (item) =>
        item.label.toLowerCase().includes(q) || item.group.toLowerCase().includes(q)
    );
  }, [query, workspaces, environments, onNavigate, onSelectWorkspace, onSelectEnv, onCheckUpdate]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query, open]);

  if (!open) return null;

  const runItem = (idx: number) => {
    const target = items[idx];
    if (!target) return;
    target.run();
    setQuery("");
    onClose();
  };

  return (
    <div
      className="hex-backdrop fixed inset-0 z-50 flex items-start justify-center pt-20 p-4"
      onClick={onClose}
    >
      <div
        className="surface-popover w-full max-w-lg overflow-hidden rounded-xl border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-subtle px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-muted" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                runItem(activeIdx);
              }
            }}
            placeholder="搜索功能模块、发布空间或环境..."
            className="flex-1 bg-transparent text-[13px] text-primary placeholder:text-muted outline-none"
          />
          <kbd className="hex-badge font-mono">ESC</kbd>
        </div>

        <div className="max-h-80 overflow-auto p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted">无匹配命令</div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const selected = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => runItem(idx)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                    selected
                      ? "bg-[var(--bg-active)] text-primary"
                      : "text-secondary hover-surface"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        selected ? "text-[var(--accent-text)]" : "text-muted"
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <span className="hex-badge">{item.group}</span>
                    {selected && <CornerDownLeft className="h-3 w-3 text-muted" />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="surface-sidebar flex items-center justify-between border-t border-subtle px-3.5 py-1.5 text-[10px] text-muted">
          <span>↑↓ 移动 · ↵ 执行 · ESC 关闭</span>
          <span className="font-mono">{items.length} 项</span>
        </div>
      </div>
    </div>
  );
};
