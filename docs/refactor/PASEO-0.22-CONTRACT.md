# Paseo 0.22.3 契约与迁移（PASEO-0.22-CONTRACT）

> 只读研究产物。基线：本仓 `feat/dsh-0.3-native-ui` HEAD `ab75eca`，`package.json` 已由 `a3c0a6d` 升到
> `@getpaseo/client`/`@getpaseo/protocol` `0.22.3`（node_modules 实测同为 0.22.3）；参考源码 `ref/paseo`
> `main`=`341912cd0`（v0.22.3），0.20.2 基线 tag `v0.20.2`（`4174308e`）。行号指该 checkout 的源码；
> tar 指 `/tmp/paseo-0.22.3/getpaseo-*/`（发布包解包）。本文件只描述契约，不改源码。

## 0. TL;DR

1. **0.22.3 的破坏性变化是认证边界**：本机 owner 访问从“`paseo.pid.listen` + `<home>/local-credential`”改为
   “直连 `paseo.pid.ownerEndpoint` 私有 IPC（Unix `0600` socket / Windows 随机命名管道）”；0.22.3 Daemon
   **永不接受 TCP 上的 local-credential**（`#13415`，`21b2705f9`）。
2. `DaemonClientConfig.localCredential?: () => string|undefined|Promise<…>` 删除，改为静态
   `legacyLocalCredential?: string`，只用于“已运行的 pre-IPC 旧 Daemon”回退（`client/src/daemon-client-core.ts:499-523`）。
3. `node/transport.ts` 的 `HostTransportOptions.localCredential` 删除；Unix/pipe 由 `parseHostTarget` 解析出
   `socketPath`，用 `net.connect(socketPath)` 作为 `ws` 的 `createConnection`（`node/transport.ts:199-207`）。
4. **`applyAgentConfig` 不是 0.22.3 新 API**：0.20.2 已有（`v0.20.2:daemon-client-core.ts:5179`），wire feature
   `agentConfigApply` 自 v0.3.2 起存在。0.22.3 新的是服务端统一 awake/asleep 配置编辑（`#14341`，`e188d87e6`）。
5. **`stored_agent_updated` 不是 wire 事件**，是服务端 `AgentManagerEvent`；客户端只能观察它投影出的
   `agent_update`（`#14306`，`b9b114aef`，修复了旧投影清空 capabilities/modes 的问题）。
6. 0.22.3 真正新增：`unarchiveAgent`、`archiveProviderSubagents`、`listProviderSubagents({includeArchived})`、
   子代理 `archivedAt`、`lastSettledTurnId`、`capabilities.supportsActiveTurnSteering`、需显式 opt-in 的
   `CLIENT_CAPS.providerSubagentArchive`。
7. 0.22.3 Daemon 的 `server_info.features` 已置 `agentConfigApply/providerSwitching/agentMessageQueue/
   unarchiveAgent/providerSubagentArchive/agentActiveTurnBehaviors = true`；旧 Daemon 必须逐项门控。
8. CLI 0.22.3 `daemon status/start/stop/restart/reload --home <path> --json` 输出**裸数据对象**（无信封）；
   错误为 stderr `{"error":{code,message,details?}}` + 退出码 1；`status` 对“stopped”成功退出。

## 1. `@getpaseo/client` 0.22.3 导出总览

### 1.1 包入口

**结论**：`exports` 与 0.20.2 同构，仅新增内部实现文件（`daemon-connection-error`），无新公开子路径。
`./node` 是 Node 低层入口，`./node/lean` 跳过 AOT/Zod 加载，`./internal/*` 官方标注 unsupported implementation details。

`./`、`./node`、`./node/lean`、`./internal/{daemon-client, daemon-client-core, daemon-client-transport-types,
daemon-client-websocket-transport, hosts}`。

**证据**：`/tmp/…/getpaseo-client-0.22.3/package.json`；`dist/node/index.d.ts`；`dist/node/lean.d.ts`。
**迁移影响**：本仓只用根入口与 `./node`；不需要新子路径。

### 1.2 根入口运行时导出

**结论**：只有 5 组运行时导出。**`DaemonClient` 类与 `DaemonConnectionError` 都不从根入口导出**；根入口只导出
`DaemonRpcError`，`DaemonClient` 仅在 `./internal/*` 导出。

```ts
export { DaemonRpcError } from "./daemon-client.js";
export { AgentQueueCollection, ARCHIVE_HEAD_LIMIT, ArchivedAgentHead, ArchivedWorkspaceHead } from "@getpaseo/protocol/sync/resources";
export { SyncRpcError, ... } from "./sync/index.js";
export function createPaseoClient(config: PaseoClientConfig): PaseoClient;
export function createPaseoApi(daemonClient: DaemonClient, scopeOptions?: { signal?: AbortSignal }): PaseoApi;
```

**证据**：`dist/index.d.ts:15-18, 572-576`；`dist/daemon-client-core.d.ts:28-30`（core 里 re-export `DaemonConnectionError`）。
**迁移影响**：`client-adapter.ts` 只用 `DaemonRpcError`，满足契约；要区分连接错误类型，用 `error.code`，不要
`instanceof DaemonConnectionError`（根入口拿不到类）。

### 1.3 `./node` 与 `./node/lean`

**结论**：两者 `createHostClient` 签名一致，差异只在是否加载严格校验。0.22.3 签名没变，但 `HostTransportOptions`
删掉了 `localCredential`。

```ts
type Cfg = Omit<DaemonClientConfig, "url"> & Pick<HostTransportOptions, "webSocketAgent" | "sshEnv">;
export function createHostClient(connection: string, config: Cfg, budget?: HostTransportBudget): DaemonClient;
export function createLeanHostClient(connection: string, config: Cfg, budget?: HostTransportBudget): DaemonClientCore;
export { parseHostTarget, createHostTransportFactory, type HostTransportOptions };
```

**证据**：`dist/node/index.d.ts`；`dist/node/lean.d.ts`；`node/transport.ts:23-30`（`localCredential` 已消失）。
**迁移影响**：`host-pool.ts:240` 的 `legacyLocalCredential` 改法方向正确（`4549ed8`），但仍 TCP-only，未读 `ownerEndpoint`。

### 1.4 `internal/*`（按需使用，官方不保证）
`daemon-client-core`（`DaemonClientCore`、`DaemonConnectionError`、`requireTerminalKeepCapability`）、`daemon-client`
（`DaemonClient`）、`daemon-client-transport-types`（`DaemonTransport`/`DaemonTransportFactory`）、
`daemon-client-websocket-transport`（`createWebSocketTransportFactory`）、`hosts`（`createHostChannelTransport`）。
**证据**：`package.json`；CLI `status.ts:1-4` 从 `internal/daemon-client-core` 导入 `DaemonConnectionError`。

### 1.5 本仓实际用到的 API（0.22.3 精确签名）

```ts
export class DaemonRpcError extends Error {
  readonly requestId: string; readonly requestType?: string; readonly code?: string;
  readonly serverId?: string; readonly userMessage: string;
  constructor(params: { requestId: string; error: string; requestType?: string; code?: string; serverId?: string });
}

// PaseoApi: hosts/terminals/workspaces/projects/agents/providers/config + observeEvents + dispose()
// PaseoAgentHandle: id/status/capabilities/options/controls/archivedAt/timeline/backgroundWork/queue +
//   current()/refresh()/send()/respondToPermission()/setOptions()/commands()/archive()/detach()/subscribe()

export interface PaseoProviderActions {
  listModels(provider, options?: {cwd?; requestId?}): Promise<ListProviderModelsResponseMessage["payload"]>;
  listModes(provider, options?): Promise<ListProviderModesResponseMessage["payload"]>;
  listControls(draftConfig: PaseoProviderControlsInput, options?): Promise<ProviderControlsListResponseMessage["payload"]>;
  /** @deprecated */ listFeatures(draftConfig, options?): Promise<ListProviderFeaturesResponseMessage["payload"]>;
  listAvailable(options?): Promise<ListAvailableProvidersResponse["payload"]>;
  snapshot(options?: {cwd?; requestId?}): Promise<GetProvidersSnapshotResponseMessage["payload"]>;
  waitForReady(options?: {cwd?; timeoutMs?; requestId?}): Promise<GetProvidersSnapshotResponseMessage["payload"]>;
  refresh(options?: {cwd?; providers?; requestId?}): Promise<RefreshProvidersSnapshotResponseMessage["payload"]>;
  diagnostic(provider, options?): Promise<ProviderDiagnosticResponseMessage["payload"]>;
  listUsage(options?): Promise<ProviderUsageListResponseMessage["payload"]>;
  subscribe(handler: (update: PaseoProviderSnapshotUpdate) => void): () => void;
}
```

低层 `DaemonClient`（`host-pool.ts` 持有）实际调用的方法：

