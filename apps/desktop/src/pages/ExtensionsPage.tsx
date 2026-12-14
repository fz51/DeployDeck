import React, { useMemo, useState } from "react";
import { Clock, Copy, FileJson2, Gauge, Wrench } from "lucide-react";
import { copyToClipboard } from "../lib/api";

interface Props {
  onToast: (msg: string, type?: "ok" | "err") => void;
}

/** 预留给后续按需扩展的轻量运维工具箱（默认与发布/配置/传输强相关） */
export const ExtensionsPage: React.FC<Props> = ({ onToast }) => {
  const [input, setInput] = useState('{\n  "service": "prokeeper-bip-server",\n  "port": 6516,\n  "env": "prod"\n}');
  const [output, setOutput] = useState("");
  const [err, setErr] = useState("");

  // 传输耗时估算
  const [pkgSizeMb, setPkgSizeMb] = useState(180);
  const [bandwidthMbps, setBandwidthMbps] = useState(50);

  // Cron 简易说明
  const [cron, setCron] = useState("0 2 * * 1-5");

  const formatJson = (indent: number) => {
    try {
      const obj = JSON.parse(input);
      setOutput(JSON.stringify(obj, null, indent));
      setErr("");
    } catch (e: any) {
      setErr(`JSON 解析失败: ${e.message}`);
    }
  };

  const jsonToProperties = () => {
    try {
      const obj = JSON.parse(input);
      const lines: string[] = [];
      const walk = (node: any, prefix: string) => {
        if (node && typeof node === "object" && !Array.isArray(node)) {
          for (const [k, v] of Object.entries(node)) {
            walk(v, prefix ? `${prefix}.${k}` : k);
          }
        } else {
          lines.push(`${prefix}=${String(node)}`);
        }
      };
      walk(obj, "");
      setOutput(lines.join("\n"));
      setErr("");
    } catch (e: any) {
      setErr(`转换失败: ${e.message}`);
    }
  };

  const propertiesToJson = () => {
    try {
      const res: Record<string, string> = {};
      for (const raw of input.split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const idx = line.indexOf("=");
        if (idx > 0) {
          res[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
      }
      setOutput(JSON.stringify(res, null, 2));
      setErr("");
    } catch (e: any) {
      setErr(`解析失败: ${e.message}`);
    }
  };

  const transferSec = useMemo(() => {
    if (bandwidthMbps <= 0) return 0;
    const effectiveMBs = (bandwidthMbps / 8) * 0.85;
    return pkgSizeMb / effectiveMBs;
  }, [pkgSizeMb, bandwidthMbps]);

  const cronSummary = useMemo(() => {
    const parts = cron.trim().split(/\s+/);
    if (parts.length !== 5) return "标准 5 段 Cron 格式：分 时 日 月 周（例如 0 2 * * * 表示每天凌晨 2 点）";
    const [m, h, dom, mon, dow] = parts;
    return `分钟=${m} · 小时=${h} · 日=${dom} · 月=${mon} · 星期=${dow}`;
  }, [cron]);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 px-4 py-3 text-xs text-sky-200 flex items-center justify-between">
        <span className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-sky-400" />
          扩展箱已预留模块化扩展槽位，所有工具均围绕发布配置、格式校验与现场交付设计，不影响主界面整洁。
        </span>
      </div>

      {/* Config Format & Converter */}
      <div className="surface-card rounded-xl border p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <FileJson2 className="h-4 w-4 text-sky-400" />
            配置格式校验与互转（JSON / Properties / .env）
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <button
              onClick={() => formatJson(2)}
              className="rounded-md bg-sky-600 px-2.5 py-1 text-white hover:bg-sky-500 cursor-pointer"
            >
              格式化 JSON
            </button>
            <button
              onClick={() => formatJson(0)}
              className="rounded-md border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
            >
              压缩 JSON
            </button>
            <button
              onClick={jsonToProperties}
              className="rounded-md border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
            >
              JSON → Properties
            </button>
            <button
              onClick={propertiesToJson}
              className="rounded-md border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
            >
              Properties/.env → JSON
            </button>
            {output && (
              <button
                onClick={async () => {
                  const ok = await copyToClipboard(output);
                  onToast(ok ? "已复制结果" : "复制失败", ok ? "ok" : "err");
                }}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
              >
                <Copy className="h-3 w-3" />
                复制结果
              </button>
            )}
          </div>
        </div>

        {err && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
            {err}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <textarea
            rows={10}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            spellCheck={false}
            placeholder="粘贴 JSON / application.properties / .env 内容..."
            className="w-full rounded-lg border border-slate-700 bg-[#070b12] p-3 font-mono text-xs text-slate-200 outline-none focus:border-sky-500"
          />
          <textarea
            rows={10}
            readOnly
            value={output}
            spellCheck={false}
            placeholder="输出结果将显示在此处..."
            className="w-full rounded-lg border border-slate-800 bg-[#070b12] p-3 font-mono text-xs text-emerald-300 outline-none"
          />
        </div>
      </div>

      {/* Bottom 2 Utility Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="surface-card rounded-xl border p-4 space-y-3 text-xs">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Gauge className="h-4 w-4 text-emerald-400" />
            现场离线包推送耗时估算
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-muted">发布包体积 (MB)</label>
              <input
                type="number"
                value={pkgSizeMb}
                onChange={(e) => setPkgSizeMb(Number(e.target.value) || 0)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-muted">目标链路带宽 (Mbps)</label>
              <input
                type="number"
                value={bandwidthMbps}
                onChange={(e) => setBandwidthMbps(Number(e.target.value) || 1)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
              />
            </div>
          </div>
          <div className="rounded-lg bg-slate-900/60 px-3 py-2 font-mono text-sky-300">
            预计 SFTP 有效传输耗时：≈{" "}
            {transferSec < 60
              ? `${transferSec.toFixed(1)} 秒`
              : `${(transferSec / 60).toFixed(1)} 分钟`}{" "}
            （按 85% 有效吞吐折算）
          </div>
        </div>

        <div className="surface-card rounded-xl border p-4 space-y-3 text-xs">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Clock className="h-4 w-4 text-amber-400" />
            Cron 定时表达式检查
          </div>
          <input
            value={cron}
            onChange={(e) => setCron(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono outline-none focus:border-sky-500"
          />
          <div className="rounded-lg bg-slate-900/60 px-3 py-2 text-slate-300">{cronSummary}</div>
        </div>
      </div>
    </div>
  );
};
