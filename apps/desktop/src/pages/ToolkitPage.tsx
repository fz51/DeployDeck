import React, { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import {
  ArrowLeftRight,
  Binary,
  CalendarClock,
  Check,
  Clock,
  Copy,
  Download,
  FileJson2,
  FolderOpen,
  Gauge,
  KeyRound,
  MessageSquareText,
  Play,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  Wifi,
  Wrench,
} from "lucide-react";
import {
  api,
  copyToClipboard,
  formatBytes,
  pickDirectory,
  pickFiles,
  revealPathInOs,
} from "../lib/api";
import type { TransferStatus } from "../lib/types";

interface Props {
  onToast: (msg: string, type?: "ok" | "err") => void;
}

type ToolKey = "transfer" | "config" | "codec" | "ops" | "timestamp";

const TOOL_MENU: Array<{
  key: ToolKey;
  title: string;
  subtitle: string;
  badge?: string;
  icon: React.ComponentType<any>;
}> = [
  {
    key: "transfer",
    title: "本地文件互传",
    subtitle: "局域网电脑 / 手机免安装双向秒传",
    badge: "LAN",
    icon: Wifi,
  },
  {
    key: "config",
    title: "配置格式转换",
    subtitle: "JSON / Properties / .env 校验与互转",
    icon: FileJson2,
  },
  {
    key: "codec",
    title: "编解码与密钥",
    subtitle: "Base64 / URL / JWT / SHA-256 / 强密码",
    icon: KeyRound,
  },
  {
    key: "ops",
    title: "运维速算与端口",
    subtitle: "Cron 解析 / 传输耗时 / 常用端口速查",
    icon: Gauge,
  },
  {
    key: "timestamp",
    title: "时间戳与单位换算",
    subtitle: "Unix 时间戳 / ISO8601 / 字节单位",
    icon: CalendarClock,
  },
];

const COMMON_PORTS = [
  { port: 22, name: "SSH / SFTP", category: "远程", desc: "Linux 安全终端与文件传输" },
  { port: 80, name: "HTTP", category: "网关", desc: "Nginx / Web 明文入口" },
  { port: 443, name: "HTTPS", category: "网关", desc: "TLS 加密 Web 入口" },
  { port: 3306, name: "MySQL", category: "数据库", desc: "MySQL / MariaDB 默认端口" },
  { port: 5432, name: "PostgreSQL", category: "数据库", desc: "PostgreSQL 默认端口" },
  { port: 6379, name: "Redis", category: "缓存", desc: "Redis 默认端口" },
  { port: 8080, name: "HTTP Alt", category: "应用", desc: "Spring Boot / Quarkus / Tomcat 常用" },
  { port: 8848, name: "Nacos", category: "中间件", desc: "Nacos 注册与配置中心" },
  { port: 9000, name: "MinIO / PHP-FPM", category: "存储", desc: "MinIO 对象存储 API" },
  { port: 9092, name: "Kafka", category: "消息队列", desc: "Kafka Broker 默认端口" },
  { port: 9200, name: "Elasticsearch", category: "搜索", desc: "ES HTTP REST 接口" },
  { port: 15672, name: "RabbitMQ UI", category: "消息队列", desc: "RabbitMQ Web 管理控制台" },
  { port: 20880, name: "Dubbo", category: "RPC", desc: "Apache Dubbo 默认 RPC 端口" },
  { port: 27017, name: "MongoDB", category: "数据库", desc: "MongoDB 默认端口" },
];

const CRON_PRESETS = [
  { label: "每 5 分钟", expr: "*/5 * * * *" },
  { label: "每小时整点", expr: "0 * * * *" },
  { label: "每天凌晨 2 点", expr: "0 2 * * *" },
  { label: "工作日 02:00", expr: "0 2 * * 1-5" },
  { label: "每周日 03:30", expr: "30 3 * * 0" },
];

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin);
}

