# DeployDeck 移动端 / 远程控制面接入协议（预留契约 v1.0）

> 本契约由 `deploydeck-server`（内嵌于 PC 桌面端，或独立部署为 Linux 团队 Hub）统一暴露。未来 **Flutter 手机端**只需对接此套标准化 HTTP + SSE + WebSocket 接口即可实现触发发布、审批、实时看日志、监控巡检与秒级回滚，无需改造核心引擎。

## 1. 连接与认证

- **桌面伴侣模式**：在 PC 桌面端「设置 → 远程与移动端接入」开启开关，监听 `http://<LAN-IP>:19820`（默认仅监听 `127.0.0.1`）。
- **鉴权方式**：所有 `/api/v1/*` 请求（`/api/v1/health` 与 `/api/v1/system/handshake` 除外）均需携带：
  - HTTP 请求头：`Authorization: Bearer <token>`
  - SSE / WebSocket 连接：支持 Query 参数 `?token=<token>`。

## 2. 握手与能力发现

- `GET /api/v1/system/handshake`
  返回协议版本、服务形态（`desktop-embedded` 或 `headless-hub`）、设备名称与支持的能力列表（`deploy`、`workflows`、`server_metrics`、`terminal_pty`、`offline_packages`、`sse_logs`）。
- `GET /api/v1/mobile/pairing-info`（需鉴权）
  返回供 PC 端生成二维码的配对载荷（JSON）：
  ```json
  {
    "protocol_version": "1.0",
    "device_name": "My-MacBook-Pro",
    "endpoints": ["http://192.168.1.100:19820"],
    "token": "<bearer_token>",
    "capabilities": ["deploy", "workflows", "server_metrics", "rollback", "sse_logs"]
  }
  ```

## 3. 核心业务端点

| 分类 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| 空间与环境 | `GET/POST /api/v1/workspaces`, `GET/POST /api/v1/environments` | 查询与切换工作空间及隔离环境 |
| 服务清单 | `GET/POST /api/v1/services` | 空间内可交付服务定义 |
| 服务器管家 | `GET/POST /api/v1/servers`, `POST /api/v1/servers/{id}/check`, `GET /api/v1/servers/{id}/metrics`, `GET /api/v1/servers/{id}/status` | 主机资产、体检、实时 CPU/内存/磁盘监控与服务运行态 |
| 发布与回滚 | `POST /api/v1/deploy/preview`, `POST /api/v1/tasks/deploy`, `POST /api/v1/tasks/action` | 发布演练 Plan、触发发布/离线打包、启停/重启/秒级回滚 |
| 自定义流程 | `GET/POST /api/v1/workflows`, `POST /api/v1/tasks/workflow` | 自定义流程读写与带参触发执行 |
| 实时日志流 | `GET /api/v1/tasks/{id}/stream` (SSE) | 实时推送 `progress`、`log`、`done` 事件 |
| 应急终端 | `GET /api/v1/servers/{id}/terminal` (WebSocket) | JSON 文本帧 `{type:"input"|"resize", data, cols, rows}` 与双向终端流 |
| 版本与包资产 | `GET /api/v1/servers/{id}/releases/{serviceId}`, `GET /api/v1/packages` | 远端历史版本与本机离线包管理 |