```ts
connect(): Promise<void>; close(): Promise<void>; get isConnected(): boolean; getConnectionState(): ConnectionState;
subscribeConnectionStatus(l: (s: ConnectionState) => void): () => void; getLastServerInfoMessage(): ServerInfoStatusPayload | null;
getDaemonStatus(o?: {requestId?; timeout?; signal?}): Promise<DaemonStatusPayload>;
shutdownServer(o?: {requestId?; timeout?; keepTerminals?}): Promise<ShutdownRequestedStatusPayload>;
restartServer(reason?: string, requestId?: string, o?: {timeout?; killTerminals?}): Promise<RestartRequestedStatusPayload>;
reloadDaemonConfig(requestId?: string): Promise<DaemonConfigReloadResponse["payload"]>;
fetchAgent(agentId: string, requestId?: string): Promise<FetchAgentResult | null>;
sendAgentMessage(agentId: string, text: string, o?: SendMessageOptions): Promise<AgentMessageReceipt>;
cancelAgent(agentId: string): Promise<void>;
setAgentModel(agentId: string, modelId: string|null): Promise<void>; setAgentMode(agentId: string, modeId: string): Promise<void>;
setAgentThinkingOption(agentId: string, id: string|null): Promise<void>; setAgentOptions(agentId: string, patch: Record<string, unknown>): Promise<void>;
applyAgentConfig(agentId: string, config: AgentConfigApply, o?: {expectedProvider?; requestId?; timeout?}): Promise<AgentProviderNotice | null>;
switchAgentProvider(agentId: string, o: SwitchAgentProviderOptions): Promise<SwitchAgentProviderResult>;
listProviderSubagents(agentId: string, o?: {includeArchived?; requestId?; timeout?}): Promise<ProviderSubagentListResponseMessage["payload"]>;
archiveProviderSubagents(parentAgentId: string, o?: {subagentIds?: readonly string[]; parentSubagentId?; requestId?; timeout?}): Promise<ProviderSubagentsArchiveResponseMessage["payload"]>;
unarchiveAgent(agentId: string, o?: {requestId?; timeout?}): Promise<void>;
fetchProviderSubagentTimeline(parentAgentId, subagentId, o?: {direction?; cursor?; limit?; requestId?; timeout?}): Promise<ProviderSubagentTimelineResponseMessage["payload"]>;
buildAgentForkContext(agentId: string, o?: {boundaryCursor?; boundaryMessageId?; requestId?; timeout?}): Promise<AgentForkContextResponseMessage["payload"]>;
rewindAgent(agentId: string, messageId: string, mode: "conversation"|"files"|"both", requestId?: string): Promise<void>;
uploadFile(input: FileUploadInput): Promise<FileUploadResult>;
```

**证据**：`dist/index.d.ts:124-195, 310-490, 572-576`；`dist/daemon-client-core.d.ts:224, 530-535, 951, 1048-1065, 1253-1310, 1354-1358, 1577, 1660-1667, 1894`。

### 1.6 0.20.2 → 0.22.3 精确差异（与本仓相关）

| 变更 | 0.20.2 | 0.22.3 | 证据 |
|---|---|---|---|
| 本机凭证 | `DaemonClientConfig.localCredential?: () => string\|undefined\|Promise<…>` | 删除；`legacyLocalCredential?: string` | `git diff v0.20.2 v0.22.3 -- packages/client/src/daemon-client-core.ts` |
| Node 传输 | `HostTransportOptions.localCredential`；Unix 用 `ws+unix://…` + `socketPath` | 删除；`socketPath` + `createConnection` | `node/transport.ts:199-207` |
| 工作区归档 | `archive(requestId?)` | `archive({force?,requestId?})`，返回 `warnings?`；旧重载保留 | `dist/index.d.ts:105-118` |
| 子代理归档 | 无 | `includeArchived`、`archiveProviderSubagents`、`unarchiveAgent`、`archivedAt` | `daemon-client-core.ts:4367-4400, 4891-4930` |
| 结算标识 | 无 | `lastSettledTurnId?: string\|null` | `protocol/messages.ts:1174-1181` |
| 转向能力 | 无 | `AgentCapabilityFlags.supportsActiveTurnSteering?` | `protocol/agent-types.ts:201-216` |
| 连接错误 | 在 core 内定义 | 独立 `daemon-connection-error.ts`，core re-export；根入口不导出 | `dist/daemon-connection-error.d.ts` |
| 默认 client caps | — | 仍不含 `providerSubagentArchive`，需 opt-in | `client/src/connection/index.ts:133-178` |
| 协议包规模 | — | `messages.ts` +6269/−510 行 | `git diff --stat v0.20.2 v0.22.3 -- packages/protocol/src` |

**迁移影响**：`package.json` 升级只改版本；真正破坏点是 `localCredential` 与 TCP 语义（§2），其余是增量能力。

## 2. 私有 Owner IPC：`paseo.pid`、ownerEndpoint 与认证

### 2.1 `paseo.pid` 结构

**结论**：supervisor 写的 JSON（非 JSONL），文件 `0600`，home 目录 `0700`。0.22.3 在旧字段上新增
`ownerEndpoint`、`serverId`、`desktopManaged`、`heartbeat`、`bootId`。

```ts
interface PidLockInfo {
  pid: number;            // supervisor PID（不是 worker）
  startedAt: string; hostname: string; uid: number;
  listen: string | null;  // 主网络监听；worker 未就绪时 null
  ownerEndpoint?: string; // Unix socket 绝对路径 或 \\.\pipe\paseo-owner-<32hex>
  serverId?: string | null; desktopManaged?: boolean; heartbeat?: true; bootId?: string;
}
```

生命周期：启动 `acquirePidLock(home,null,{ownerPid})` 写 `listen:null`+`heartbeat:true`+`desktopManaged` → worker
ready 后 `updatePidLock({listen,serverId,ownerEndpoint?})` → 每 30s 心跳 → worker 退出写回 null → supervisor 退出
`releasePidLock`（仅 `{pid,startedAt}` 匹配时删除）。读取侧要求 PID 存活且同 boot（`bootId` 或 `startedAt`）。

**证据**：`server/src/server/pid-lock.ts:12-27, 295-445`；`scripts/supervisor-entrypoint.ts:15-30, 155-175`；
`private-files.ts:7`（`PRIVATE_FILE_MODE = 0o600`）。
**迁移影响**：本仓新文件 `src/host/paseo/daemon-files.ts` 已按此解析（方向正确）；`target.ts:70-80` 仍只读 `listen`，必须改。

### 2.2 ownerEndpoint 格式与生成

**结论**：Unix 是固定推导路径；Windows 是每次启动随机的命名管道。不要自行推导，直接读 pid 文件里的值。

```text
$XDG_RUNTIME_DIR/paseo/owner-<sha256(resolve(paseoHome))[0..16]>.sock
<tmpdir>/paseo-<uid>/owner-<hash16>.sock                     # XDG 缺失
/tmp/paseo-<uid>/owner-<hash16>.sock                          # 候选路径 UTF-8 字节 > 103 (macOS)
\\.\pipe\paseo-owner-<randomBytes(16).hex>                    # Windows
```

目录 `0700` 且属主为当前 uid；Unix socket `0600`；Windows 管道 `readableAll:false, writableAll:false`，
仅当前用户/Administrators/SYSTEM 可连。

**证据**：`server/src/server/owner-ipc.ts:23-110, 140-230`。
**迁移影响**：自行推导会踩 home 哈希、XDG、路径长度回退、Windows 随机管道四类差异——只读 pid 文件。

### 2.3 pre-IPC supervisor 兼容记录

**结论**：0.22 worker 被旧 supervisor（≤v0.21.6）拉起时会额外写 `<home>/worker-owner-endpoint.json`，因为旧
supervisor 丢弃 `paseo:ready.ownerEndpoint`。读取侧仅在 pid 文件有 `listen`、无 `ownerEndpoint`、`serverId`
匹配、记录 `{pid,supervisorPid,serverId}` 与 pid 文件一致且 worker 仍运行时才采用。

`WorkerOwnerEndpointRecord = {pid, supervisorPid, serverId, ownerEndpoint, startedAt, bootId?}`。

**证据**：`server/src/server/worker-owner-endpoint.ts:7-125`；`daemon-worker.ts:395-425`。
**迁移影响**：探测优先级 `pid.ownerEndpoint` → worker 记录 → `listen`；`daemon-files.ts:210-240` 已实现。

### 2.4 直连 ownerEndpoint

**结论**：把 `ownerEndpoint` 原样传给 `createHostClient`/`createLeanHostClient` 即可；`parseHostTarget` 支持
`unix://`、`pipe://`、裸绝对路径与 `\\.\pipe\…`。owner 连接在 WS upgrade 时被识别，**无需任何凭证**。

```ts
const client = createHostClient(endpoint, {   // endpoint 可直接是 unix 路径或 \\.\pipe\…
  clientId: `aaid-${process.pid}-${hostId}`, clientType: "cli", appVersion: "all-agents-in-dsh",
  connectTimeoutMs: 15_000, reconnect: { enabled: true, baseDelayMs: 1_000, maxDelayMs: 30_000 },
  capabilities: { provider_subagent_archive: true }, // 不传 password / legacyLocalCredential
});
// 0.22.3 传输：new WebSocket(socketPath ? "ws://localhost/ws" : url, protocols,
//   { headers, ...(socketPath ? { createConnection: () => net.connect(socketPath) } : {}), maxPayload: 100*1024*1024 })
```

**证据**：`protocol/src/host-target.ts:53-110`；`client/src/node/transport.ts:186-230`；`websocket-server.ts:1539, 1573`。
**迁移影响**：`target.ts` 新增 `resolveDialTarget(home, configured)`：优先 `ownerEndpoint`（记录来源），否则
`listen`；`host-pool` 默认本机走 owner，只有用户显式 `daemonUrl`/远端才 TCP。

### 2.5 TCP `127.0.0.1:6767` 对 local-credential 的行为

