import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FolderOpen, Loader2, Star, X } from "lucide-react";
import { pickFile } from "../../lib/api";
import type { Server } from "../../lib/types";
import { HOST_COLOR_SWATCHES } from "./terminalThemes";

interface Props {
  open: boolean;
  isEditMode: boolean;
  initialServer: Partial<Server>;
  existingServers: Server[];
  onClose: () => void;
  onSave: (payload: Partial<Server>, isEdit: boolean) => Promise<void>;
}

export const ServerFormModal: React.FC<Props> = ({
  open,
  isEditMode,
  initialServer,
  existingServers,
  onClose,
  onSave,
}) => {
  const [form, setForm] = useState<Partial<Server>>(initialServer);
  const [tagsInput, setTagsInput] = useState<string>((initialServer.tags || []).join(", "));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);

  // Reset local form when modal opens with a new target
  React.useEffect(() => {
    if (open) {
      setForm({
        ...initialServer,
        color: initialServer.color || HOST_COLOR_SWATCHES[0].hex,
        group: initialServer.group || "",
        favorite: Boolean(initialServer.favorite),
      });
      setTagsInput((initialServer.tags || []).join(", "));
      setShowAdvanced(false);
      setSaving(false);
    }
  }, [open, initialServer]);

  const existingGroups = useMemo(() => {
    const set = new Set<string>();
    existingServers.forEach((s) => {
      const g = s.group?.trim();
      if (g) set.add(g);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [existingServers]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name?.trim() || !form.host?.trim()) return;
    setSaving(true);
    try {
      const tags = tagsInput
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const payload: Partial<Server> = {
        ...form,
        name: form.name.trim(),
        host: form.host.trim(),
        user: form.user?.trim() || "root",
        port: Number(form.port) || 22,
        group: (form.group || "").trim(),
        color: form.color || HOST_COLOR_SWATCHES[0].hex,
        favorite: Boolean(form.favorite),
        tags,
        notes: form.notes || "",
        key_path: form.auth_type === "password" ? "" : form.key_path || "",
        jump_host_id: form.jump_host_id || null,
      };
      await onSave(payload, isEditMode);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="hex-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="surface-card flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-strong text-xs shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-subtle px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              className="h-3 w-3 rounded-full shrink-0"
              style={{ backgroundColor: form.color || HOST_COLOR_SWATCHES[0].hex }}
            />
            <h3 className="text-[14px] font-semibold text-primary">
              {isEditMode ? "编辑远程主机" : "新建远程主机连接"}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setForm((f) => ({ ...f, favorite: !f.favorite }))}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition cursor-pointer ${
                form.favorite
                  ? "border-[var(--status-warn-border)] bg-[var(--status-warn-soft)] text-[var(--status-warn-text)]"
                  : "border-strong text-muted hover:bg-[var(--bg-hover)] hover:text-primary"
              }`}
            >
              <Star className={`h-3 w-3 ${form.favorite ? "fill-current" : ""}`} />
              {form.favorite ? "已收藏" : "收藏"}
            </button>
            <button type="button" onClick={onClose} className="hex-btn-icon p-1">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
          {/* Basic Info */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-secondary">
                主机名称 *
              </label>
              <input
                required
                autoFocus
                value={form.name || ""}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="例如：生产网关-01"
                className="hex-input w-full"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-secondary">
                分组文件夹
              </label>
              <input
                list="dd-server-group-list"
                value={form.group || ""}
                onChange={(e) => setForm({ ...form, group: e.target.value })}
                placeholder="如：生产环境 / 阿里云 / 测试机"
                className="hex-input w-full"
              />
              <datalist id="dd-server-group-list">
                {existingGroups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
              {existingGroups.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {existingGroups.slice(0, 5).map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setForm({ ...form, group: g })}
                      className={`rounded px-1.5 py-0.5 text-[10px] transition cursor-pointer ${
                        form.group === g
                          ? "bg-[var(--accent-soft)] text-accent"
                          : "bg-[var(--bg-elevated)] text-muted hover:text-primary"
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Color Tag Picker */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-subtle bg-[var(--bg-panel)] px-3 py-2">
            <span className="text-[11px] font-medium text-secondary">颜色标签</span>
            <div className="flex items-center gap-2">
              {HOST_COLOR_SWATCHES.map((sw) => {
                const selected = (form.color || HOST_COLOR_SWATCHES[0].hex) === sw.hex;
                return (
                  <button
                    key={sw.hex}
                    type="button"
                    title={sw.label}
                    onClick={() => setForm({ ...form, color: sw.hex })}
                    className={`h-4 w-4 rounded-full transition cursor-pointer ${
                      selected ? "ring-2 ring-offset-2 ring-offset-[var(--bg-panel)] ring-[var(--text-primary)] scale-110" : "opacity-75 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: sw.hex }}
                  />
                );
              })}
            </div>
          </div>

          {/* Connection Address */}
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-6">
              <label className="mb-1 block text-[11px] font-medium text-secondary">
                主机 IP / 域名 *
              </label>
              <input
                required
                value={form.host || ""}
                onChange={(e) => setForm({ ...form, host: e.target.value })}
                placeholder="10.0.1.20 或 app.example.com"
                className="hex-input w-full font-mono"
              />
            </div>
            <div className="col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-secondary">端口</label>
              <input
                type="number"
                value={form.port ?? 22}
                onChange={(e) => setForm({ ...form, port: Number(e.target.value) || 22 })}
                className="hex-input w-full font-mono"
              />
            </div>
            <div className="col-span-4">
              <label className="mb-1 block text-[11px] font-medium text-secondary">用户名</label>
              <input
                value={form.user || "root"}
                onChange={(e) => setForm({ ...form, user: e.target.value })}
                className="hex-input w-full font-mono"
              />
            </div>
          </div>

          {/* Auth & Jump Host */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-secondary">认证方式</label>
              <select
                value={form.auth_type || "key"}
                onChange={(e) => {
                  const nextType = e.target.value;
                  setForm({
                    ...form,
                    auth_type: nextType,
                    key_path: nextType === "password" ? "" : form.key_path || "~/.ssh/id_ed25519",
                  });
                }}
                className="hex-input w-full"
              >
                <option value="key">SSH 私钥</option>
                <option value="password">密码认证</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-secondary">
                跳板机（Bastion / ProxyJump）
              </label>
              <select
                value={form.jump_host_id || ""}
                onChange={(e) => setForm({ ...form, jump_host_id: e.target.value })}
                className="hex-input w-full"
              >
                <option value="">直连（无跳板机）</option>
                {existingServers
                  .filter((s) => s.id !== form.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.host})
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {form.auth_type === "key" ? (
            <div className="grid grid-cols-1 gap-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-secondary">
                  私钥文件路径
                </label>
                <div className="flex gap-2">
                  <input
                    value={form.key_path || ""}
                    onChange={(e) => setForm({ ...form, key_path: e.target.value })}
                    placeholder="~/.ssh/id_ed25519"
                    className="hex-input flex-1 font-mono"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const f = await pickFile("选择 SSH 私钥文件");
                      if (f) setForm({ ...form, key_path: f });
                    }}
                    className="hex-btn-ghost h-[34px] shrink-0"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    浏览
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-secondary">
                  私钥口令 / sudo 密码（本地 AES-256-GCM 加密）
                </label>
                <input
                  type="password"
                  value={form.key_passphrase || ""}
                  onChange={(e) => setForm({ ...form, key_passphrase: e.target.value })}
                  placeholder={form.has_passphrase ? "已加密保存（留空保持不变）" : "无口令可留空"}
                  className="hex-input w-full"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-secondary">
                SSH 登录密码（本地 AES-256-GCM 加密）
              </label>
              <input
                type="password"
                value={form.password || ""}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder={form.has_password ? "已加密保存（留空保持不变）" : "输入 SSH 登录密码"}
                className="hex-input w-full"
              />
            </div>
          )}

          {/* Tags & Notes */}
          <div className="grid grid-cols-1 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-secondary">
                标签（逗号分隔）
              </label>
              <input
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="例如：prod, nginx, docker"
                className="hex-input w-full"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-secondary">备注</label>
              <textarea
                rows={2}
                value={form.notes || ""}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="记录用途、内网网段或运维注意事项..."
                className="hex-input w-full resize-none"
              />
            </div>
          </div>

          {/* Sudo + Advanced Deploy Settings */}
          <div className="space-y-2.5 pt-0.5">
            <label className="flex items-center gap-2 text-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(form.use_sudo)}
                onChange={(e) => setForm({ ...form, use_sudo: e.target.checked })}
              />
              <span>非 root 登录时自动启用 sudo 提权</span>
            </label>

            <div>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-primary cursor-pointer"
              >
                {showAdvanced ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                发布空间兼容选项（部署目录 / 网关端口 / 运行用户）
              </button>
              {showAdvanced && (
                <div className="mt-2 grid grid-cols-3 gap-2.5 rounded-lg border border-subtle bg-[var(--bg-panel)] p-3">
                  <div>
                    <label className="mb-1 block text-[10.5px] text-muted">默认部署根目录</label>
                    <input
                      value={form.deploy_root || "/opt/apps"}
                      onChange={(e) => setForm({ ...form, deploy_root: e.target.value })}
                      className="hex-input w-full font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10.5px] text-muted">网关端口</label>
                    <input
                      type="number"
                      value={form.gateway_port ?? 80}
                      onChange={(e) =>
                        setForm({ ...form, gateway_port: Number(e.target.value) || 80 })
                      }
                      className="hex-input w-full font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10.5px] text-muted">运行用户</label>
                    <input
                      value={form.run_user || "root"}
                      onChange={(e) => setForm({ ...form, run_user: e.target.value })}
                      className="hex-input w-full font-mono text-[11px]"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-subtle px-5 py-3">
          <button type="button" onClick={onClose} className="hex-btn-ghost">
            取消
          </button>
          <button
            type="submit"
            disabled={saving || !form.name?.trim() || !form.host?.trim()}
            className="hex-btn-primary px-4"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isEditMode ? "保存更改" : "创建主机"}
          </button>
        </div>
      </form>
    </div>
  );
};
