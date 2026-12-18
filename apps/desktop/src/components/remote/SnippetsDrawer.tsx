import React, { useMemo, useState } from "react";
import {
  BookMarked,
  CornerDownLeft,
  Edit3,
  Loader2,
  Play,
  Plus,
  Radio,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../../lib/api";
import type { CommandSnippet } from "../../lib/types";
import type { ConfirmDialogOptions } from "../ConfirmDialog";

interface Props {
  snippets: CommandSnippet[];
  width?: number;
  loading: boolean;
  broadcastTargetCount: number;
  onReload: () => Promise<void>;
  onSendCurrent: (command: string, autoEnter: boolean) => void;
  onBroadcast: (command: string, autoEnter: boolean) => void;
  onClose: () => void;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

const emptySnippet = (): Partial<CommandSnippet> => ({
  id: "",
  name: "",
  group: "系统监控",
  command: "",
  description: "",
  auto_enter: true,
});

export const SnippetsDrawer: React.FC<Props> = ({
  snippets,
  width = 300,
  loading,
  broadcastTargetCount,
  onReload,
  onSendCurrent,
  onBroadcast,
  onClose,
  onConfirm,
  onToast,
}) => {
  const [search, setSearch] = useState("");
  const [activeGroup, setActiveGroup] = useState<string>("all");
  const [editing, setEditing] = useState<Partial<CommandSnippet> | null>(null);
  const [isEditMode, setIsEditMode] = useState(false);
  const [saving, setSaving] = useState(false);

  const groups = useMemo(() => {
    const set = new Set<string>();
    snippets.forEach((s) => set.add(s.group?.trim() || "未分组"));
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [snippets]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snippets.filter((s) => {
      const grp = s.group?.trim() || "未分组";
      if (activeGroup !== "all" && grp !== activeGroup) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        (s.description || "").toLowerCase().includes(q) ||
        grp.toLowerCase().includes(q)
      );
    });
  }, [snippets, search, activeGroup]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing?.name?.trim() || !editing?.command?.trim()) return;
    setSaving(true);
    try {
      await api.saveSnippet(
        {
          ...editing,
          name: editing.name.trim(),
          group: (editing.group || "").trim() || "通用",
          command: editing.command,
          description: (editing.description || "").trim(),
          auto_enter: editing.auto_enter ?? true,
        },
        isEditMode
      );
      setEditing(null);
      await onReload();
      onToast(isEditMode ? "命令片段已更新" : "已新增命令片段");
    } catch (err: any) {
      onToast(err.message, "err");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (snippet: CommandSnippet) => {
    const ok = await onConfirm({
      title: "删除命令片段",
      message: `确认删除命令片段「${snippet.name}」？`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSnippet(snippet.id);
      await onReload();
      onToast("已删除命令片段");
    } catch (err: any) {
      onToast(err.message, "err");
    }
  };

  return (
    <aside
      data-testid="right-utility-drawer"
      style={{ width }}
      className="surface-panel flex shrink-0 flex-col min-h-0"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-subtle px-3 py-2">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-primary">
          <BookMarked className="h-3.5 w-3.5 text-accent" />
          <span>命令片段库</span>
          <span className="hex-badge px-1.5 py-0 font-mono text-[10px]">{snippets.length}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setEditing(emptySnippet());
              setIsEditMode(false);
            }}
            className="hex-btn-primary px-2 py-0.5 text-[11px]"
          >
            <Plus className="h-3 w-3" />
            新建
          </button>
          <button type="button" onClick={onClose} className="hex-btn-icon p-1">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Inline Add/Edit Form */}
      {editing && (
        <form
          onSubmit={handleSave}
          className="border-b border-subtle bg-[var(--bg-elevated)] p-2.5 space-y-2 text-[11.5px]"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-primary">
              {isEditMode ? "编辑命令片段" : "新建命令片段"}
            </span>
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="hex-btn-icon p-0.5"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              required
              autoFocus
              value={editing.name || ""}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              placeholder="名称 *"
              className="hex-input !h-7 !py-1 text-[11px]"
            />
            <input
              list="dd-snippet-groups"
              value={editing.group || ""}
              onChange={(e) => setEditing({ ...editing, group: e.target.value })}
              placeholder="分组（如 Docker）"
              className="hex-input !h-7 !py-1 text-[11px]"
            />
            <datalist id="dd-snippet-groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </div>
          <textarea
            required
            rows={2}
            value={editing.command || ""}
            onChange={(e) => setEditing({ ...editing, command: e.target.value })}
            placeholder="输入 Shell 命令..."
            className="hex-input w-full font-mono text-[11px] resize-none"
          />
          <input
            value={editing.description || ""}
            onChange={(e) => setEditing({ ...editing, description: e.target.value })}
            placeholder="说明（可选）"
            className="hex-input !h-7 w-full !py-1 text-[11px]"
          />
          <div className="flex items-center justify-between pt-0.5">
            <label className="flex items-center gap-1.5 text-[11px] text-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={editing.auto_enter ?? true}
                onChange={(e) => setEditing({ ...editing, auto_enter: e.target.checked })}
              />
              <span>自动回车执行</span>
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="hex-btn-ghost px-2 py-0.5 text-[11px]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="hex-btn-primary px-2.5 py-0.5 text-[11px]"
              >
                {saving && <Loader2 className="h-3 w-3 animate-spin" />}
                保存
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search + Group Filter */}
      <div className="border-b border-subtle px-2.5 py-2 space-y-1.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索命令名称或内容..."
            className="hex-input !h-7 w-full !py-1 pl-7 pr-2.5 text-[11px]"
          />
        </div>
        {groups.length > 0 && (
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setActiveGroup("all")}
              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] cursor-pointer ${
                activeGroup === "all"
                  ? "bg-[var(--accent-soft)] text-accent font-medium"
                  : "text-muted hover:bg-[var(--bg-hover)] hover:text-primary"
              }`}
            >
              全部
            </button>
            {groups.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setActiveGroup(g)}
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] cursor-pointer ${
                  activeGroup === g
                    ? "bg-[var(--accent-soft)] text-accent font-medium"
                    : "text-muted hover:bg-[var(--bg-hover)] hover:text-primary"
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Snippets List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {loading && snippets.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-[11.5px] text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            加载命令库...
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-10 text-center text-[11.5px] text-muted">暂无匹配的命令片段</div>
        ) : (
          filtered.map((item) => (
            <div
              key={item.id}
              className="surface-card group rounded-lg border border-subtle p-2.5 space-y-1.5 transition hover:border-[var(--accent-border)]"
            >
              <div className="flex items-start justify-between gap-1.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12px] font-semibold text-primary">
                      {item.name}
                    </span>
                    <span className="hex-badge px-1 py-0 text-[9.5px] shrink-0">
                      {item.group || "通用"}
                    </span>
                  </div>
                  {item.description && (
                    <div className="mt-0.5 truncate text-[10.5px] text-muted">
                      {item.description}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing({ ...item });
                      setIsEditMode(true);
                    }}
                    title="编辑"
                    className="hex-btn-icon p-1"
                  >
                    <Edit3 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(item)}
                    title="删除"
                    className="hex-btn-icon p-1 hover:!text-[var(--status-err-text)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <pre className="surface-code overflow-x-auto rounded border border-subtle px-2 py-1 font-mono text-[10.5px] text-secondary">
                {item.command}
              </pre>

              <div className="flex items-center justify-between gap-1.5 pt-0.5">
                <span className="inline-flex items-center gap-0.5 text-[10px] text-muted">
                  <CornerDownLeft className="h-2.5 w-2.5" />
                  {item.auto_enter ? "自动执行" : "仅填入"}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSendCurrent(item.command, item.auto_enter)}
                    className="hex-btn-primary px-2 py-0.5 text-[10.5px]"
                  >
                    <Play className="h-2.5 w-2.5" />
                    发送到当前
                  </button>
                  {broadcastTargetCount > 0 && (
                    <button
                      type="button"
                      onClick={() => onBroadcast(item.command, item.auto_enter)}
                      title={`广播发送到 ${broadcastTargetCount} 个已选终端`}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--status-warn-border)] bg-[var(--status-warn-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-warn-text)] hover:brightness-110 cursor-pointer"
                    >
                      <Radio className="h-2.5 w-2.5" />
                      广播 ({broadcastTargetCount})
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
