# 发布台（DeployDeck）

> 高性能跨端交付部署与服务器管家 —— 纯 Rust 单进程内核 + Tauri v2 PC 桌面端 + 预留 Flutter 手机端接入契约。  
> 一切服务于 **发布 · 部署 · 监控** 闭环。

## 架构概览

DeployDeck 采用 **「纯 Rust 核心引擎（零 Sidecar 单进程）+ Tauri v2 (React/TS) PC 桌面端 + 预留 Axum REST/SSE/WS 移动端接入协议」** 架构：

```text
DeployDeck/
├── Cargo.toml                         # Rust Cargo Workspace
├── crates/
│   ├── deploydeck-core/               # 纯 Rust 核心引擎（Workspace/Env/Service/Server、纯 Rust SSH/SFTP/PTY、宿主机原生部署、自定义 Workflow、实时监控、任务并发锁）
│   └── deploydeck-server/             # 可复用 Axum REST/SSE/WS 服务库 + 独立 Headless Hub 二进制入口（供桌面内嵌及未来 Flutter 手机端/团队服务端直连）
├── apps/
│   └── desktop/                       # Tauri v2 + React 19 + TypeScript + Tailwind CSS PC 桌面端
│       ├── src/                       # 桌面端现代暗色/亮色工作台 UI
│       └── src-tauri/                 # Tauri v2 原生宿主（自动更新、系统托盘、原生对话框、外部终端唤起）
├── docs/
│   └── mobile-api-protocol.md         # 面向未来 Flutter 手机端的 REST / SSE / WebSocket 接入契约
└── .github/workflows/
    └── release.yml                    # GitHub Actions 多平台打包与自动更新 Release 流水线
```

## 核心特性（v0.1）

- **高性能纯 Rust 内核**：单进程无 GC、纯 Rust 异步 SSH/SFTP/PTY（`russh` + `russh-sftp`，零 C/OpenSSL 依赖）、AES-256-GCM 凭据加密保险库，安装包仅 ~15MB、冷启动秒开。
- **工作空间（Workspace）与环境强隔离（Environment）**：将关联多项目聚合到空间内，按 `开发 Dev / 测试 Test / 预发 Staging / 生产 Prod / 客户现场` 强隔离绑定服务器、部署根目录、环境变量与生产防误触保护。
- **完整宿主机原生发布（无缝覆盖 ProKeeper 全套能力）**：
  - 内置一键导入「ProKeeper Platform」官方空间模板（含 6 前端微应用 + 6 后端微服务、测试/生产双环境及默认发布流程）；
  - 本地构建、离线 `.tar.gz` + `.sha256` 打包、SFTP 推送、`pkctl` 自动同步、Nginx 路由与微前端 `micro-apps.json` 自动渲染、外置配置在线编辑（含变更 Diff 预览与自动备份）、秒级回滚、远端/本地包清理与并发冲突锁。
- **通用自定义发布流程（Custom Workflow）**：支持可视化步骤编排与 YAML 双向编辑，自由组合本地脚本、归档打包、SFTP 上传、远端 SSH 执行、宿主机原子切换、HTTP 探活等节点，适用任意项目类型。
- **轻量服务器管家与实时监控**：全局主机池（支持跳板机）、CPU/内存/磁盘/负载/端口实时采集、服务启停重启、日志查看、内置应急 SSH 终端（`xterm.js` + WebSocket PTY）与一键唤起外部终端。
- **完整桌面软件体验与自动更新**：Tauri v2 原生窗口与系统托盘、GitHub Releases 自动更新（`tauri-plugin-updater`）、完善软件设置（主题、目录、SSH、代理、更新检查、配置导入导出、远程/移动端 API 接入开关）及扩展箱槽位。

## 本地开发

```bash
# 1. 安装桌面前端依赖
cd apps/desktop
pnpm install

# 2. 启动 Tauri v2 桌面开发模式（自动编译 Rust Core + 启动前端热更新）
pnpm tauri dev

# 3. 单独运行 Rust 核心单元测试
cargo test --workspace

# 4. 单独启动无头服务端（供未来手机端/团队 Hub 联调）
cargo run -p deploydeck-server -- --bind 0.0.0.0:19820
```

## 自动发版与桌面端自动更新

在 GitHub 仓库 Secrets 中配置 Tauri 签名密钥 `TAURI_SIGNING_PRIVATE_KEY`（可选 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`），并将对应公钥写入 `apps/desktop/src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`，推送标签即可自动编译 macOS / Windows / Linux 安装包并生成 `latest.json`：

```bash
git tag v0.1.0
git push origin v0.1.0
```