**结论**：**0.22.3 Daemon 在 TCP 上永不接受 local-credential**。

- 有密码：hello `auth.kind:"localCredential"` → `incorrect_password`；无 bearer 的 upgrade 直接 close `4401`
  （`Incorrect password`）。
- 无密码：连接被准入为 `unprotected`，`server_info.localCredentialAuth=false`；token 不校验、也不授予 owner 信任。
- `requireBearer` 仅对 `isOwnerSocket(req.socket)` 跳过；本地 credential 文件已不再被服务端读取
  （`server/src/server/local-credential.ts` 已删除）。

**证据**：`session-admission-auth.ts:11-58`；`websocket-server.ts:1553-1600`；`auth.ts:150-160`；
`websocket-server.relay-reconnect.test.ts:607-660`。
**迁移影响**：旧“读 local-credential 连 TCP”在 0.22.3 有密码时 `AUTH_FAILED`，无密码时虽能连但被当远端信任域
（`trustScope: "remote"`），本地特权仍受限。必须改 owner；token 只留给 `pid` 无 `ownerEndpoint` 的旧 Daemon。

### 2.6 旧 0.20.x Daemon 的兼容回退（照抄 CLI COMPAT）

**结论**：`COMPAT(ownerIpc)`（2027-06-15 前有效）是唯一权威逻辑：

1. `readDaemonInstance(home)`；有 `ownerEndpoint` → 直接用。
2. 无 `ownerEndpoint` 但有 `listen` → pre-IPC：
   - 目标须与 `pid.listen` 归一化相等（`tcp://`/`unix://`/`pipe://`/裸端口/`ws://` 全部归一，含 IPv6）；
   - 无用户密码时读 `<home>/local-credential`，匹配 `^[A-Za-z0-9_-]{43}$` 才作 `legacyLocalCredential`；
   - **owner socket 失败绝不降级重试 TCP**。
3. 连接后比较 `getLastServerInfoMessage()?.version` 与 CLI 版本，提示升级。
4. pid 文件缺失但配置有 `listen`：只对显式远端目标拨 TCP；本机默认目标报 `DAEMON_NOT_RUNNING`。

**证据**：`cli/src/utils/client.ts:139-260`；`server/src/server/daemon-files.ts:33-43`；`daemon-instance.ts:150-180`。
**迁移影响**：`target.ts:readLocalCredential` 必须改成“`ownerEndpoint` 缺失时才调用”，并新增
`OWNER_IPC_UNAVAILABLE` 错误码。

### 2.7 远端 ws/wss 与 token

**结论**：远端仍 WebSocket，认证可叠加：

1. URL 密码 `ws://host:port/ws?password=<urlencoded>`（`parseHostTarget` 取出并删 query）；
2. HTTP Bearer `Authorization: Bearer <password>`，也接受 `sec-websocket-protocol: paseo.bearer.<token>`；
3. `hello.auth`：`{kind:"password",password}` / `{kind:"plugin",pluginId?,payload?}`；`localCredential` 仅为旧协议保留解析，网络侧不再接受（§2.5）；
4. pairing offer / 设备密钥：`relay://…#connect=<offer>`、`https://…/pair#…`；`hello.device`/`hello.proof`；
5. TLS：`wss://` 或 `tcp://` + `ssl`（`parseConnectionUri.useTls`）。

**证据**：`host-target.ts:112-180`；`cli/src/utils/client.ts:225-260`；`daemon-client-core.ts:499-523`。
**迁移影响**：保留 `daemonPasswordEnv`/`AAID_PASEO_TOKEN`/credentials 注入；owner 路径跳过所有密码，避免把密码
发给本地 IPC；`wss` 证书错误单独归类，不吞成 `AUTH_FAILED`。

### 2.8 错误码、心跳与断连

- RPC：`DaemonRpcError{requestId, requestType?, code?, serverId?, userMessage}`；`message` 拼 `"<error> requestType=… code=…"`。
- 连接：`DaemonConnectionError`，`code ∈ {DAEMON_CONNECTION_LOST, DAEMON_REQUEST_TIMEOUT, DAEMON_IDENTITY_MISMATCH}`
  （d.ts 只列前两者，源码含第三者），带 `serverId?`、`outcome?:"unknown"`。
- hello 拒绝：`hello.rejected{reason,accepts?,message?,action?}`；CLI 映射 `Password required→AUTH_REQUIRED`、
  `Incorrect password→AUTH_FAILED`、`Authentication required`/`Device credential rejected→PAIRING_REQUIRED`、
  `Invalid invite`/`Invite expired→INVITE_REJECTED`、`Account revoked→ACCOUNT_REVOKED`。
- WS close：认证失败 `4401`；限流 `1013`（`Too many password attempts`）；网络断开 `1006`；服务端 `1001`/`1011`。
- 心跳：`livenessHeartbeat` 默认 `true`，每 10s `ping`，漏答即重连；`client_heartbeat` 只是通知活跃度。
- 重连：`reconnect{enabled,baseDelayMs,maxDelayMs}` 默认 1s→30s 退避；`syncBackoff` 独立；连接状态
  `idle|connecting|connected|disconnected|disposed`。
- 断连时 pending 请求以 `DaemonRpcError`/`DaemonConnectionError` 拒绝；`outcome:"unknown"` 表示可能已执行，
  不要自动重放有副作用的 RPC。

**证据**：`dist/daemon-connection-error.d.ts`；`daemon-client-core.ts:1523-1548`；`messages.ts:9805-9812`；
`websocket-server.ts:265-266`；`cli/src/utils/client.ts:70-100`。
**迁移影响**：`host-pool.onSocketStatus` 需按 `reason`/`code` 分类写 `lastError`，不要统一归为 `DAEMON_UNREACHABLE`；
stop/restart 要区分“断连导致未确认”与“RPC 明确失败”。

## 3. 协议方法集

> namespace 风格（`agent.provider.switch.request` 等）payload 在顶层；旧风格 `*_request` 的 response 套 `payload`。
> 插件优先用客户端方法，别自己拼 wire。

### 3.1 Provider catalog

| wire type | 请求 | 返回 | 客户端 |
|---|---|---|---|
| `get_providers_snapshot_request` | `cwd?, ifNoneMatch?, knownHashes[]` | `{cwd?, entries, compactSnapshot?, snapshotHash?, fetchedAt?, notModified?, generatedAt}` | `providers.snapshot/waitForReady` |
| `refresh_providers_snapshot_request` | `cwd?, providers?[]` | `{entries, …}` | `providers.refresh` |
| `list_provider_models_request` | `provider, cwd?` | `{provider, models?: AgentModelDefinition[], error?, fetchedAt}` | `providers.listModels` |
| `list_provider_modes_request` | `provider, cwd?` | `{provider, modes?: AgentMode[], error?, fetchedAt}` | `providers.listModes` |
| `provider.controls.list.request` | `draftConfig{provider,model?,cwd?,modeId?,thinkingOptionId?,providerOptions?,featureValues?}` | `{provider, controls?, options?, error?, fetchedAt}` | `providers.listControls` |
| `list_provider_features_request`（deprecated） | 同上 | `{provider, features?, …}` | `providers.listFeatures` |
| `list_available_providers_request` | — | `{providers:{provider,available,error?}[], …}` | `providers.listAvailable` |
| `provider_diagnostic_request` | `provider` | `ProviderDiagnosticResponseMessage["payload"]` | `providers.diagnostic` |
| `provider.usage.list.request` | — | `{requestId, fetchedAt, providers: ProviderUsage[]}` | `providers.listUsage` |
| `providers_snapshot_update`（事件） | 推送 | `{subscriptionId?, cwd?, entries, compactSnapshot?, snapshotHash?}` | `providers.subscribe` |

`ProviderSnapshotEntry = {provider, status, enabled?, models?, modes?, label?, iconSvg?, …}`；`AgentModelDefinition =
{provider, id, label, aliases?, isDefault?, contextWindowMaxTokens?, thinkingOptions?, …}`；`AgentOptionControl` 只描述
控件，值在 `AgentSnapshotPayload.options`。

**证据**：`protocol/src/messages.ts:566-620, 2278-2320, 7814-7900, 8074-8135`；`client/src/index.ts:490-536`。
**迁移影响**：`catalog.ts`/`model.ts` 的归一化保留；0.22.3 新字段（steering/archivedAt）在 `model.ts` 补可选。

### 3.2 创建 Agent

```ts
type CreateAgentRequest = {
  type: "create_agent_request"; idempotencyKey?: string; config: AgentSessionConfig;
  env?; workspaceId?; callerAgentId?; worktreeName?; initialPrompt?; clientMessageId?; outputSchema?;
  images?: ImageAttachment[]; attachments?: AgentAttachments;
  git?: GitSetupOptions;
  worktree?: {mode:"branch-off";newBranch:string;base?:string} | {mode:"checkout-branch";branch:string} | {mode:"checkout-pr";prNumber:number};
  autoArchive?: boolean; internal?: boolean /* 旧字段，仍解析 */; background?: boolean;
  labels?: Record<string,string>; metadata?: EntityMetadata;
};
```

`api.agents.create({config:{provider,model?,modeId?,thinkingOptionId?,cwd}})` → `PaseoAgentHandle`；
`waitForFinish()` → `WaitForFinishResult`。响应 `create_agent_response{agent: AgentSnapshotPayload}`。

