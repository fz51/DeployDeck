import React, { useMemo, useState } from "react";
import {
  Archive,
  Box,
  Layers,
  LayoutDashboard,
  Rocket,
  Search,
  Server as ServerIcon,
  Settings,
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

  const items = useMemo(() => {
    const base = [
      { id: "nav-dashboard", label: "前往：概览大盘", group: "导航", icon: LayoutDashboard, run: () => onNavigate("dashboard") },
      { id: "nav-deploy", label: "前往：发布中心（服务发布 / 自定义流程）", group: "导航", icon: Rocket, run: () => onNavigate("deploy") },
      { id: "nav-servers", label: "前往：服务器管家与实时监控", group: "导航", icon: ServerIcon, run: () => onNavigate("servers") },
      { id: "nav-assets", label: "前往：版本回滚与离线包资产", group: "导航", icon: Archive, run: () => onNavigate("assets") },
      { id: "nav-workspaces", label: "前往：空间、环境隔离与服务管理", group: "导航", icon: Layers, run: () => onNavigate("workspaces") },
      { id: "nav-extensions", label: "前往：扩展箱（配置互转 / Cron 预览）", group: "导航", icon: Wrench, run: () => onNavigate("extensions") },
      { id: "nav-settings", label: "前往：软件设置与自动更新", group: "导航", icon: Settings, run: () => onNavigate("settings") },
      { id: "act-update", label: "立即检查 DeployDeck 软件更新", group: "动作", icon: Box, run: () => onCheckUpdate() },
      ...workspaces.map((w) => ({
        id: `ws-${w.id}`,
        label: `切换工作空间：${w.name}`,
        group: "工作空间",
        icon: Layers,
        run: () => onSelectWorkspace(w.id),
      })),
      ...environments.map((e) => ({
        id: `env-${e.id}`,
        label: `切换当前环境：${e.name} (${e.code})`,
        group: "环境隔离",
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

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-24 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="surface-card w-full max-w-xl overflow-hidden rounded-xl border border-slate-700/80 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-slate-800 px-4 py-3">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入命令、页面、工作空间或环境名称..."
            className="flex-1 bg-transparent text-sm outline-none"
          />
          <kbd className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-400">
            ESC
          </kbd>
        </div>
        <div className="max-h-80 overflow-auto py-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted">无匹配命令</div>
          ) : (
            items.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    item.run();
                    setQuery("");
                    onClose();
                  }}
                  className="flex w-full items-center justify-between px-4 py-2 text-left text-xs hover:bg-sky-500/15 cursor-pointer"
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-3.5 w-3.5 text-sky-400" />
                    <span>{item.label}</span>
                  </span>
                  <span className="text-[11px] text-muted">{item.group}</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