function base64ToUtf8(b64: string): string {
  const bin = atob(b64.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function decodeBase64Url(str: string): string {
  let s = str.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4 !== 0) s += "=";
  return base64ToUtf8(s);
}

async function digestHex(algo: "SHA-256" | "SHA-512", text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest(algo, data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function generateSecret(length: number, mode: "alnum" | "strong" | "hex"): string {
  const charset =
    mode === "hex"
      ? "0123456789abcdef"
      : mode === "alnum"
      ? "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
      : "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_+=";
  const arr = new Uint32Array(length);
  crypto.getRandomValues(arr);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += charset[arr[i] % charset.length];
  }
  return out;
}

export const ToolkitPage: React.FC<Props> = ({ onToast }) => {
  const [activeTool, setActiveTool] = useState<ToolKey>("transfer");

  // ======================== 1. LAN FILE TRANSFER ========================
  const [transfer, setTransfer] = useState<TransferStatus | null>(null);
  const [portInput, setPortInput] = useState(19830);
  const [receiveDir, setReceiveDir] = useState("");
  const [requirePin, setRequirePin] = useState(true);
  const [togglingTransfer, setTogglingTransfer] = useState(false);
  const [selectedUrlIdx, setSelectedUrlIdx] = useState(0);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [clipInput, setClipInput] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadTransferStatus = async (syncInputs = false) => {
    try {
      const st = await api.transferStatus();
      setTransfer(st);
      if (syncInputs) {
        setPortInput(st.port || 19830);
        setReceiveDir(st.receive_dir || "");
        setRequirePin(st.require_pin);
      }
    } catch {
      // ignore on initial transient error
    }
  };

  useEffect(() => {
    loadTransferStatus(true);
  }, []);

  // Poll while LAN transfer server is running so uploads & text clips appear live
  useEffect(() => {
    if (!transfer?.running) return;
    const timer = window.setInterval(() => {
      loadTransferStatus(false);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [transfer?.running]);

  const activeShareUrl = useMemo(() => {
    if (!transfer?.running || !transfer.urls?.length) return "";
    const base = transfer.urls[selectedUrlIdx] || transfer.urls[0];
    return transfer.require_pin && transfer.pin
      ? `${base}/?pin=${encodeURIComponent(transfer.pin)}`
      : base;
  }, [transfer, selectedUrlIdx]);

  useEffect(() => {
    if (!activeShareUrl) {
      setQrDataUrl("");
      return;
    }
    QRCode.toDataURL(activeShareUrl, {
      width: 184,
      margin: 1,
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(""));
  }, [activeShareUrl]);

  const handleToggleTransfer = async () => {
    setTogglingTransfer(true);
    try {
      if (transfer?.running) {
        const st = await api.transferStop();
        setTransfer(st);
        onToast("局域网文件互传服务已停止");
      } else {
        const st = await api.transferStart({
          port: portInput,
          receive_dir: receiveDir.trim() || undefined,
          require_pin: requirePin,
        });
        setTransfer(st);
        setSelectedUrlIdx(0);
        onToast(`局域网互传已启动，端口 ${st.port}`);
      }
    } catch (e: any) {
      onToast(e.message || "操作失败", "err");
    } finally {
      setTogglingTransfer(false);
    }
  };

  const handlePickShareFiles = async () => {
    const paths = await pickFiles("选择要共享给局域网设备的文件（支持多选）");
    if (!paths.length) return;
    try {
      const st = await api.transferShare(paths);
      setTransfer(st);
      onToast(`已添加 ${paths.length} 个共享文件`);
    } catch (e: any) {
      onToast(e.message || "添加共享失败", "err");
    }
  };

  const handleSendClip = async () => {
    const text = clipInput.trim();
    if (!text) return;
    try {
      const st = await api.transferAddClip(text, "本机桌面端");
      setTransfer(st);
      setClipInput("");
      onToast("文字已同步到互传页");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const doCopy = async (text: string, id?: string, msg = "已复制到剪贴板") => {
    const ok = await copyToClipboard(text);
    if (ok && id) {
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    }
    onToast(ok ? msg : "复制失败", ok ? "ok" : "err");
  };

  // ======================== 2. CONFIG CONVERTER ========================
  const [cfgInput, setCfgInput] = useState(
    '{\n  "app": {\n    "name": "deploy-demo",\n    "port": 8080,\n    "env": "prod"\n  }\n}'
  );
  const [cfgOutput, setCfgOutput] = useState("");
  const [cfgErr, setCfgErr] = useState("");

  const formatJson = (indent: number) => {
    try {
      setCfgOutput(JSON.stringify(JSON.parse(cfgInput), null, indent));
      setCfgErr("");
    } catch (e: any) {
      setCfgErr(`JSON 解析失败: ${e.message}`);
    }
  };

  const jsonToProperties = () => {
    try {
      const obj = JSON.parse(cfgInput);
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
      setCfgOutput(lines.join("\n"));
      setCfgErr("");
    } catch (e: any) {
      setCfgErr(`转换失败: ${e.message}`);
    }
  };

  const propertiesToJson = () => {
    try {
      const res: Record<string, string> = {};
      for (const raw of cfgInput.split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const idx = line.indexOf("=");
        if (idx > 0) res[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
      setCfgOutput(JSON.stringify(res, null, 2));
      setCfgErr("");
    } catch (e: any) {
      setCfgErr(`解析失败: ${e.message}`);
    }
  };

  // ======================== 3. CODEC & SECRETS ========================
  const [codecInput, setCodecInput] = useState("");
  const [codecOutput, setCodecOutput] = useState("");
  const [codecErr, setCodecErr] = useState("");
  const [jwtInput, setJwtInput] = useState("");
  const [secretLen, setSecretLen] = useState(24);
  const [secretMode, setSecretMode] = useState<"alnum" | "strong" | "hex">("strong");
  const [generatedSecret, setGeneratedSecret] = useState(() => generateSecret(24, "strong"));

  const jwtParsed = useMemo(() => {
    const raw = jwtInput.trim();
    if (!raw) return null;
    const parts = raw.split(".");
    if (parts.length < 2) return { error: "JWT 应包含以 . 分隔的至少 2 段内容" };
    try {
      const header = JSON.parse(decodeBase64Url(parts[0]));
      const payload = JSON.parse(decodeBase64Url(parts[1]));
      const exp = typeof payload.exp === "number" ? new Date(payload.exp * 1000) : null;
      const expired = exp ? exp.getTime() < Date.now() : false;
      return { header, payload, exp, expired };
    } catch (e: any) {
      return { error: `JWT 解码失败: ${e.message}` };
    }
  }, [jwtInput]);

  // ======================== 4. OPS CALC & PORTS ========================
  const [cron, setCron] = useState("0 2 * * 1-5");
  const [pkgSizeMb, setPkgSizeMb] = useState(180);
  const [bandwidthMbps, setBandwidthMbps] = useState(100);
  const [portQuery, setPortQuery] = useState("");

  const transferSec = useMemo(() => {
    if (bandwidthMbps <= 0) return 0;
    const effectiveMBs = (bandwidthMbps / 8) * 0.85;
    return pkgSizeMb / effectiveMBs;
  }, [pkgSizeMb, bandwidthMbps]);

  const cronDesc = useMemo(() => {
    const parts = cron.trim().split(/\s+/);
    if (parts.length !== 5) {
      return "标准 5 段 Cron：分 时 日 月 周（例如 0 2 * * * 表示每天凌晨 2 点）";
    }
    const [m, h, dom, mon, dow] = parts;
    return `分钟=${m} · 小时=${h} · 日=${dom} · 月=${mon} · 星期=${dow}`;
  }, [cron]);

  const filteredPorts = useMemo(() => {
    const q = portQuery.trim().toLowerCase();
    if (!q) return COMMON_PORTS;
    return COMMON_PORTS.filter(
      (p) =>
        String(p.port).includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.desc.toLowerCase().includes(q)
    );
  }, [portQuery]);

  // ======================== 5. TIMESTAMP & UNITS ========================
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [tsInput, setTsInput] = useState(() => String(Math.floor(Date.now() / 1000)));
  const [dateInput, setDateInput] = useState(() => new Date().toISOString().slice(0, 19));
  const [unitBytes, setUnitBytes] = useState(104857600); // 100 MB

  useEffect(() => {
    if (activeTool !== "timestamp") return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [activeTool]);

  const parsedTs = useMemo(() => {
    const raw = tsInput.trim();
    if (!raw) return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    const ms = raw.length >= 13 ? n : n * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    return {
      local: d.toLocaleString(),
      iso: d.toISOString(),
      sec: Math.floor(ms / 1000),
      ms,
    };
  }, [tsInput]);

  const parsedDate = useMemo(() => {
    if (!dateInput.trim()) return null;
    const d = new Date(dateInput);
    if (Number.isNaN(d.getTime())) return null;
    return { sec: Math.floor(d.getTime() / 1000), ms: d.getTime(), iso: d.toISOString() };
  }, [dateInput]);

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left Tool Sub-Sidebar */}
      <aside className="surface-panel flex w-60 shrink-0 flex-col border-r">
        <div className="border-b border-slate-800/70 px-4 py-3.5">
          <div className="flex items-center gap-2">
            <Wrench className="h-4.5 w-4.5 text-sky-400" />
            <h1 className="text-sm font-bold">工具集</h1>
          </div>
          <p className="mt-0.5 text-[11px] text-muted">局域网互传与开发运维效率小工具</p>
        </div>

        <nav className="flex-1 space-y-1 p-2.5 overflow-auto">
          {TOOL_MENU.map((item) => {
            const Icon = item.icon;
            const active = activeTool === item.key;
            return (
              <button
                key={item.key}
                onClick={() => setActiveTool(item.key)}
                className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition cursor-pointer ${
                  active
                    ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                    : "border-transparent text-muted hover:bg-slate-800/40 hover:text-slate-100"
                }`}
              >
                <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold truncate">{item.title}</span>
                    {item.key === "transfer" && transfer?.running ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-medium text-emerald-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        运行中
                      </span>
                    ) : (
                      item.badge && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-mono text-muted">
                          {item.badge}
                        </span>
                      )
                    )}
                  </div>
                  <div className="mt-0.5 text-[10px] opacity-75 line-clamp-1">{item.subtitle}</div>
                </div>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Right Active Tool Panel */}
      <div className="flex-1 overflow-auto p-6">
        {/* ==================== 1. LAN FILE TRANSFER ==================== */}
        {activeTool === "transfer" && (
          <div className="mx-auto max-w-5xl space-y-5">
            {/* Control Header Card */}
            <div className="surface-card rounded-2xl border p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-xl border ${
                      transfer?.running
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
                        : "border-sky-500/30 bg-sky-500/10 text-sky-400"
                    }`}
                  >
                    <Radio className={`h-5 w-5 ${transfer?.running ? "animate-pulse" : ""}`} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-bold">本地局域网文件互传</h2>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          transfer?.running
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-slate-800 text-muted"
                        }`}
                      >
                        {transfer?.running ? `已启动 · :${transfer.port}` : "未启动"}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      纯本地内网直连，支持大文件流式收发与文本速传；手机/另一台电脑扫码或打开浏览器即可免装 App 互传。
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {transfer?.running && (
                    <button
                      onClick={() => loadTransferStatus(false)}
                      title="刷新收发列表"
                      className="rounded-lg border border-slate-700 p-2 text-muted hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                  )}
                  <button
                    disabled={togglingTransfer}
                    onClick={handleToggleTransfer}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white shadow-sm cursor-pointer disabled:opacity-50 ${
                      transfer?.running
                        ? "bg-rose-600 hover:bg-rose-500"
                        : "bg-emerald-600 hover:bg-emerald-500"
                    }`}
                  >
                    {transfer?.running ? (
                      <>
                        <Square className="h-3.5 w-3.5 fill-current" /> 停止互传服务
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5 fill-current" /> 启动局域网互传
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Config Row */}
              <div className="grid grid-cols-1 gap-3 border-t border-slate-800/70 pt-4 text-xs md:grid-cols-12">
                <div className="md:col-span-2">
                  <label className="mb-1 block text-[11px] text-muted">监听端口</label>
                  <input
                    type="number"
                    disabled={Boolean(transfer?.running)}
                    value={portInput}
                    onChange={(e) => setPortInput(Number(e.target.value) || 19830)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono disabled:opacity-60"
                  />
                </div>
                <div className="md:col-span-7">
                  <label className="mb-1 block text-[11px] text-muted">
                    接收文件保存目录（手机/其他电脑上传的文件将直接落盘至此）
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      disabled={Boolean(transfer?.running)}
                      value={receiveDir}
                      onChange={(e) => setReceiveDir(e.target.value)}
                      placeholder="~/Downloads/DeployDeck-Transfer"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono disabled:opacity-60"
                    />
                    <button
                      disabled={Boolean(transfer?.running)}
                      onClick={async () => {
                        const dir = await pickDirectory("选择文件接收保存目录");
                        if (dir) setReceiveDir(dir);
                      }}
                      className="rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                    {receiveDir && (
                      <button
                        onClick={() => revealPathInOs(receiveDir)}
                        className="shrink-0 rounded-lg border border-slate-700 px-2.5 py-1.5 text-[11px] hover:bg-slate-800 cursor-pointer"
                      >
                        打开目录
                      </button>
                    )}
                  </div>
                </div>
                <div className="md:col-span-3 flex items-end pb-1.5">
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={Boolean(transfer?.running)}
                      checked={requirePin}
                      onChange={(e) => setRequirePin(e.target.checked)}
                    />
                    <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />
                    启用 6 位动态访问 PIN
                  </label>
                </div>
              </div>
            </div>

            {/* Active Connection & QR Code Banner */}
            {transfer?.running && (
              <div className="surface-card rounded-2xl border border-emerald-500/40 bg-emerald-500/5 p-5">
                <div className="flex flex-col gap-5 md:flex-row md:items-center">
                  {/* Offline QR Code */}
                  <div className="flex shrink-0 flex-col items-center gap-2 rounded-2xl bg-white p-3 shadow-md">
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt="LAN Transfer QR Code"
                        className="h-40 w-40 rounded-lg"
                      />
                    ) : (
                      <div className="flex h-40 w-40 items-center justify-center text-slate-400">
                        <QrCode className="h-10 w-10" />
                      </div>
                    )}
                    <span className="text-[11px] font-medium text-slate-700">
                      手机微信/相机扫码直连
                    </span>
                  </div>

                  {/* URLs & PIN */}
                  <div className="flex-1 min-w-0 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-emerald-300">
                        局域网访问入口已就绪
                      </span>
                      {transfer.require_pin && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 font-mono text-xs font-bold text-amber-300">
                          PIN: {transfer.pin}
                        </span>
                      )}
                    </div>

                    {transfer.urls.length > 1 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-muted">切换网卡地址：</span>
                        {transfer.urls.map((u, i) => (
                          <button
                            key={u}
                            onClick={() => setSelectedUrlIdx(i)}
                            className={`rounded-md border px-2 py-0.5 font-mono text-[11px] cursor-pointer ${
                              i === selectedUrlIdx
                                ? "border-emerald-500 bg-emerald-500/20 text-emerald-200"
                                : "border-slate-700 text-muted hover:text-slate-200"
                            }`}
                          >
                            {u.replace(/^http:\/\//, "")}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <code className="flex-1 min-w-0 truncate rounded-xl border border-slate-700/80 bg-slate-950/60 px-3 py-2 font-mono text-xs text-sky-300">
                        {activeShareUrl}
                      </code>
                      <button
                        onClick={() => doCopy(activeShareUrl, "lan-url", "已复制互传访问链接")}
                        className="inline-flex items-center gap-1 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                      >
                        {copiedId === "lan-url" ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        复制链接
                      </button>
                    </div>

                    <div className="text-[11px] text-muted leading-relaxed">
                      提示：确保手机或另一台电脑与本机处于同一 Wi-Fi / 局域网；扫码自带 PIN 自动验证，不经过任何外网服务器，速度跑满内网带宽。
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Two Columns: Send (Shared) & Receive */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {/* Shared Files (Computer -> Others) */}
              <div className="surface-card rounded-2xl border p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Upload className="h-4 w-4 text-sky-400" />
                    <span className="text-xs font-semibold">
                      本机共享文件 ({transfer?.shared_files.length || 0})
                    </span>
                  </div>
                  <button
                    onClick={handlePickShareFiles}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" /> 选择文件共享
                  </button>
                </div>

                {!transfer?.shared_files.length ? (
                  <div className="rounded-xl border border-dashed border-slate-700/80 p-8 text-center text-xs text-muted space-y-2">
                    <div>暂未添加共享文件</div>
                    <div className="text-[11px]">
                      点击「选择文件共享」添加任意安装包、文档、照片，其他设备在网页端即可高速下载。
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-auto pr-1">
                    {transfer.shared_files.map((f) => (
                      <div
                        key={f.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-900/40 px-3 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-medium truncate" title={f.local_path}>
                            {f.name}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-muted">
                            <span>{formatBytes(f.size_bytes)}</span>
                            <span>·</span>
                            <span>已下载 {f.download_count} 次</span>
                          </div>
                        </div>
                        <button
                          title="取消共享"
                          onClick={async () => {
                            try {
                              setTransfer(await api.transferUnshare(f.id));
                            } catch (e: any) {
                              onToast(e.message, "err");
                            }
                          }}
                          className="rounded-md p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Received Files (Others -> Computer) */}
              <div className="surface-card rounded-2xl border p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Download className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-semibold">
                      已接收文件 ({transfer?.received_files.length || 0})
                    </span>
                  </div>
                  {transfer?.receive_dir && (
                    <button
                      onClick={() => revealPathInOs(transfer.receive_dir)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
                    >
                      <FolderOpen className="h-3.5 w-3.5" /> 打开接收目录
                    </button>
                  )}
                </div>

                {!transfer?.received_files.length ? (
                  <div className="rounded-xl border border-dashed border-slate-700/80 p-8 text-center text-xs text-muted space-y-2">
                    <div>等待其他设备上传文件...</div>
                    <div className="text-[11px]">
                      手机或同事在浏览器上传的文件会实时出现在这里，并自动保存到本地接收目录。
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-auto pr-1">
                    {transfer.received_files.map((f) => (
                      <div
                        key={f.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-900/40 px-3 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-medium truncate" title={f.saved_path}>
                            {f.name}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-muted">
                            <span>{formatBytes(f.size_bytes)}</span>
                            <span>·</span>
                            <span>来自 {f.from_ip}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            title="在访达/资源管理器中定位"
                            onClick={() => revealPathInOs(f.saved_path)}
                            className="rounded-md p-1.5 text-sky-400 hover:bg-sky-500/15 cursor-pointer"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </button>
                          <button
                            title="从记录中移除（不删除本地文件）"
                            onClick={async () => {
                              try {
                                setTransfer(await api.transferRemoveReceived(f.id));
                              } catch (e: any) {
                                onToast(e.message, "err");
                              }
                            }}
                            className="rounded-md p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Bidirectional LAN Text / Link Clips */}
            <div className="surface-card rounded-2xl border p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <MessageSquareText className="h-4 w-4 text-violet-400" />
                局域网双向文本 / 链接速传（手机电脑互通剪贴板）
              </div>
              <div className="flex gap-2">
                <input
                  value={clipInput}
                  onChange={(e) => setClipInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSendClip();
                    }
                  }}
                  placeholder="粘贴链接、验证码、SSH 命令或任意文本，回车立即同步到所有已连接设备..."
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-900/80 px-3 py-2 text-xs outline-none focus:border-sky-500"
                />
                <button
                  onClick={handleSendClip}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-500 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" /> 发送
                </button>
              </div>

              {transfer?.text_clips && transfer.text_clips.length > 0 && (
                <div className="space-y-1.5 max-h-56 overflow-auto">
                  {transfer.text_clips.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-slate-800/80 bg-slate-900/40 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[10px] text-muted mb-0.5">
                          {c.sender} · {new Date(c.created_at).toLocaleTimeString()}
                        </div>
                        <div className="whitespace-pre-wrap break-all font-mono text-xs">
                          {c.text}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => doCopy(c.text, c.id)}
                          className="rounded-md p-1.5 text-sky-400 hover:bg-sky-500/15 cursor-pointer"
                        >
                          {copiedId === c.id ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          onClick={async () => {
                            try {
                              setTransfer(await api.transferRemoveClip(c.id));
                            } catch (e: any) {
                              onToast(e.message, "err");
                            }
                          }}
                          className="rounded-md p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== 2. CONFIG CONVERTER ==================== */}
        {activeTool === "config" && (
          <div className="mx-auto max-w-5xl space-y-4">
            <div className="surface-card rounded-2xl border p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <FileJson2 className="h-4.5 w-4.5 text-sky-400" />
                  配置格式校验与互转（JSON / Properties / .env）
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <button
                    onClick={() => formatJson(2)}
                    className="rounded-lg bg-sky-600 px-3 py-1.5 text-white hover:bg-sky-500 cursor-pointer"
                  >
                    格式化 JSON
                  </button>
                  <button
                    onClick={() => formatJson(0)}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 hover:bg-slate-800 cursor-pointer"
                  >
                    压缩 JSON
                  </button>
                  <button
                    onClick={jsonToProperties}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 hover:bg-slate-800 cursor-pointer"
                  >
                    JSON → Properties
                  </button>
                  <button
                    onClick={propertiesToJson}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 hover:bg-slate-800 cursor-pointer"
                  >
                    Properties / .env → JSON
                  </button>
                  {cfgOutput && (
                    <>
                      <button
                        onClick={() => {
                          setCfgInput(cfgOutput);
                          setCfgOutput("");
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer"
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" /> 交换
                      </button>
                      <button
                        onClick={() => doCopy(cfgOutput, "cfg-out")}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer"
                      >
                        <Copy className="h-3.5 w-3.5" /> 复制结果
                      </button>
                    </>
                  )}
                </div>
              </div>

              {cfgErr && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {cfgErr}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-1">
                  <div className="text-[11px] text-muted">输入内容</div>
                  <textarea
                    rows={16}
                    value={cfgInput}
                    onChange={(e) => setCfgInput(e.target.value)}
                    spellCheck={false}
                    className="w-full rounded-xl border border-slate-700 bg-[#080c14] p-3.5 font-mono text-xs text-slate-200 outline-none focus:border-sky-500"
                  />
                </div>
                <div className="space-y-1">
                  <div className="text-[11px] text-muted">转换结果</div>
                  <textarea
                    rows={16}
                    readOnly
                    value={cfgOutput}
                    spellCheck={false}
                    placeholder="点击上方按钮执行转换..."
                    className="w-full rounded-xl border border-slate-800 bg-[#080c14] p-3.5 font-mono text-xs text-emerald-300 outline-none"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== 3. CODEC & SECRETS ==================== */}
        {activeTool === "codec" && (
          <div className="mx-auto max-w-5xl space-y-5">
            {/* Base64 / URL / Hash */}
            <div className="surface-card rounded-2xl border p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <Binary className="h-4.5 w-4.5 text-sky-400" />
                  Base64 / URL 编解码与摘要哈希
                </div>
                <div className="flex flex-wrap gap-1.5 text-xs">
                  <button
                    onClick={() => {
                      try {
                        setCodecOutput(utf8ToBase64(codecInput));
                        setCodecErr("");
                      } catch (e: any) {
                        setCodecErr(e.message);
                      }
                    }}
                    className="rounded-lg bg-sky-600 px-2.5 py-1 text-white hover:bg-sky-500 cursor-pointer"
                  >
                    Base64 编码
                  </button>
                  <button
                    onClick={() => {
                      try {
                        setCodecOutput(base64ToUtf8(codecInput));
                        setCodecErr("");
                      } catch (e: any) {
                        setCodecErr(`Base64 解码失败: ${e.message}`);
                      }
                    }}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
                  >
                    Base64 解码
                  </button>
                  <button
                    onClick={() => {
                      setCodecOutput(encodeURIComponent(codecInput));
                      setCodecErr("");
                    }}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
                  >
                    URL 编码
                  </button>
                  <button
                    onClick={() => {
                      try {
                        setCodecOutput(decodeURIComponent(codecInput));
                        setCodecErr("");
                      } catch (e: any) {
                        setCodecErr(`URL 解码失败: ${e.message}`);
                      }
                    }}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
                  >
                    URL 解码
                  </button>
                  <button
                    onClick={async () => {
                      setCodecOutput(await digestHex("SHA-256", codecInput));
                      setCodecErr("");
                    }}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
                  >
                    SHA-256
                  </button>
                  <button
                    onClick={async () => {
                      setCodecOutput(await digestHex("SHA-512", codecInput));
                      setCodecErr("");
                    }}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
                  >
                    SHA-512
                  </button>
                </div>
              </div>

              {codecErr && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
                  {codecErr}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <textarea
                  rows={5}
                  value={codecInput}
                  onChange={(e) => setCodecInput(e.target.value)}
                  placeholder="输入待编码 / 解码 / 哈希的文本..."
                  className="w-full rounded-xl border border-slate-700 bg-[#080c14] p-3 font-mono text-xs text-slate-200 outline-none focus:border-sky-500"
                />
                <div className="relative">
                  <textarea
                    rows={5}
                    readOnly
                    value={codecOutput}
                    placeholder="结果输出..."
                    className="w-full rounded-xl border border-slate-800 bg-[#080c14] p-3 font-mono text-xs text-emerald-300 outline-none"
                  />
                  {codecOutput && (
                    <button
                      onClick={() => doCopy(codecOutput, "codec-out")}
                      className="absolute right-2.5 top-2.5 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] hover:bg-slate-800 cursor-pointer"
                    >
                      复制
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Password / Token Generator + JWT Parser */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {/* Random Secret Generator */}
              <div className="surface-card rounded-2xl border p-5 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-sm font-bold">
                    <KeyRound className="h-4 w-4 text-amber-400" />
                    随机强密码 / Token / UUID 生成
                  </span>
                  <button
                    onClick={() => setGeneratedSecret(crypto.randomUUID())}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] hover:bg-slate-800 cursor-pointer"
                  >
                    生成 UUID v4
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-muted">长度：{secretLen}</span>
                    <input
                      type="range"
                      min={8}
                      max={64}
                      value={secretLen}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setSecretLen(n);
                        setGeneratedSecret(generateSecret(n, secretMode));
                      }}
                    />
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-700 p-0.5 text-[11px]">
                    {(
                      [
                        { id: "strong", label: "强密码" },
                        { id: "alnum", label: "字母数字" },
                        { id: "hex", label: "Hex 密钥" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        onClick={() => {
                          setSecretMode(m.id);
                          setGeneratedSecret(generateSecret(secretLen, m.id));
                        }}
                        className={`rounded-md px-2 py-0.5 cursor-pointer ${
                          secretMode === m.id ? "bg-sky-600 text-white" : "text-muted"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate rounded-xl border border-slate-700 bg-[#080c14] px-3 py-2.5 font-mono text-xs text-amber-300">
                    {generatedSecret}
                  </code>
                  <button
                    onClick={() => setGeneratedSecret(generateSecret(secretLen, secretMode))}
                    className="rounded-xl border border-slate-700 p-2.5 hover:bg-slate-800 cursor-pointer"
                    title="重新生成"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => doCopy(generatedSecret, "gen-secret")}
                    className="rounded-xl bg-sky-600 px-3 py-2.5 text-white hover:bg-sky-500 cursor-pointer"
                  >
                    复制
                  </button>
                </div>
              </div>

              {/* JWT Inspector */}
              <div className="surface-card rounded-2xl border p-5 space-y-3 text-xs">
                <div className="text-sm font-bold">JWT Token 本地离线解析</div>
                <textarea
                  rows={3}
                  value={jwtInput}
                  onChange={(e) => setJwtInput(e.target.value)}
                  placeholder="粘贴 eyJhbGciOi...（纯本地解码，不上传网络）"
                  className="w-full rounded-xl border border-slate-700 bg-[#080c14] p-2.5 font-mono text-xs outline-none focus:border-sky-500"
                />
                {jwtParsed && "error" in jwtParsed ? (
                  <div className="text-rose-400">{jwtParsed.error}</div>
                ) : jwtParsed ? (
                  <div className="space-y-2">
                    {jwtParsed.exp && (
                      <div
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                          jwtParsed.expired
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-emerald-500/15 text-emerald-300"
                        }`}
                      >
                        过期时间：{jwtParsed.exp.toLocaleString()}（
                        {jwtParsed.expired ? "已过期" : "有效中"}）
                      </div>
                    )}
                    <pre className="max-h-40 overflow-auto rounded-xl bg-[#080c14] p-3 font-mono text-[11px] text-sky-300">
                      {JSON.stringify(
                        { header: jwtParsed.header, payload: jwtParsed.payload },
                        null,
                        2
                      )}
                    </pre>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        )}

        {/* ==================== 4. OPS CALC & PORTS ==================== */}
        {activeTool === "ops" && (
          <div className="mx-auto max-w-5xl space-y-5">
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {/* Cron Helper */}
              <div className="surface-card rounded-2xl border p-5 space-y-3 text-xs">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <Clock className="h-4 w-4 text-sky-400" />
                  Cron 定时表达式速查
                </div>
                <input
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm outline-none focus:border-sky-500"
                />
                <div className="rounded-xl bg-slate-900/60 px-3 py-2.5 font-mono text-emerald-300">
                  {cronDesc}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CRON_PRESETS.map((p) => (
                    <button
                      key={p.expr}
                      onClick={() => setCron(p.expr)}
                      className="rounded-md border border-slate-700 px-2 py-1 text-[11px] hover:bg-slate-800 cursor-pointer"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Transfer ETA */}
              <div className="surface-card rounded-2xl border p-5 space-y-3 text-xs">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <Gauge className="h-4 w-4 text-emerald-400" />
                  发布包 / SFTP 传输耗时估算
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-muted">包体积 (MB)</label>
                    <input
                      type="number"
                      value={pkgSizeMb}
                      onChange={(e) => setPkgSizeMb(Number(e.target.value) || 0)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-muted">链路带宽 (Mbps)</label>
                    <input
                      type="number"
                      value={bandwidthMbps}
                      onChange={(e) => setBandwidthMbps(Number(e.target.value) || 1)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono"
                    />
                  </div>
                </div>
                <div className="rounded-xl bg-slate-900/60 px-3 py-2.5 font-mono text-sky-300">
                  预计有效传输耗时：≈{" "}
                  {transferSec < 60
                    ? `${transferSec.toFixed(1)} 秒`
                    : `${(transferSec / 60).toFixed(1)} 分钟`}
                  （按 85% 有效吞吐 ≈ {((bandwidthMbps / 8) * 0.85).toFixed(1)} MB/s）
                </div>
              </div>
            </div>

            {/* Common Ports Table */}
            <div className="surface-card rounded-2xl border p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-bold">常见服务端口速查表</div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted" />
                  <input
                    value={portQuery}
                    onChange={(e) => setPortQuery(e.target.value)}
                    placeholder="过滤端口号或中间件名称..."
                    className="w-56 rounded-lg border border-slate-700 bg-slate-900 py-1.5 pl-8 pr-3 text-xs outline-none focus:border-sky-500"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {filteredPorts.map((p) => (
                  <div
                    key={p.port}
                    className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-slate-900/40 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-sky-400">{p.port}</span>
                        <span className="font-medium">{p.name}</span>
                      </div>
                      <div className="text-[11px] text-muted truncate">{p.desc}</div>
                    </div>
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-muted">
                      {p.category}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ==================== 5. TIMESTAMP & UNITS ==================== */}
        {activeTool === "timestamp" && (
          <div className="mx-auto max-w-4xl space-y-5 text-xs">
            <div className="surface-card rounded-2xl border p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold">当前时间（实时）</span>
                <span className="font-mono text-muted">{new Date(nowMs).toLocaleString()}</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/40 px-3.5 py-2.5">
                  <div>
                    <div className="text-[10px] text-muted">Unix 秒 (10 位)</div>
                    <div className="font-mono text-base font-bold text-sky-400">
                      {Math.floor(nowMs / 1000)}
                    </div>
                  </div>
                  <button
                    onClick={() => doCopy(String(Math.floor(nowMs / 1000)), "now-s")}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
                  >
                    复制
                  </button>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/40 px-3.5 py-2.5">
                  <div>
                    <div className="text-[10px] text-muted">Unix 毫秒 (13 位)</div>
                    <div className="font-mono text-base font-bold text-emerald-400">{nowMs}</div>
                  </div>
                  <button
                    onClick={() => doCopy(String(nowMs), "now-ms")}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 cursor-pointer"
                  >
                    复制
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <div className="surface-card rounded-2xl border p-5 space-y-3">
                <div className="text-sm font-bold">时间戳 → 可读日期</div>
                <input
                  value={tsInput}
                  onChange={(e) => setTsInput(e.target.value)}
                  placeholder="输入 10 位秒或 13 位毫秒时间戳"
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono"
                />
                {parsedTs ? (
                  <div className="space-y-1 rounded-xl bg-slate-900/50 p-3 font-mono text-[11px]">
                    <div>本地时间：{parsedTs.local}</div>
                    <div>ISO 8601：{parsedTs.iso}</div>
                  </div>
                ) : (
                  <div className="text-muted">请输入合法数字时间戳</div>
                )}
              </div>

              <div className="surface-card rounded-2xl border p-5 space-y-3">
                <div className="text-sm font-bold">日期时间 → 时间戳</div>
                <input
                  value={dateInput}
                  onChange={(e) => setDateInput(e.target.value)}
                  placeholder="2026-12-14T15:30:00"
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono"
                />
                {parsedDate ? (
                  <div className="space-y-1 rounded-xl bg-slate-900/50 p-3 font-mono text-[11px]">
                    <div>秒：{parsedDate.sec}</div>
                    <div>毫秒：{parsedDate.ms}</div>
                  </div>
                ) : (
                  <div className="text-muted">请输入合法日期字符串</div>
                )}
              </div>
            </div>

            <div className="surface-card rounded-2xl border p-5 space-y-3">
              <div className="text-sm font-bold">存储字节单位换算</div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-muted">字节数 (Bytes)：</label>
                <input
                  type="number"
                  value={unitBytes}
                  onChange={(e) => setUnitBytes(Number(e.target.value) || 0)}
                  className="w-52 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
                />
                <span className="font-mono text-sky-400">≈ {formatBytes(unitBytes)}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] sm:grid-cols-4">
                <div className="rounded-lg bg-slate-900/50 p-2.5">
                  <div className="text-muted">KB</div>
                  <div>{(unitBytes / 1024).toFixed(2)}</div>
                </div>
                <div className="rounded-lg bg-slate-900/50 p-2.5">
                  <div className="text-muted">MB</div>
                  <div>{(unitBytes / 1024 ** 2).toFixed(3)}</div>
                </div>
                <div className="rounded-lg bg-slate-900/50 p-2.5">
                  <div className="text-muted">GB</div>
                  <div>{(unitBytes / 1024 ** 3).toFixed(4)}</div>
                </div>
                <div className="rounded-lg bg-slate-900/50 p-2.5">
                  <div className="text-muted">TB</div>
                  <div>{(unitBytes / 1024 ** 4).toFixed(6)}</div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