**证据**：`messages.ts:2200-2270`；`client/src/index.ts:213-241`。
**迁移影响**：`client-adapter.ts:184-196` 已用高层 create；0.22.3 新增 `labels/metadata/background` 透传，AAID
用不到但不要丢 `options`/`modeId`。

### 3.3 发送 / steer / queue / interrupt

```ts
type SendMessageOptions = {
  messageId?; images?: {data,mimeType}[]; attachments?; sessionMode?;
  activeTurnBehavior?: "interrupt"|"steer"|"queue"; // 非 agent 默认 interrupt；agent 默认 queue
  sourceAgentId?; sourceAgentServerId?;
};
type SendAgentMessageResponse = {requestId; agentId; accepted: boolean; deliveryStatus?:"queued";
  messageId?; activeTurnBehavior?:"interrupt"|"steer"|"queue"; guidance?; error: string|null};
{ type: "cancel_agent_request", agentId, requestId? } → cancel_agent_response
```

**证据**：`messages.ts:1651-1665, 1830-1845, 2401-2404, 6481-6500`；`daemon-client-core.ts:5184-5244`。
**迁移影响**：`turn-driver.ts:264` 固定 `queue`、`forward()` 传 `steer|queue`（533-541）。0.22.3 要求：`steer` 前
检查 `supportsActiveTurnSteering`（§4.5）；`queue` 按 `features.agentMessageQueue` 门控；`guidance` 回传 UI。

### 3.4 消息 / 时间线事件

| 方法 | 说明 |
|---|---|
| `fetch_agent_timeline_request` | `{direction:"tail"\|"before"\|"after", cursor?, limit?, timeout?}` → `{rows, startCursor?, endCursor?, reset, staleCursor, gap, window{minSeq,maxSeq,nextSeq}, hasOlder, hasNewer, epoch}` |
| `agent.timeline.set_subscription.request` | 订阅/取消一组 agent `{agentIds, cursors?}`；推送 `agent_stream` |
| `agent.timeline.set_subscription.response` | `{requestId, agentIds, …}` |
| `fetch_agent_history_request` | 旧整段历史，仍可用；`agent_update` 为单 agent 快照变更事件 |
| `agent.provider_subagents.update` | `kind: upsert\|timeline\|remove` |
| `agent.background_work.update` | 整表替换 `items` |
| `providers_snapshot_update` | 见 §3.1 |

`AgentSnapshotPayload` 关键字段：`id, provider, cwd, workspaceId?, model, options?, controls?, thinkingOptionId?,
status, backgroundWork?, waitingOn?, activeTurn?, lastSettledTurnId?, capabilities, currentModeId, availableModes,
pendingPermissions, runtimeInfo?, lastUsage?, sessionMetrics?, lastError?, title, labels, metadata?, archivedAt?`。

**证据**：`messages.ts:1138-1200, 2575-2600, 6038, 6152-6300`；`daemon-client-core.d.ts:1253-1308`。
**迁移影响**：`normalizer.ts:150` 只取 `currentModeId/thinkingOptionId/archivedAt`，需补 `lastSettledTurnId`、
`supportsActiveTurnSteering`；`stream-emitter` 用 `lastSettledTurnId` 做回合结束去重。

### 3.5 Tool calls

时间线 item：`{kind:"tool_call", callId, name, status:"running"|"completed"|"failed"|"canceled", detail,
mcp?:{server,tool}, metadata?}`；`detail` 判别联合 `shell/read/edit/write/search/fetch/worktree_setup/subagent/
plain_text/plan/unknown`。0.22.3 的 `subagent` detail 带 `subagentId/parentId`；协议无破坏性改名。

**证据**：`messages.ts:903-940`；`protocol/src/agent-types.ts`（`ToolCallDetail`）；`normalizer.ts:50-56`。
**迁移影响**：`tool-mapper.ts` 保留未知 kind 的降级；`ToolCallId` import 已由 `4549ed8` 修。

### 3.6 Permission / question

```ts
type AgentPermissionRequest = {
  id: string; provider: string; name: string; mcp?: {server,tool};
  kind: "tool"|"plan"|"question"|"mode"|"other"; title?; description?; input?; detail?; suggestions?;
  actions?: {id; label; behavior:"allow"|"deny"; variant?:"primary"|"secondary"|"danger";
             intent?:"implement"|"implement_resume"|"dismiss"}[];
  metadata?;
};
type AgentPermissionResponse =
  | { behavior:"allow"; selectedActionId?; updatedInput?; updatedPermissions? }
  | { behavior:"deny"; selectedActionId?; message?; interrupt? };
```

出站 `agent_permission_request{agentId, request}`、`agent_permission_resolved{agentId, requestId, resolution}`；
入站 `agent_permission_response{agentId, requestId, response}`；快照 `pendingPermissions[]` 可恢复 UI。

**证据**：`agent-types.ts:556-610`；`messages.ts:721-743, 1120-1190, 2994`。
**迁移影响**：`interaction-bridge.ask()` 兼容；`4549ed8` 已修 `remember`（`interaction-bridge.ts:188-200`）。
`pendingPermissions` 可能含 `kind:"question"` 的 provider 原生提问，路由不要只认 `tool`。

### 3.7 mode / model / thinking / options

```ts
{ type:"set_agent_model_request", agentId, modelId: string|null, expectedProvider?, requestId }
{ type:"set_agent_mode_request", agentId, modeId: string, expectedProvider?, requestId }
{ type:"set_agent_thinking_request", agentId, thinkingOptionId: string|null, requestId }
{ type:"set_agent_feature_request", agentId, featureId, value, requestId }   // 旧 featureValues
{ type:"agent.config.apply.request", agentId, config: AgentConfigApply, expectedProvider?, requestId }
type AgentConfigApply = {
  modelId?: string|null; modeId?: string; thinkingOptionId?: string|null;
  featureValues?: Record<string,unknown>; options?: Record<string,unknown>; // 顶层替换，null 删除
};
```

响应 `AgentActionResponsePayload{requestId, agentId, accepted, error?}`；`agent.config.apply.response` 另带
`notice?: AgentProviderNotice`。四个单字段 RPC 仍保留给单控件编辑。

**证据**：`messages.ts:2610-2685`；`daemon-client-core.ts:5407-5620`。
**迁移影响**：`aaid-service.ts:598-616` 仍分立 setter，`modeId===null` 直接拒绝（:611）。应合并为一次
`applyConfig`；`modelId/thinkingOptionId:null` 合法，`modeId:null` 仍非法（schema `string.optional()`），错误码
改 `BadRequest` 并说明“mode 只能切到 provider 默认”。

### 3.8 queue withdraw / promote

```ts
{ type:"agent.queue.list.request", agentId } → {agentId, held, items, error}
{ type:"agent.queue.withdraw.request", agentId, messageId } → {withdrawn: boolean, item?, reason?, error}
{ type:"agent.queue.promote.request", agentId, messageId, activeTurnBehavior } → {promoted, dispatchedIds?, reason?, error}
```

0.22.3：`promote` 客户端超时改为 `SEND_AGENT_MESSAGE_TIMEOUT_MS`；`promoted:true` 时返回批量 `dispatchedIds`。

**证据**：`messages.ts:6197-6232`；`daemon-client-core.d.ts:361-383`；`git diff v0.20.2 v0.22.3` 的 promote hunk。
**迁移影响**：`client-adapter.ts:329-338` 已封装；需处理 `reason` 与 `dispatchedIds`，UI 提示“已派发不可撤回”。

### 3.9 Background tasks

```ts
{ type:"agent.background_work.list.request", agentId } → {requestId, agentId, items, error}
{ type:"agent.background_work.stop.request", agentId, itemId } → {requestId, agentId, itemId, error}
{ type:"agent.background_work.update", payload:{ subscriptionId?, agentId, items } }        // 事件
AgentBackgroundWorkItem = {id, kind: "shell"|"monitor"|string, description: string|null, command?, startedAt, canStop?, stopToken?}
```

**证据**：`messages.ts:6152-6195`。**迁移影响**：`client-adapter.background()` 已存在；UI 对未知 `kind` 显示 "other"。

### 3.10 Commands

```ts
{ type:"list_commands_request", agentId, draftConfig? } → {agentId, commands: AgentSlashCommand[], error, requestId}
AgentSlashCommand = {name, description, argumentHint, kind: "command"|"skill"}
```

**证据**：`messages.ts:3810-3830, 8250-8258`；`client/src/index.ts:268-271`。**迁移影响**：`client-adapter.commands`
已封装；模型切换后重新拉命令时要带 `draftConfig.providerOptions`，否则拿到旧模型的命令集。

### 3.11 Subagents：列表 / 更新 / 归档 / unarchive / detach

```ts
listProviderSubagents(agentId, { includeArchived? }) → {parentAgentId, subagents: ProviderSubagentDescriptor[], error}
archiveProviderSubagents(parentAgentId, { subagentIds?, parentSubagentId? })
  → {parentAgentId, archived: {subagentId, archivedAt}[], skippedIds: string[], error}
unarchiveAgent(agentId) → void
fetchProviderSubagentTimeline(parentAgentId, subagentId, {direction?, cursor?, limit?})
  → {parentAgentId, subagentId, provider, epoch, reset, staleCursor, gap, window, hasOlder, descriptor?, rows, error}
agent.provider_subagents.update:
  | {kind:"upsert", subagent} | {kind:"timeline", …, item, timestamp, seq, epoch} | {kind:"remove", parentAgentId, subagentId}
archive_agent_request{agentId} → {archivedAt}; agent.detach.request{agentId} → {accepted}
ProviderSubagentDescriptor = {id, parentAgentId, parentSubagentId?, provider, title, description, status,
  createdAt, updatedAt, toolCallId, cwd?, subtitle?, archivedAt?}
```

门控：客户端须 advertise `CLIENT_CAPS.providerSubagentArchive`，否则 Daemon 把 `upsert(archivedAt!=null)` 改写成
`remove`（`session.ts:2705-2720`）；`archiveProviderSubagents` 检查 `features.providerSubagentArchive`（不满足抛
"Update the host to archive provider subagents."）；`unarchiveAgent` 检查 `features.unarchiveAgent`。
不传 `subagentIds` 归档全部；运行中的子代理会被跳过并出现在 `skippedIds`。

**证据**：`messages.ts:6090-6160, 6196-6300, 1300-1310`；`daemon-client-core.ts:4367-4400, 4891-4930`；
`session.ts:2692-2725`；`websocket-server.ts:3941-3943`。
**迁移影响**：`subagent-mirror.ts` 需把 `archivedAt` 贯通到 DSH 子会话（隐藏/只读，不删除），归档时调用
`archiveProviderSubagents`（批量）或 `handle.archive()`（整 agent）；不要只在前端隐藏。

### 3.12 Fork context / Rewind / uploadFile

```ts
{ type:"agent.fork_context.request", agentId, boundaryCursor?, boundaryMessageId? }
  → {requestId, agentId, attachment: TextAttachment|null, itemCount, boundaryMessageId, boundaryCursor?, error}
{ type:"agent.rewind.request", agentId, messageId, mode: "conversation"|"files"|"both" }
  → {requestId, agentId, ok: boolean, error: string|null}
{ type:"file.upload.request", fileName, mimeType, size, modifiedAt } → {file: UploadedFileAttachment|null, error}
// 随后二进制 chunks；UploadedFileAttachment = {id, fileName, mimeType, size, modifiedAt, path, …}
```

**证据**：`messages.ts:2582-2590, 2700-2715, 3767-3774, 6336-6347, 7805-7812`；`daemon-client-core.ts:4741-4780`。
**迁移影响**：`client-adapter.buildForkContext/rewind/uploadFile` 已封装；0.22.3 的 `#13893` 增加畸形帧/大小边界
防护，超限报 RPC 错误而非断连，UI 需区分。

### 3.13 Provider switch（无 handoff accept/decline）

```ts
switchAgentProvider(agentId, {
  provider: string; model?: string|null; modeId?: string|null; thinkingOptionId?: string|null;
  providerOptions?: Record<string,unknown>; text: string; messageId?: string;
  images?: {data,mimeType}[]; attachments?; activeTurnBehavior?: "queue";
}) → {agent?: AgentSnapshotPayload; deliveryStatus?: "queued"}
// 失败抛 AgentProviderSwitchError（带 agent 快照，便于回滚 UI）
```

wire：`agent.provider.switch.request/response`。**0.22.3 没有 handoff accept/decline RPC**：`buildProviderSwitchHandoff()`
在服务端生成摘要，`prependHandoffAttachment()` 把摘要附到新 provider 首条消息；运行中切换先结算/排队旧回合。
客户端“接受/拒绝”是产品确认（本仓用 `RiskConfirmation`），不是协议方法。

**证据**：`messages.ts:2717-2745, 6481-6498`；`daemon-client-core.ts:5241-5335`；`agent-manager.ts:3663-3675,
3845-3916`；`websocket-server.ts:3801-3802`。
**迁移影响**：`client-adapter.switchProvider`（408-420）已封装，但缺 `features.providerSwitching` 门控、失败回滚
（用错误里的 `agent` 恢复 UI）与运行中 `activeTurnBehavior:"queue"` 分支。

### 3.14 usage / sessionMetrics / 账户额度

- `sessionMetrics?: AgentMetric[]`（provider 自格式化行 `{label,value,tone?}`）。
- `lastUsage?: AgentUsage{inputTokens?,cachedInputTokens?,outputTokens?,totalCostUsd?,contextWindowMaxTokens?,contextWindowUsedTokens?}`。
- 上下文窗口百分比不自行计算：模型定义给 `contextWindowMaxTokens`，占用用 `lastUsage`/`sessionMetrics` 展示。
- 会话级报告：`usage.list_reports.request` → response + `usage.list_reports.update`；`status.usage_report_changed`。
- **没有独立 accountLimits RPC**：额度在 `ProviderUsage.windows[]`（`usedPct/remainingPct/resetsAt/durationSeconds/
  runsOutAt/shortfallPct/tone`）与 `balances[]`（`used/remaining/limit/unit:"usd"|"credits"|"requests"|"tokens"`）。

**证据**：`messages.ts:1138-1200, 8074-8135, 8149-8240`；`client/src/index.ts:490-536`。
**迁移影响**：`stream-emitter.ts:21` 已用 `AgentUsage`；`context-meter.tsx` 合并 `sessionMetrics` + `lastUsage`，
拉取失败降级“未知”。

## 4. 新能力逐条

### 4.1 `applyAgentConfig`

```ts
applyAgentConfig(agentId, config: AgentConfigApply, options?: {expectedProvider?; requestId?; timeout?})
  : Promise<AgentProviderNotice | null>
```

顶层 key 替换、`null` 删除；`modelId/thinkingOptionId` 可 null，`modeId` 不可 null；`expectedProvider` 防止跨 provider
误写。**迁移**：`client-adapter.ts:308-313` 已封装；`aaid-service.ts:598-616` 应合并 setter；**不是 0.22.3 新 API**
（0.20.2 已有），0.22.3 新意是服务端 asleep agent 原子应用（`#14341`）。极老 Daemon 才需回退四个 setter。

**证据**：`messages.ts:2655-2685`；`daemon-client-core.ts:5582-5620`；`v0.20.2:daemon-client-core.ts:5179`。

### 4.2 `stored_agent_updated`

服务端 `AgentManagerEvent`（`agent_state` / `stored_agent_updated` / `agent_removed` / `provider_subagent`），
`session.handleStoredAgentUpdated` → `agentUpdates.forwardStoredAgent` → wire `agent_update`；Hub 侧投影为执行快照。
**迁移**：不能订阅内部事件，改订 `api.agents.subscribe` 或 `handle.subscribe()`；`applyAgentConfig` 后主动 `refresh()`；
0.20.2 的合成 `agent_state` 会清空 modes/rewind 能力（`#14306` 修复），UI 不应假设 `agent_update` 必带回合事件。

**证据**：`agent-manager.ts:595-610, 4850`；`session.ts:2811-2813, 2926-2940`；`hub/daemon-executions.ts:295-315`。

### 4.3 子代理归档三件套

`archiveProviderSubagents`（批量、可限定 `parentSubagentId`）、`unarchiveAgent`（只恢复整 agent，与子代理归档不同路径）、
`archivedAt`（descriptor 字段）。**迁移**：`subagent-mirror.ts:167` 目前只有 `dispose()`；需加归档调用并映射状态；
创建客户端时传 `CLIENT_CAPS.providerSubagentArchive`（`createPaseoApi` 不自动加，`createPaseoClient` 只加
`workspaceArchiveWarnings`）；DSH 镜像子会话归档 ≠ Paseo provider 子代理归档，两者都要调。

**证据**：`daemon-client-core.ts:4367-4400, 4891-4930`；`session.ts:2705-2720`；`connection/index.ts:160-178`。

### 4.4 `lastSettledTurnId`

`lastSettledTurnId?: string | null`；opaque，最近结算 turn；无 id 时 synthetic；`null` 无记录，缺字段旧 Daemon。
**迁移**：`normalizer` 补字段；`turn-driver`/`stream-emitter` 记录并忽略同 id 重复 `agent_update`；只做去重，不排序。

**证据**：`messages.ts:1174-1181`；`5b6aa4523`（#14269）。

### 4.5 `capabilities.supportsActiveTurnSteering`

正确字段是 `supportsActiveTurnSteering?: boolean`（不是 `capabilities.steering`），服务端按 `sessionCanSteer`
投影，`AgentCapabilityFlagsSchema` 用 `.catchall(z.boolean())`。

```ts
if (agent.capabilities?.supportsActiveTurnSteering === true) await handle.send(text, { activeTurnBehavior: "steer" });
else await handle.send(text, { activeTurnBehavior: "queue" });
```

**迁移**：`turn-driver.forward()`（533-541）现在不门控直接发 `steer`；0.22.3 对不支持的 provider 会“取消并替换回合”，
用户丢失当前回合。必须门控，且仅在 `features.agentActiveTurnBehaviors` 时传 `steer`。

**证据**：`agent-types.ts:201-216`；`agent-projections.ts:117-128, 565-575`；`3d06992f5`（#13058）。

### 4.6 `CLIENT_CAPS.providerSubagentArchive`

```ts
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
const client = createHostClient(endpoint, { ..., capabilities: { [CLIENT_CAPS.providerSubagentArchive]: true } });
```

不在 `DEFAULT_CLIENT_CAPABILITIES`（同 `workspaceArchiveWarnings`/`projectlessWorkspaces`/`deviceAuth` 均 opt-in）；
不开则服务端把归档 upsert 投影成 `remove`，客户端误以为子代理消失；该 cap 不授予归档权限（那是 feature 的事）。

**证据**：`protocol/src/client-capabilities.ts:39`；`connection/index.ts:133-178`；`session.ts:2705-2720`。

### 4.7 0.22.3 `server_info.features` 实际值

`agentConfigApply/providerSwitching/providerSubagentArchive/unarchiveAgent/agentMessageQueue/nonAgentMessageQueue/
agentActiveTurnBehaviors/providerSubagents/workspaceArchiveWarnings/projectlessWorkspaces = true`（`websocket-server.ts:3801,
3925, 3941-3943`）。客户端里的 `COMPAT(... v0.23.0 ...)` 是移除门控的时间点，不代表 0.22.3 不发布。旧 Daemon 逐项门控。

### 4.8 对 plan 文本的勘误

| plan 表述 | 实际 | 处置 |
|---|---|---|
| 新能力 `applyAgentConfig` | 0.20.2 已有；null 语义一致 | 迁移调用，但不写“0.20.2 不支持” |
| `stored_agent_updated` 事件 | 内部事件，wire 是 `agent_update` | 订 `agent_update`/`handle.subscribe` |
| `capabilities.steering` | 字段名 `supportsActiveTurnSteering` | 用精确名 |
| provider switch handoff/accept/decline | 无 accept/decline RPC；handoff 服务端自动摘要+附件 | UI 确认即可 |
| `archiveProviderSubagents` 新增 | 是；cap + feature 双门控 | 见 §4.3/4.6 |
| `lastSettledTurnId` 结算 | 是；opaque/synthetic | 只去重 |

## 5. CLI 0.22.3

### 5.1 命令面与通用选项

```text
paseo daemon start|run [--home <path>] [--timeout <s>] [--json]
paseo daemon status  [--home <path> | --host <host>] [--json]
paseo daemon stop    [--home <path> | --host <host>] [--timeout <s>] [--force] [--keep-terminals] [--kill-timeout <s>] [--json]
paseo daemon restart [--home <path> | --host <host>] [--timeout <s>] [--kill-terminals] [--json]
paseo daemon reload|set-password|config [--home <path> | --host <host>] [--json]
```

全局：`-o/--format table|json|yaml`、`--json`、`-q/--quiet`、`--no-headers`、`--no-color`、`--host`、`--home`。
本地命令（`start/run/set-password/config`）只接受 `--home`，给 `--host` 报 `LOCAL_OPERATION`；`--home`+`--host`
同给报 `TARGET_AMBIGUOUS`。

**证据**：`commands/daemon/index.ts:8-80`；`utils/command-options.ts:10-30, 170-220`。

### 5.2 `daemon status`

参数：`--home`（本地，连接超时 1500ms）或 `--host`（远端，15s；socket/pairing offer 90s），`--json`。JSON 是**裸对象**：

```jsonc
{ "home": "/home/me/.paseo", "pid": 12345, "startedAt": "…", "listen": "127.0.0.1:6767|null",
  "ownerEndpoint": "/run/user/1000/paseo/owner-xxxx.sock", "serverId": "srv_xxx", "hostname": "host",
  "configuredListen": "127.0.0.1:6767", "localDaemon": "stopped|running|not_ready", "desktopManaged": false,
  "logPath": "/home/me/.paseo/daemon.log", // + daemonVersion/workerPid/providers/relay/tailscale/terminals…
  "connectedDaemon": "reachable|unreachable|auth_required|auth_failed|not_probed", "note": "…" }
```

`--host` 无 `localStatus` 字段，连接失败抛错（退出码 1）而非返回 `unreachable`；实例目标 pid 缺失/未 ready 时
`connectedDaemon:"not_probed"`，命令成功退出 0。人类输出 `key: value`，对象值 `JSON.stringify`。

**证据**：`commands/daemon/status.ts:30-180`；`utils/client.ts:35-55`；`output/json.ts:5-30`。

### 5.3 `daemon start`

`--home`（否则 `Start requires a local home`）、`--timeout`（默认 600s）。spawn supervisor-entrypoint 后轮询 pid 文件
直到 `listen` 出现。JSON：`{action:"started"|"already_running", home, pid, listen, logPath}`。已运行 → `already_running`；
超时 → `DAEMON_NOT_READY`；进程退出 → `DAEMON_START_FAILED`（含日志尾 30 行）；`--timeout` 非正 → `INVALID_TIMEOUT`；
旧 flag（`--port/--listen/--relay/--web-ui/--foreground`）→ `REMOVED_LAUNCH_OPTION`。

**证据**：`commands/daemon/start.ts:1-50`；`commands/daemon/local-daemon.ts:35-140`；`daemon-instance.ts:230-330`。

### 5.4 `daemon stop`

`--timeout`（默认 15）、`--force`、`--keep-terminals`、`--kill-timeout`（默认 3）。`--keep-terminals` 走 RPC
`shutdownServer({keepTerminals:true})`（需 `features.terminalsSurviveRestart`）；否则 SIGTERM supervisor；
Windows 优先 RPC，失败且 `--force` 才 `SIGKILL`。`--force` 不能与 `--keep-terminals` 同用、不能用于 `--host`。JSON：
`{action:"stopped"|"not_running", pid, forced, usedLifecycleRpc, home}`；`--host` 时 `{action:"shutdown_requested", host}`。
错误码 `STOP_NOT_CONFIRMED/DAEMON_REPLACED/STOP_NO_GRACEFUL_CHANNEL/INVALID_OPTIONS`。

**证据**：`commands/daemon/stop.ts:1-120`；`daemon-instance.ts:125-225`；`websocket-server.ts:3690-3720`。

### 5.5 `daemon restart`

`--timeout`（默认 600）、`--kill-terminals`。读实例 → 连接 → 记旧 `workerPid` → `restartServer("cli_restart", …,
{killTerminals})` → 轮询重连，要求同 `serverId`、`getDaemonStatus().pid` 变化、supervisor `{pid,startedAt}` 不变、
（`--kill-terminals` 时）终端清理确认。JSON：`{action:"restarted", target, supervisorPid, previousWorkerPid, workerPid,
acknowledged}`；超时 → `RESTART_NOT_CONFIRMED`。只重启 worker，不重读配置（重载用 `reload`）。

**证据**：`commands/daemon/restart.ts:1-140`；`server/scripts/supervisor.ts`；`daemon-instance.ts:120-180`。

### 5.6 `daemon reload`

连接后 `client.reloadDaemonConfig()`，返回 `{restartCommand, appliedPaths, restartRequiredPaths, overrideControlledPaths}`。

**证据**：`commands/daemon/reload.ts:1-80`；`messages.ts` 的 `DaemonConfigReloadResponse`。

### 5.7 退出码与错误 JSON

成功 `0`（或命令显式 `process.exitCode`）；任意抛出错误 → stderr（`--json` 时 `{"error":{code,message,details?}}`），
退出码 `1`；普通 `Error` 给 `code:"UNKNOWN_ERROR"`、`details:error.stack`（**不要原样展示**）。Commander 解析错误同样 1。

**证据**：`run.ts:53-76`；`output/render-async.ts:21-39, 90-113`；`output/types.ts:74-82`。

### 5.8 日志

默认 `<paseoHome>/daemon.log`；`config.json` 的 `log.file.path` 可覆盖（相对路径按 home 解析）；supervisor 启动失败也写
同一文件。轮转默认 `10m` × 3，`PASEO_LOG_ROTATE_SIZE`/`PASEO_LOG_ROTATE_COUNT` 或 `config.log.file.rotate.{maxSize,
maxFiles}` 覆盖。pino JSON 行；文件 `0600`。

**证据**：`server/src/server/daemon-config-layout.ts:8-31`；`server/scripts/supervisor-log-config.ts:1-25`；
`supervisor-entrypoint.ts:195-220`。

### 5.9 `desktopManaged` 判定

唯一来源 `paseo.pid.desktopManaged === true`；写入条件 `PASEO_DESKTOP_MANAGED=1`（仅 Desktop 设置，CLI 启动会删除）。
语义：Desktop 托管，插件/CLI 不应 stop/restart，除非用户显式确认。旧版打包 CLI 也会导出该标志，所以它不保证“当前
Desktop 会话启动”——判断需比较 `{pid,startedAt}`。

**证据**：`pid-lock.ts:315-317`；`config-environment.ts:60-100`；`public-docs/architecture.md:519`。

### 5.10 PID / supervisor / worker

`paseo daemon start` → supervisor（PID = `paseo.pid.pid`）→ `acquirePidLock` → spawn worker（监听 TCP + owner IPC）→
`onWorkerReady({listen,serverId,ownerEndpoint})` → `updatePidLock`；worker 退出写回 null；`restartOnCrash:true`。

`paseo.pid` 是 supervisor PID；`daemon.get_status.pid` 是 worker PID；`restart` 只换 worker；`start` 已有实例直接
`already_running`。Windows 每次 worker 重启换管道名，**每次重连都要重读 pid 文件**。

**证据**：`supervisor-entrypoint.ts:15-200`；`daemon-worker.ts:380-430`；`daemon-instance.ts:120-180`。

### 5.11 只读安全探测顺序

1. 读 `<home>/paseo.pid` → 字段校验 + PID 存活 + 同 boot；2. 读 `<home>/config.json` → `daemon.listen`、`log.file.path`
（只读摘要，不解析凭据）；3. 有 `ownerEndpoint` → `createHostClient(endpoint,{reconnect:{enabled:false},
connectTimeoutMs:1500})` + `getDaemonStatus()` + `close()`；失败记 `owner_ipc_unreachable`，**不改拨 TCP**；
4. 否则仅显式远端目标才 TCP；5. 可选 `paseo daemon status --home <home> --json`（`execFile` 白名单、5s 超时、只解析
stdout 首段 JSON），CLI 缺失/旧版跳过，不能卡页面。

禁止：`daemon start/stop/restart`、写 pid/config/local-credential。

**证据**：`server/src/server/daemon-files.ts:33-130`；`commands/daemon/status.ts`。

### 5.12 `--home` 与 `PASEO_HOME`

`--home` > `PASEO_HOME` > `~/.paseo`（实例目标）；`--host` > `PASEO_HOST`（端点目标）；两者同时存在且未显式
选择 → `TARGET_AMBIGUOUS`；本地命令给 `--host` → `LOCAL_OPERATION`。`--home ~/x` 展开 `~`，相对路径按 cwd 解析。
插件 `paseoHome` 复用同一语义（`daemon-files.ts:113-121` 已实现）。

**证据**：`server/src/server/paseo-home.ts:1-20`；`utils/command-options.ts:180-220`；`utils/daemon-target.ts:11-42`。

## 6. 与当前实现的差异清单

> 基线 HEAD `ab75eca`；`4549ed8` 已做最低适配（`legacyLocalCredential`、DSH 0.3 import、`remember`）；
> `daemon-files.ts` 是未跟踪的新文件。以下“需改”指契约层仍不满足 0.22.3。

### 6.1 `target.ts`（92 行，需重写）

- `normalizeDaemonTarget()` 只认 `host:port`/`ws`/`unix`/`pipe` 且只返回 `url.host` → 改 `resolveLocalDialTarget(home,
  configured)`：本机 `ownerEndpoint ?? listen`，远端保留 `ws(s)`，Unix/pipe 原样。
- `readLocalCredential` 用 `lock.listen` 比较后读 43 字符 token（70-80）→ 仅 `ownerEndpoint` 缺失时读，且 `pid.listen`
  归一化相等；搬 CLI `readLegacyLocalCredential`/`normalizeLegacyTarget`（`utils/client.ts:139-200`）。
- `normalizeComparable` 只 loopback → 需 `tcp://`/`unix://`/`pipe://`/裸端口/`ws://`/IPv6 全归一
  （`normalizeLoopbackToLocalhost`，`protocol/daemon-endpoints`）。
- 无 launch 探测 → 用 `daemon-files.readDaemonRuntime()` 拿 home/pid/日志。

**无法兼容**：0.20.2 的 `localCredential` 回调类型已不存在；继续返回 TCP target 会编译失败或运行期 401。

### 6.2 `host-pool.ts`（457 行）

- `dial()` 220-278：`normalizeDaemonTarget` + `createHostClient(target,{…,legacyLocalCredential})` 永远 TCP → 先
  `readDaemonRuntime(home)`；有 ownerEndpoint 直连（无 password/legacy），否则 `listen` + legacy 并标 `legacyPreIpc`。
- `resolvePassword` 286-301（credentials → env → `AAID_PASEO_TOKEN` → local file）→ owner 路径跳过全部密码。
- `createPaseoApi` 268 未传 caps → 加 `capabilities:{provider_subagent_archive:true, workspace_archive_warnings:true}`。
- `subscribeProviders` 303-317 已订阅 → `providerEntriesOf` 兼容 `compactSnapshot`。
- `onSocketStatus` 318-330 只看 `status` → 加 `reason`/`code` 分类，owner 断开不降级 TCP。
- `version` 273（`server_info.version`）→ 增加 semver 比较与 `versionSkew`。

**无法兼容**：config 类型不再有 `localCredential`；本机“TCP + token”在 0.22.3 必失败；target 缓存需按“每次重读 owner
端点”失效（Windows 管道会变）。

### 6.3 `daemon-files.ts`（新，317 行）

已覆盖 pid 解析、worker 记录、config 摘要、日志尾部、`redactSecrets`。需补：与 `target.ts` 单一真源；`pidRunning`
已把 `EPERM` 视为存活；`configuredListen` 只取第一段（与官方一致）；脱敏补 `local-credential` 裸 token、
`relay://…#connect=`、`PASEO_PASSWORD=`。

### 6.4 `client-adapter.ts`（441 行）

已用 `providers.*`、`agents.create/ref`、`handle.refresh/timeline/queue/backgroundWork`、`sendAgentMessage`、
`cancelAgent`、`setAgentModel/Mode/ThinkingOption`、`applyAgentConfig`、`switchAgentProvider`、`listProviderSubagents`、
`fetchProviderSubagentTimeline`、`rewindAgent`、`buildAgentForkContext`、`uploadFile`。需补：
`archiveSubagents(parentId, ids?)`、`unarchiveAgent`、`listSubagents({includeArchived})`、`switchProvider` 的
`features.providerSwitching` 门控 + 失败回滚、`applyConfig` 的 `expectedProvider` 透传；`ensureHandle` 需区分“不存在”
与“已归档”。

### 6.5 `catalog.ts`（588 行）/ `model.ts`（518 行）/ `normalizer.ts`（308 行）

- `model.ts`：`PaseoAgentSnapshot` 加 `lastSettledTurnId?`；`PaseoCapabilities` 加 `supportsActiveTurnSteering?`；
  `PaseoSubagentDescriptor` 加 `archivedAt?`（当前 `model.ts:291` 只读 agent 的 `archivedAt`）；`providerEntriesOf`
  兼容 `compactSnapshot`；`PaseoSendReceipt` 加 `guidance?`/`deliveryStatus?`。
- `normalizer.ts`：`agentSnapshotOf`（:150）补 `lastSettledTurnId`、steering、`sessionMetrics`；`subagentListOf` 补
  `archivedAt`；`permissionRequestOf` 支持 `kind:"question"` 的 actions/suggestions；`toolCallOf` 支持 `subagent` detail。
- `catalog.ts`：匹配/offered 逻辑不变；`refreshedAt` 仍来自 `generatedAt`。

### 6.6 `aaid-service.ts`（893 行，目标 ≤350）

- `SessionSetModel/Thinking/Mode`（598-616）合并一次 `applyConfig`，保留 `modeId:null` 明确错误；
- 新增 `daemon.status/start/stop/restart/reload/logs`（或抽 `daemon-controller.ts` + `rpc-router.ts`）；
- `settingsView()` 输出 `ownerEndpoint/desktopManaged/logPath/cliVersion/versionSkew`；
- host view 区分 `local-owner-ipc` / `legacy-tcp`；
- `applySettings` 支持 `daemonControlEnabled/daemonBin/daemonControlTimeoutMs`（`config.ts` WIP 已加）。

### 6.7 `runtime/*`

- `turn-driver.ts`：`sendPrompt` 的固定 `queue`（264）改三档；`forward()`（533-541）加 steering 门控 + `guidance` 回传；
  回合结束用 `lastSettledTurnId` 去重；`DAEMON_CONNECTION_LOST` 触发重连而非回合失败。
- `subagent-mirror.ts`：加 `archiveProviderSubagents`/`handle.archive()` 两路径；`descriptor.archivedAt` 映射 DSH 子会话
  （隐藏/只读，不删除）；`one-shot` 完成后不要立即 `dispose()` 可查询的 Paseo 子代理；`continuable` 首条消息按
  `lastSettledTurnId` 去重。
- `interaction-bridge.ts`：`kind:"question"` 走 question 路由；`actions[].intent` 映射 DSH intent；`updatedPermissions`
  持久化时 UI 提示“记住选择”（`remember` 已修）。
- `stream-emitter.ts`：`AgentUsage` 兼容 `contextWindow*`；`sessionMetrics` 透传；结束用 `lastSettledTurnId`。
- `tool-mapper.ts`：支持 `subagent` detail 与未知 kind；`silent-adapter.ts` 确认不再传 `localCredential`。

### 6.8 其他

| 文件 | 需改 |
|---|---|
| `src/shared/protocol.ts` | 新增 daemon 控制 action/状态字段（WIP 已改） |
| `src/client/*` | 设置页/子代理页新增 `archivedAt/ownerEndpoint/desktopManaged`；`context-meter` 用 `sessionMetrics` |
| `host-pool.ts` | 同 6.2；`createPaseoApi` 后加 caps |

### 6.9 无法兼容 / 必须版本判断

1. TCP + local-credential（0.20.2 本机模式）→ 0.22.3 完全不可用；旧版走 COMPAT。
2. `DaemonClientConfig.localCredential` / `HostTransportOptions.localCredential` 删除 → 编译期破坏；用 `legacyLocalCredential`
   且不再传 transport option。
3. `unarchiveAgent/archiveProviderSubagents/includeArchived` 0.20.2 类型不存在 → 版本判断后动态调用，不能静态引用。
4. `lastSettledTurnId`/`supportsActiveTurnSteering` 可选 → 用 `undefined` 分支。
5. CLI `status --json` 新字段（`ownerEndpoint/daemonVersion`）在旧 CLI 缺失 → 解析容错。
6. `archive(requestId?)` 旧重载仍可编译，新代码用 `{force,requestId}`。

## 7. `daemon-controller` 设计要点

> 目标：新增 `src/host/paseo/daemon-controller.ts`；只读探测为主、控制为辅；不把 `@getpaseo/server` 打进运行时依赖。

### 7.1 状态来源优先级

优先级：`paseo.pid`（是否 running）→ `config.json` 摘要（监听/日志）→ `ownerEndpoint`/worker record（怎么连）→
socket 探活（是否 ready）→ `paseo daemon status --json`（可选交叉验证）→ TCP（仅显式远端/旧版）。

判定：pid 缺失/不可解析 → `stopped`；进程不在或跨 boot → `stale`（视为 stopped 并提示）；`listen:null` 且进程在 →
`starting/not-ready`；ownerEndpoint 连不上 → `running-unreachable`（不降级）；`getDaemonStatus()` 成功 → `running-ready`
（记录 `workerPid/version/serverId`）；`desktopManaged` 只读展示。

### 7.2 探测数据结构（只读，3–5s 缓存 + single-flight）

```ts
interface LocalDaemonProbe {
  kind: "stopped"|"stale"|"running-not-ready"|"running-unreachable"|"running-ready";
  home: string; pid?; workerPid?; listen?; ownerEndpoint?; ownerEndpointSource?: "pid"|"worker-record";
  serverId?; startedAt?; desktopManaged: boolean; daemonVersion?; legacyPreIpc: boolean;
  logPath: string; versionSkew?: string; probedAt: string; error?: string;
}
```

探活连接必须 `reconnect:{enabled:false}`、`connectTimeoutMs:1500`，`finally` 里 `close()`；失败转 `error` 字段不抛 UI；
设置页多组件共享 single-flight，避免重复连接。

### 7.3 控制动作超时与幂等

| 动作 | 命令 | 超时 | 幂等/确认 |
|---|---|---|---|
| start | `daemon start --home <home> --json` | CLI 600s；插件外层 620s | `already_running` 成功；`DAEMON_NOT_READY` 后 status 二次确认 |
| stop | `daemon stop --home <home> --json` | 20s | `not_running` 成功；`STOP_NOT_CONFIRMED` 不自动 `--force` |
| stop --force | 仅用户显式确认 | 20s | `RiskConfirmation`；不与 `--keep-terminals` 同用 |
| restart | `daemon restart --home <home> --json` | 620s | `workerPid` 必须变化；`acknowledged:false` 只要观察到新 worker 也算成功 |
| reload | `daemon reload --home <home> --json` | 10s | `restartRequiredPaths` 非空提示 restart；`overrideControlledPaths` 非空说明被环境覆盖 |
| logs | 只读 `tailDaemonLog` | 即时 | 尾部 200–500 行，脱敏后展示 |

纪律：`execFile` 固定参数数组、`shell:false`、`cwd:home`、env 只透传 `PASEO_HOME`/`PATH`；同一 home 控制串行（mutex）；
命令原始输出只进 debug 日志且脱敏；JSON 解析失败回退文本尾并先脱敏；CLI 缺失时降级只读 + 安装指引，不自动 `npm install`。

### 7.4 `desktopManaged` 保护

读 `pid.desktopManaged === true`；写控制默认拒绝并返回 `DESKTOP_MANAGED`；仅当 UI 传 `confirmDesktopManaged:true`
（来自原生 `RiskConfirmation`，文案含 home + PID + “Desktop 托管”）才放行；不提供“自动覆盖/自动重启 desktop daemon”；
`daemonControlEnabled=false` 时控制 action 直接 `FORBIDDEN`，只读保留。

### 7.5 日志脱敏

```ts
line.replace(/((?:password|token|secret|authorization|api[_-]?key)\s*[=:]\s*)([^\s,;"']+)/gi, "$1***")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1***")
    .replace(/([?&](?:password|token|key|secret|invite|connect)=)[^&\s]+/gi, "$1***")
    .replace(/(relay:\/\/[^\s?#]+#connect=)[^\s]+/gi, "$1***")
    .replace(/\blocal-credential:?\s+[A-Za-z0-9_-]{43}\b/g, "local-credential: ***")
    .replace(/\b(?:paseo|aaid)_[A-Za-z0-9_-]{20,}\b/g, "***");
```

`ownerEndpoint` 不是秘密（路径可展示）；`passwordHash`、`local-credential`、`PASEO_PASSWORD`、pairing URL 必须脱敏；
`error.stack` 不直接展示；日志走文本组件，避免 HTML 注入。

### 7.6 错误码与状态机

`DAEMON_NOT_RUNNING`、`DAEMON_NOT_READY`、`DAEMON_REPLACED`、`OWNER_IPC_UNAVAILABLE`、`LEGACY_DAEMON`、`CLI_MISSING`、
`CLI_VERSION_MISMATCH`、`DESKTOP_MANAGED`、`CONTROL_TIMEOUT`、`CONTROL_FAILED`、`FORBIDDEN`。
daemon-controller 管“进程/文件”，host-pool 管“socket 连接”，与 `shared/state-machines.ts` 的 `ConnectionState` 正交；
UI 只在两者都 ready 时显示“可用”。

## 8. 证据索引

| 主题 | 证据 |
|---|---|
| 0.22.3 客户端包 | `/tmp/…/getpaseo-client-0.22.3/package.json`；`dist/index.d.ts`；`dist/node/*.d.ts` |
| 0.22.3 协议 | `/tmp/…/getpaseo-protocol-0.22.3/dist/messages.d.ts`；`ref/paseo/packages/protocol/src/messages.ts` |
| Owner IPC 服务端 | `server/src/server/owner-ipc.ts:23-230`；`pid-lock.ts:12-445`；`worker-owner-endpoint.ts` |
| Owner IPC 客户端回退 | `cli/src/utils/client.ts:139-260`；`client/src/node/transport.ts:186-230` |
| TCP local-credential 拒绝 | `session-admission-auth.ts:11-58`；`websocket-server.relay-reconnect.test.ts:607-660` |
| 认证/握手 | `server/src/server/auth.ts:150-240`；`websocket-server.ts:1539-1600, 3300-3340` |
| 心跳/断连 | `client/src/daemon-client-core.ts`（`livenessHeartbeat`/`reconnect`）；`dist/daemon-connection-error.d.ts` |
| applyAgentConfig | `messages.ts:2655-2685`；`daemon-client-core.ts:5582-5620`；`e188d87e6`（#14341） |
| stored_agent_updated | `agent-manager.ts:595-610, 4850`；`session.ts:2811-2813, 2926-2940`；`b9b114aef`（#14306） |
| 子代理归档 | `messages.ts:6090-6160, 6196-6300`；`daemon-client-core.ts:4891-4930`；`9b14a9466`（#13535） |
| lastSettledTurnId | `messages.ts:1174-1181`；`5b6aa4523`（#14269） |
| steering | `agent-types.ts:201-216`；`agent-projections.ts:117-128, 565-575`；`3d06992f5`（#13058） |
| CLIENT_CAPS | `protocol/src/client-capabilities.ts:1-60`；`client/src/connection/index.ts:133-178` |
| features | `websocket-server.ts:3660-3945`；`messages.ts:4860-5030` |
| CLI | `cli/src/commands/daemon/{status,start,stop,restart,reload}.ts`；`output/*.ts`；`utils/{client,command-options,daemon-target}.ts` |
| 退出码 | `cli/src/run.ts:53-76`；`output/render-async.ts:21-39, 90-113` |
| 日志 | `server/src/server/daemon-config-layout.ts`；`scripts/supervisor-log-config.ts`；`supervisor-entrypoint.ts:195-220` |
| desktopManaged | `pid-lock.ts:315-317`；`config-environment.ts:60-100`；`public-docs/architecture.md:519` |
| 版本基线 | `ref/paseo` `341912cd0`（v0.22.3）；tag `v0.20.2`（`4174308e`）；本仓 `a3c0a6d`/`4549ed8`/`ab75eca` |

## 9. 迁移验收清单

- [ ] `target.ts` 优先 `ownerEndpoint`，旧 Daemon 才 `listen` + `legacyLocalCredential`；owner 失败不降级 TCP。
- [ ] `host-pool.ts` 不再向 `createHostClient` 传 `localCredential`；owner 路径不解析密码；记录 `legacyPreIpc`/`versionSkew`。
- [ ] 客户端 `capabilities` 显式含 `provider_subagent_archive`（可选 `workspace_archive_warnings`）。
- [ ] `client-adapter` 新增 `archiveSubagents`/`unarchiveAgent`/`listSubagents({includeArchived})`，透传 `expectedProvider`。
- [ ] `normalizer`/`model` 补齐 `lastSettledTurnId`、`supportsActiveTurnSteering`、`archivedAt`、`guidance`、`sessionMetrics`。
- [ ] `turn-driver` 三档行为按 `supportsActiveTurnSteering` + `features.agentMessageQueue` 门控。
- [ ] `subagent-mirror` 归档映射 DSH 子会话（隐藏/只读），刷新后保持。
- [ ] `daemon-controller` 只读探测基于 pid + config + owner socket；CLI status 仅增强。
- [ ] `start/stop/restart/reload` 固定 `execFile`、超时、串行锁、`desktopManaged` 保护。
- [ ] UI 可见 `connectedDaemon/localDaemon/legacyPreIpc/versionSkew/desktopManaged`。
- [ ] 日志尾部脱敏覆盖 token/password/invite/pairing/local-credential。
- [ ] 测试：ownerEndpoint 直连、TCP 拒绝 local-credential、旧 Daemon COMPAT、applyConfig null 清除、子代理归档+刷新、
      steer 门控、CLI JSON 解析。
