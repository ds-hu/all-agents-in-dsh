# Paseo 客户端 / daemon 集成事实手册（v0.20.2）

> 用途：构建 `all-agents-in-dsh`（DSH Host 侧 Node 插件）时，把 Paseo 当作「外部 coding agent 协议适配层」所需的**事实基线**。只写能被 `file:line` 或 npm 元数据证实的东西；不能证实的集中在 §11「未确认」。
>
> **坐标约定**：`ref/paseo/...` 为项目内相对路径（源码 v0.20.2）。`@getpaseo/*` 行为已发布 npm 包（`latest` = `0.20.2`，见 §10.1）。
>
> **研究纪律**：只读源码 + `npm view` 元数据；未构建、未测试、未装依赖、未开浏览器。

## 目录

- [0. 一页纸结论](#0-一页纸结论)
- [1. 连接](#1-连接)
- [2. daemon 生命周期](#2-daemon-生命周期)
- [3. agent 生命周期 API](#3-agent-生命周期-api)
- [4. 时间线](#4-时间线)
- [5. 模型目录与 provider 控制面](#5-模型目录与-provider-控制面)
- [6. 斜杠命令](#6-斜杠命令)
- [7. 权限](#7-权限)
- [8. 工作区 / 项目 / cwd](#8-工作区--项目--cwd)
- [9. 多 host、多连接、进程存活](#9-多-host多连接进程存活)
- [10. 版本、能力 gate、许可](#10-版本能力-gate许可)
- [11. 未确认](#11-未确认)
- [12. CI 跑真实 daemon 的最小步骤（命令级）](#12-ci-跑真实-daemon-的最小步骤命令级)
- [13. 三个最大集成风险](#13-三个最大集成风险)

---

## 0. 一页纸结论

| # | 结论 | 出处 |
| --- | --- | --- |
| C1 | 插件应使用 **`@getpaseo/client/node` 的 `createHostClient()` + `@getpaseo/client` 的 `createPaseoApi()`** 组合，而不是 `.` 门面的 `createPaseoClient()`。原因：`PaseoClientConfig` 不含 `localCredential` / `transportFactory` / `clientType`，只接受 `password`/`authHeader`，无法做本地凭据认证。 | `ref/paseo/packages/client/src/index.ts:132-155` vs `.../daemon-client-core.ts:637-694` |
| C2 | 连接"成功"的唯一判据是收到 `status` 帧且 `payload.status === "server_info"`：此时状态机 `connecting → connected`、心跳启动、订阅恢复、`connect()` 的 promise 兑现。WebSocket open 不算成功。 | `.../daemon-client-core.ts:8940-8957` |
| C3 | daemon 是独立进程，DSH（客户端）断开不影响 agent：agent 生命周期、时间线、队列都在 daemon 里；client 只是观察者。 | `ref/paseo/docs/architecture.md:354`、`docs/agent-lifecycle.md:38-46` |
| C4 | 端口不是 CLI flag（`--port/--listen/--foreground` 已删除），唯一入口是配置键 **`daemon.listen`**（或 `PASEO_LISTEN` / `PORT`）。 | `ref/paseo/packages/cli/src/commands/daemon/local-daemon.ts:82-109`、`.../server/config.ts:467-484` |
| C5 | 每个 daemon 启动都会**重写** `$PASEO_HOME/local-credential`（0600，32B base64url），停止时删除。因此本机凭据必须"每次重连前重读"，不能缓存。 | `ref/paseo/packages/server/src/server/bootstrap.ts:1927`、`.../local-credential.ts:12-40` |
| C6 | Node 客户端**没有 Origin 问题**：`ws` 默认不发 `Origin`，daemon 对无 Origin 的升级请求直接放行。 | `.../websocket-server.ts:1232` |
| C7 | 自定义 ACP provider 只需 `{extends:"acp", label, command:[...]}`；**确定性 CI 测试 agent 就写一个 stdin/stdout JSON-RPC 的 `.mjs/.cjs` 脚本**即可，仓库自带的 echo fixture 是最好的模板。 | `docs/custom-providers.md:521-546`、`.../daemon-e2e/acp-echo-fixture.cjs:1-42` |
| C8 | `agent_stream` 里的 assistant/reasoning 文本是**追加增量**（同 `messageId` 逐段拼接，60ms 窗口合并），不是"全文快照"；权威历史要用 `fetch_agent_timeline_request` 拉。 | `.../agent-stream-coalescer.ts:269-291`（`collapseEntries`；`:282` 处 `previous.text += entry.text`）、`docs/agent-stream-performance.md:9-30` |

---

## 1. 连接

### 1.1 三个 Node 侧入口（发布包 `exports`）

| 入口 | 内容 | 出处 |
| --- | --- | --- |
| `@getpaseo/client`（`.`） | 高层门面：`createPaseoClient`、`createPaseoApi`、全部 SDK 类型、`DaemonRpcError` | `packages/client/package.json` exports; `src/index.ts:688,747` |
| `@getpaseo/client/node` | `createHostClient(connection, config)`、`parseHostTarget`、`createHostChannelTransport`、SSH 隧道、`createLeanHostClient` | `src/node/index.ts:1-33` |
| `@getpaseo/client/node/lean` | 同上但不含 `createHostClient`，导出 `DaemonClientCore` + 精简 codec（不加载 11.5MB AOT validator / Zod 全量 schema） | `src/node/lean.ts:22-44` |
| `@getpaseo/client/internal/daemon-client` | 原始 `DaemonClient`（完整 `DaemonClientConfig`） | `src/daemon-client.ts:1-12` |

**关键差异**：`.（index）` 门面**不导出 `DaemonClient` 类**，只 `export { DaemonRpcError }`（`src/index.ts:51-52`）。

### 1.2 `createPaseoClient(config)` 参数全集

`PaseoClientConfig`（`src/index.ts:132-155`）：

```ts
{
  url: string;                 // 必填，完整 ws(s) URL（含 /ws）
  clientId?: string;           // 缺省自动生成
  appVersion?: string;
  password?: string;
  authHeader?: string;
  capabilities?: Record<ClientCapability, unknown>;
  frameCodecs?: FrameCodec[];
  runtimeGeneration?: number | null;
  suppressSendErrors?: boolean;
  logger?: PaseoLogger;
  connectTimeoutMs?: number;   // 默认 15_000
  e2ee?: { enabled?: boolean; daemonPublicKeyB64?: string };
  reconnect?: { enabled?: boolean; baseDelayMs?: number; maxDelayMs?: number };
  runtimeMetricsIntervalMs?: number;
  runtimeMetricsWindowMs?: number;
}
```

`createPaseoClient` 内部固定 `clientType: "cli"` 并补 `clientId`（`src/index.ts:688-696`），然后返回 `PaseoApi + {connect, close, ensureConnected, getConnectionState}`（`src/index.ts:698-710`）。

**它不含**（这些只在 `DaemonClientConfig`，`daemon-client-core.ts:637-694`）：`clientType`、`clientInfo`、`localCredential`、`transportFactory`、`webSocketFactory`、`sessionPermissions`、`hostLink`、`syncPersistence`、`livenessHeartbeat`、`protocolCodec`、`createPluginClientBundleStore`、`trace`、`providerSnapshots`。

> **推论（C1）**：要"读本机凭据 + 走自定义 transport"，必须自建 `DaemonClient`（`createHostClient` 或 `new DaemonClient`），再交给 `createPaseoApi(daemonClient)` 拿同一套 `agents/providers/workspaces/hosts/config` 门面（`src/index.ts:747-987`）。

### 1.3 推荐连接代码（Host 是 Node）

```ts
import { createPaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";
import { readLocalCredentialForTarget } from "@getpaseo/server/daemon-files"; // 见 §1.6

const client = createHostClient(`${host}:${port}`, {   // 或 "unix:///path" / "ssh://..." / "relay://..."
  clientId, clientType: "cli", appVersion: paseoCliVersion,
  connectTimeoutMs: 15_000,
  localCredential: () => readLocalCredentialForTarget(paseoHome, `${host}:${port}`) ?? undefined,
  reconnect: { enabled: true, baseDelayMs: 500, maxDelayMs: 30_000 },
});
await client.connect();          // 兑现时机 = server_info，见 §1.5
const api = createPaseoApi(client);
```

- `createHostClient` 把 `url` 硬编码成占位 `ws://host-connector/ws`，真实地址由 `parseHostTarget(connection)` + `createHostTransportFactory` 决定；`config.frameCodecs` 缺省为 Node deflate-raw codec（`src/node/index.ts:17-33`）。
- `connection` 支持 `host:port`、`ws(s)://`、`tcp://`、`unix://`、`pipe://`、`ssh://`、pairing/relay URL（`packages/protocol/src/host-target.ts:32-43`）。

### 1.4 WebSocket URL 形状

| 场景 | 形状 | 出处 |
| --- | --- | --- |
| 直连 TCP | `ws://<host>:<port>/ws`（TLS 为 `wss://`） | `docs/ad-hoc-daemon-testing.md:50`、`.../cli/src/utils/client.ts:189-195` |
| Unix socket | `ws+unix://<path>:/ws` | `host-target.ts:91` |
| Windows pipe | `ws://localhost/ws` + pipe transport | `host-target.ts:91` |
| relay/pairing | `relay://<endpoint>/<serverId>?key=...&ssl=true` | `packages/protocol/src/daemon-endpoints.ts:61-72` |

daemon 的 WS 端点路径固定 `/ws`（`.../websocket-server.ts:1146`），单条消息上限 `MAX_WEBSOCKET_MESSAGE_BYTES`（`protocol/src/websocket-message-limit.ts`，被 client 引入 `daemon-client-core.ts:53`）。

### 1.5 连接成功判定

- `connect()` 返回的 Promise 只在 `deliverSessionMessage` 收到 `status` / `server_info` 时 resolve（`daemon-client-core.ts:8934-8957`）；此时同步做：`connectionState = connected`、`reconnectAttempt = 0`、启动 liveness 心跳、通知 diff/owned/sync 层恢复、`creations.reconnect()`、`flushPendingSendQueue()`。
- 握手超时 `armHandshakeTimeout()`：`connectTimeoutMs ?? 15_000`，超时 → dispose transport + `scheduleReconnect`（`daemon-client-core.ts:8352-8372`、`1450`）。
- 状态可读：`getConnectionState(): ConnectionState`（`idle|connecting{attempt}|connected|disconnected{reason,nextRetryAt,failureCode}|disposed`，`daemon-client-core.ts:565-571, 2378-2380`）；订阅 `subscribeConnectionStatus(listener)`，注意它会**立即回调一次当前状态**（`2382-2390`）。
- 认证失败是**终止性**错误：`DaemonHelloRejectedError` / `DaemonAuthenticationError`（`reason: "password_required" | "incorrect_password"`），且 `scheduleReconnect` 检测到 `helloRejection` 会 `setReconnectEnabled(false)`（`daemon-client-core.ts:417-455, 8768-8770`）。

### 1.6 密码 / 本地凭据怎么被读

1. **读文件**：`readLocalCredentialForTarget(home, target)`（`ref/paseo/packages/server/src/server/local-credential.ts:68-81`）：
   - 读 `$PASEO_HOME/paseo.pid`，取 `listen` 字段；
   - 把 `target` 规范化（`tcp://h:p`、纯数字端口、`unix://`、`/abs/path`、`\\.\pipe\`…，见 `normalizeTarget` `:48-66`）；
   - **只有 target 与本机 listen 一致**才返回 token，否则 `null`；
   - token 从 `$PASEO_HOME/local-credential` 读，正则 `^[A-Za-z0-9_-]{43}$`（`:33-40`）。
   - 导出路径：`@getpaseo/server/daemon-files`（`ref/paseo/packages/server/src/server/daemon-files.ts:15`）。
2. **写文件**：daemon 每次 `start()` 调 `writeLocalCredential(config.paseoHome)`（`bootstrap.ts:1927`），原子写 + `0600`；停止时 `deleteLocalCredential`（`bootstrap.ts:2172,2197`）。
3. **传给客户端**：`DaemonClientConfig.localCredential?: () => string | undefined | Promise<...>`；每次连接尝试都会重新调用（`resolveConnectionAuth` → `chooseConnectionAuth`，`daemon-client-core.ts:489-517`），因此能跟上凭据轮换。
4. **优先级**：`localCredential` > `password` > `authHeader`；password 同时会尝试 `Authorization: Bearer` 与 `Sec-WebSocket-Protocol: paseo.bearer.<pw>` 两条 legacy 通道（`daemon-client-core.ts:489-507`）。
5. **服务端判定**：`resolveSessionAdmission`（`.../session-admission-auth.ts:11-74`）：
   - 无 password 配置 → `authMethod: "unprotected"`，`principalId: "owner"`，**全权限**（`:34-42`）；
   - 有 password 且 credential 是 localCredential 且匹配 → `owner` + `authMethod: "local_credential"`（`:20-29`）；
   - 有 password 无凭据 → 拒绝 `password_required`。
   - 结论：**本地无密码 daemon 不需要任何凭据**，`createPaseoClient({url})` 即可连。
6. CLI 的取法可作为参考实现：`resolveDaemonCredential`（`ref/paseo/packages/cli/src/utils/client.ts:207-220`）与 `connectSelectedDaemon`（`:255-292`，其中 `reconnect: {enabled:false}` 是 CLI 的一次性语义）。

### 1.7 断线重连语义

- 默认**开启**（`DaemonClientConfig.reconnect`；`reconnect.enabled !== false` 即重连）。
- 退避：`delay = min(baseDelay * 2^attempt, maxDelay)`，默认 `baseDelay=1500ms`、`maxDelay=30000ms`（`daemon-client-core.ts:1441-1442, 8813-8832`）。`disconnected` 状态里会带 `nextRetryAt` ISO 时间（`:8783-8802`）。
- 触发重连的原因码（日志/状态可读）：`TRANSPORT_CLOSE`、`CONNECT_TIMEOUT`、`HELLO_SEND_FAILED`、`LIVENESS_TIMEOUT`、`STALE_CONNECT_ON_FOREGROUND`。
- **心跳**：默认每 10s ping，连续 2 次失败判死并立即重连（`livenessHeartbeat` 默认 true，`daemon-client-core.ts:684-689, 1460`）。
- 重连成功后：owned 订阅 `restore()`、sync store `connected()`、creation 未完成操作 `reconnect()`、待发队列 flush（`daemon-client-core.ts:8946-8956`）。
- 显式关闭：`reconnect:{enabled:false}` → 掉线即 reject `connect()`（`:8768-8780`），适合短生命周期 CLI。
- `ensureConnected({verify})`：状态非 connected 时立即尝试，`verify` 会把 attempt 归零（`daemon-client-core.ts:2178-2210`）。

### 1.8 Origin / CORS / Host 校验（Host 是 Node 时是否有问题）

**结论：没有 Origin 问题。**

- WS 升级校验 `verifyWsUpgrade`（`.../websocket-server.ts:1205-1240`）：
  1. `connectionLifecycle !== "accepting"` → 503；
  2. Host header 不在允许列表 → 403（DNS rebinding 防护，`isHostnameAllowed`）；
  3. **`if (!origin || isDaemonOriginAllowed(origin, requestHost, allowedOrigins))` → 放行**（`:1232`）。`ws`（Node）默认不发 `Origin`，所以第 3 步直接通过。
- Host 允许列表默认值：`localhost`、`*.localhost`、**任意 IP 字面量**；`hostnames:true` 全放行（`.../hostnames.ts:41-74`）。用 `127.0.0.1:<port>` 连永远合法。
- Origin 同源判定：`isDaemonOriginAllowed` / `isWebSocketSameOrigin`（`websocket-server.ts:4213-4257`）——`allowedOrigins` 含 `"*"`、显式命中，或"协议+端口一致且双方都是 canonical loopback 别名（`localhost`/`127.0.0.1`/`::1`）"。
- 默认允许来源集合：`config.corsAllowedOrigins` + `paseo://app` + `http://<listen.host>:<port>`、`http://localhost:<port>`、`http://127.0.0.1:<port>`（`bootstrap.ts:831-855`）；`config.json` 缺省 `daemon.cors.allowedOrigins = ["https://app.paseo.sh"]`（`persisted-config.ts:433-447`）。
- 若**将来**用浏览器/Electron 客户端，必须把页面 origin 加进 `daemon.cors.allowedOrigins`（配置键，`persisted-config.ts:340-350`）。

---

## 2. daemon 生命周期

### 2.1 默认目录与文件

| 项 | 默认值 / 规则 | 出处 |
| --- | --- | --- |
| home | `PASEO_HOME`，否则 `~/.paseo`（`~` 会展开） | `.../server/paseo-home.ts:4-18` |
| 配置文件 | `$PASEO_HOME/config.json`（缺失时自动写入默认值；`strict`，拼错键直接报错） | `.../persisted-config.ts:432, 552-566, 337` |
| pid 锁 | `$PASEO_HOME/paseo.pid`，内容 `PidLockInfo{pid,startedAt,hostname,uid,listen,serverId?,desktopManaged?,heartbeat?,bootId?}` | `.../pid-lock.ts:27-37`、`local-credential.ts:70` |
| 日志 | 默认 `$PASEO_HOME/daemon.log`；可用 `config.json` 的 `log.file.path` 覆盖（相对 home 解析） | `.../daemon-files.ts:35-48`、`daemon-instance.ts:50-56` |
| agent 记录 | `$PASEO_HOME/agents/{cwd-with-dashes}/{agent-id}.json` | `docs/architecture.md:413` |
| 时间线/队列 DB | `$PASEO_HOME/paseo.db`（sqlite；时间线权威副本） | `bootstrap.ts:625-631`、`docs/architecture.md:411` |
| 本机凭据 | `$PASEO_HOME/local-credential`（0600，43 字符 base64url） | `local-credential.ts:10,12-40` |
| hosts 注册表 | `$PASEO_HOME/hosts.json`（0600） | `docs/connected-hosts.md:6` |
| terminal worker 副本 | `$PASEO_HOME/terminal-worker/<version>-<hash>/` | `docs/terminal-worker.md:70` |

### 2.2 `startDaemonInstance()` / `stopDaemonInstance()`（`@getpaseo/server/daemon-control`）

**启动**（`ref/paseo/packages/server/src/server/daemon-instance.ts:211-223`）：

```ts
startDaemonInstance(input: {
  home: string;
  command: string;                 // 通常是 process.execPath
  args: string[];                  // 指向 supervisor-entrypoint.js / .ts
  env: NodeJS.ProcessEnv;
  mode: "managed" | "deployment";  // 见下：managed 会剥离一批 PASEO_*/PORT 环境变量
  desktopManaged?: boolean;        // 写进 pid 锁；只有 Desktop 自己的启动才置 true
  foreground?: boolean;            // true → stdio:inherit + 不 detached
  timeoutMs?: number;              // 默认 600_000
  signal?: AbortSignal;
  onAcquired?: (instance) => void;
  onReady?: (instance & {listen:string}) => void;
}): Promise<{ instance: PidLockInfo; spawned: boolean; exitCode?: number }>
```

要点（同一函数体）：
- 已有存活实例 → 直接 `{instance, spawned:false}`（幂等，`:225-226`）；
- `foreground=true` 时 `detached:false`、`stdio:"inherit"`（`:234-239`）；
- 轮询 `waitForDaemonReady(home)`（pid 锁里出现 `listen` 即就绪，`daemon-files.ts:61-88`）；启动后若报 `DAEMON_NOT_READY` 之外错误会杀树（`:297-311`）。
- `mode:"deployment"` 用于 `paseo daemon run`，`"managed"` 用于 `paseo daemon start`（`.../cli/src/commands/daemon/local-daemon.ts:54-67`）。
- **`mode` 直接决定"能不能用环境变量配置 daemon"**：`daemonLaunchEnvironment` 在 `managed` 模式下会**删除** `DAEMON_SETTING_ENV_KEYS` 里的所有键，包括 **`PASEO_LISTEN`、`PORT`、`PASEO_PASSWORD`、`PASEO_HOSTNAMES`、`PASEO_CORS_ORIGINS`、`PASEO_RELAY_*`、`PASEO_LOG_*`**；`deployment`（`daemon run`）则原样保留（`.../server/config-environment.ts:5-59, 80-97`）。另外 `PASEO_HOST`/`PASEO_DESKTOP_MANAGED` 总是被清掉，`PASEO_HOME` 总是被设为 `input.home`。→ **插件自己拉起 daemon 时，端口/密码/日志只能写 `config.json`**，export 环境变量在 `managed` 下无效。

**停止**（`daemon-instance.ts:119-135`）：

```ts
stopDaemonInstance(home, {
  instance?: PidLockInfo;          // 传了就做 isSamePidLock 校验，防 DAEMON_REPLACED
  force?: boolean;
  keepTerminals?: boolean;         // 只能走 lifecycle RPC；与 force 互斥
  timeoutMs?: number;              // 默认 15_000
  killTimeoutMs?: number;          // 默认 3_000
  requestShutdown?: (instance & {listen:string}) => Promise<void>;
}): Promise<{ action:"stopped"|"not_running"; pid:number|null; forced:boolean; usedLifecycleRpc:boolean }>
```

- `keepTerminals` 必须有 `listen` + `requestShutdown`，否则 `STOP_NO_GRACEFUL_CHANNEL`（`:73-83`）；
- 不存在或已死 → 先 `releasePidLock`、清理遗留终端，返回 `not_running`（`:146-158`）；`pid<=1` 或 `pid===process.pid` 拒绝（`:159`）。

**其它常被插件用到的导出**（`daemon-control` 子路径，见 `daemon-instance.ts:34-48`）：`DaemonInstanceError`、`readDaemonInstance`、`isSameDaemonInstance`、`daemonLogPath`、`resolvePaseoHome`、`waitForDaemonReady`、`readLocalCredentialForTarget`、`daemonLaunchEnvironment`、`retryUnconfirmedTerminalCleanup`。

### 2.3 CLI 启动（`paseo daemon start|status|run`）

```bash
paseo daemon start --home <path> [--timeout <seconds>]      # 后台/托管，默认就绪超时 600s
paseo daemon run   --home <path>                            # 前台（deployment 模式，stdio 继承）
paseo daemon status --home <path> [--json]                  # pid 锁 + 探测已发布端点
paseo daemon stop   --home <path>
paseo daemon restart --home <path>
paseo daemon reload  --home <path>
paseo daemon config get|set|unset <path> [value] [--string] --home <path>
paseo daemon set-password [--remove] --home <path>
```

- `--home` 由 `addLocalDaemonOptions` 统一挂载（`.../cli/src/utils/command-options.ts:10-14`），语义是"本地 daemon home"，缺省 `~/.paseo`。
- `start` 成功输出 `{action:"started"|"already_running", home, pid, listen, logPath}`（`commands/daemon/start.ts:14-35`）。
- **`--port`/`--listen`/`--foreground`/`--relay`/`--hostnames` 等 flag 已删除**，误用时给 `REMOVED_LAUNCH_OPTION` 并提示改用 `paseo daemon config set daemon.listen <value>`（`local-daemon.ts:82-109`）。
- 端口配置键：**`daemon.listen`**；解析优先级 `cli.listen ?? PASEO_LISTEN ?? persisted.daemon.listen ?? "127.0.0.1:${PORT ?? 6767}"`（`.../server/config.ts:467-484`）。`PASEO_LISTEN` 支持 `host:port`、逗号分隔多监听、Unix socket 路径、`unix://...`。
- ⚠️ **`PASEO_LISTEN` / `PORT` 只在 `paseo daemon run`（deployment）下有效**；`paseo daemon start`（managed）会先把它们从子进程环境里删掉（见 §2.2 最后一条）。所以"用环境变量改端口"必须配 `daemon run`，否则只有 `config.json` 的 `daemon.listen` 生效——漏配就会落到默认 `6767`，可能撞上开发机/runner 上已有的 daemon。
- 前台部署用 `paseo daemon run`；`runStart` 里 `mode = foreground ? "deployment" : "managed"`（`local-daemon.ts:59`）。
- daemon 进程入口必须是 `scripts/supervisor-entrypoint.ts`（dev）或 `dist/scripts/supervisor-entrypoint.js`，CLI 通过"向上找 `@getpaseo/server` 包根"来解析（`local-daemon.ts:7-41`）。

### 2.4 `agents.providers` 配置结构

**位置**：`config.json` → `agents.providers.<providerId>`（`persisted-config.ts:396-404`）。id 正则 `^[a-z][a-z0-9-]*$`（`protocol/src/provider-config.ts:70, 78-86`）。

每个条目的字段（`protocol/src/provider-config.ts:51-67`，语义补充见 `docs/custom-providers.md`）：

| 字段 | 类型 | 含义 / 约束 |
| --- | --- | --- |
| `extends` | `"claude"\|"codex"\|"copilot"\|"opencode"\|"pi"\|"omp"\|"acp"` | 继承源。自定义条目（非 builtin id 且带 extends）**必须同时给 `label`**（`provider-config.ts:69-97`）。`extends:"acp"` **必须给 `command`**（`:107-113`） |
| `label` | string | UI 显示名 |
| `description` | string | 副标题 |
| `command` | `string[]`（≥1） | **argv 数组**（不是对象）。legacy 的 `{mode:"replace"\|"append", argv/args}` 形态会被 `normalizeAgentProviders` 自动迁移（`persisted-config.ts:200-253`、`ProviderCommandSchema` 在 `provider-config.ts:5-29`） |
| `env` | `Record<string,string>` | 注入 provider 子进程环境 |
| `options` | `Record<string,unknown>` | **不透明**，由 provider 自行校验/生效；缺省值会与 agent 自身 options 深合并（`docs/custom-providers.md:36-48`） |
| `params` | 同 options | 旧键，COMPAT 折叠进 `options`（`provider-config.ts:58-59`） |
| `models` / `additionalModels` | `{id,label,description?,isDefault?,thinkingOptions?:[{id,label,description?,isDefault?}]}[]` | 静态模型目录覆盖 / 追加（`:43-49`） |
| `shownModels` | `string[]` | 只展示这些 |
| `disallowedTools` | `string[]` | 禁用工具 |
| `paseoTools` | `{enabled?, disabledTools?}` | Paseo 内部工具注入策略 |
| `enabled` | boolean | 关闭 provider |
| `order` | number | 排序 |

**注意**：`ProviderOverrideSchema` **没有 `cwd` 字段**（`provider-config.ts:51-67`）。ACP provider 子进程的 cwd = **该 agent 的 cwd**（`.../providers/acp-agent.ts:3523-3525, 3541`，`resolveResumeProcessCwd(this.config.cwd)`），不是 provider 配置项。

**ACP 专属 options**（`.../providers/acp-options.ts:3-20`，`passthrough` 允许扩展键）：

| 键 | 含义 |
| --- | --- |
| `auto_accept` | 自动通过权限请求（`acp-agent.ts:3257-3258` `isACPAutoAcceptEnabled`） |
| `supportsMcpServers` | 是否把 Paseo 工具以 `mcpServers` 注入；某些 ACP adapter 非空即建会话失败（`docs/custom-providers.md:548-565`） |
| `clientCapabilities.fs.readTextFile` / `writeTextFile` | 是否由 Paseo 代理文件读写 |
| `clientCapabilities.terminal` | 是否由 Paseo 代理终端；容器内 agent 应设 `false`（`docs/custom-providers.md:567-598`） |

**内置 provider id**：`claude, codex, copilot, opencode, pi, omp`（`protocol/src/provider-manifest.ts:222-291`、`BUILTIN_PROVIDER_IDS` `:324`）；开发态额外 `mock`、`mock-slow`（`DEV_AGENT_PROVIDER_DEFINITIONS` `:292-312`，**不在发布 runtime 默认列表**）。

### 2.5 最小可用自定义 ACP provider（CI 确定性测试 agent）

```json
{
  "version": 1,
  "daemon": { "listen": "127.0.0.1:6867", "relay": { "enabled": false } },
  "agents": {
    "providers": {
      "echo": {
        "extends": "acp",
        "label": "Echo Agent",
        "command": ["node", "/abs/path/to/acp-echo-fixture.cjs", "/tmp/echo-agent.pids"]
      }
    }
  }
}
```

配套脚本（**可直接照抄仓库里的 fixture**，`ref/paseo/packages/server/src/server/daemon-e2e/acp-echo-fixture.cjs:1-42`）核心协议：

- 从 stdin 逐行读 JSON-RPC 2.0；
- `initialize` → `{protocolVersion:1, agentCapabilities:{loadSession:true}, authMethods:[]}`；
- `session/new` → `{sessionId:"acp-echo-session"}`；
- `session/prompt` → 先发 `session/update`（`sessionUpdate:"agent_message_chunk"`, `content:{type:"text",text:"echo: <prompt>"}`），再回 `{stopReason:"end_turn"}`；
- 其它 method 一律 `{result:{}}`。

**该 fixture 不会出现在 npm 包里**：`tsconfig.server.json:35` 显式 `exclude "src/server/daemon-e2e/**"`，`package.json` 的 `files` 也只含 `dist/server`、`dist/src`、`dist/scripts`。CI 必须**自带一份 fixture 脚本**（复制上面 42 行即可），不能 `require("@getpaseo/server/dist/.../acp-echo-fixture")`。

需要"零外部依赖"的更简版也可只用 `session/prompt` + `agent_message_chunk` 两条路径；ACP 版本号固定 1。

### 2.6 Node 版本与原生依赖

| 事实 | 出处 |
| --- | --- |
| `@getpaseo/server@0.20.2` 与 `@getpaseo/cli@0.20.2` 都声明 `engines.node >= 22.16.0` | `npm view <pkg>@0.20.2 engines` |
| monorepo `.tool-versions` 用 nodejs `22.20.0`；根 `package.json` 也写 `>=22.16.0` | `ref/paseo/.tool-versions:2`、`package.json:181-183` |
| **`node-pty` = `1.2.0-beta.15`**（native，pty），且仓库对其打了 patch；只在 terminal worker 里加载 | `npm view @getpaseo/server@0.20.2 dependencies`、`ref/paseo/patches/node-pty+1.2.0-beta.15.patch`、`docs/terminal-worker.md:67-70` |
| 其它重/大依赖（会影响安装体积与冷启动）：`@anthropic-ai/claude-agent-sdk`、`@agentclientprotocol/sdk@0.17.1`、`@opencode-ai/sdk`、`@modelcontextprotocol/*`、`express@4`、`better-sqlite3` 系（通过内部 DB 封装）、`sherpa-onnx-node`（语音，可选路径） | `npm view @getpaseo/server@0.20.2 dependencies`、`bootstrap.ts:625` |
| 客户端依赖很轻：`ws@8.20.0` + `zod@4.4.3` + `@getpaseo/relay` + `@getpaseo/protocol` | `npm view @getpaseo/client@0.20.2 dependencies` |
| 全 ESM（`"type":"module"`，无 CJS 入口） | 4 个包的 `npm view ... type` |

**安装坑（按风险排序）**：
1. **不能在插件包里 import `@getpaseo/server` 的重入口**：其根导出会 eager 加载 bootstrap + WS schema 树（`docs/architecture.md:60-67`）。只用 `@getpaseo/server/daemon-control`、`/daemon-files`、`/configuration` 这些叶子子路径。
2. `node-pty` 是 native：需要 Python/编译链或预编译产物；`node-pty` 的 patch 只在 paseo 仓库内生效（`postinstall: node scripts/postinstall-patches.mjs`，`ref/paseo/package.json:51`）——从 npm 安装 `@getpaseo/server` 得到的是**未打 patch** 的 node-pty。若不使用终端功能，尽量让启动路径不要实例化 terminal worker。
3. Node < 22.16 直接拒装（engines）；Node 22.x 早期版本可能在 sqlite/binary 上踩坑，CI 建议固定 22.20.x。
4. 全 ESM：DSH Host 侧若产物是 CJS，需用动态 `import()` 加载（下面 §12 给的是动态 import 版本）。

---

## 3. agent 生命周期 API

### 3.1 命名空间

`api.agents`（`ref/paseo/packages/client/src/index.ts:947-952`）：

```ts
agents.list(options?)            // → daemonClient.fetchAgents(options)
agents.list({subscribe:{}})     // → 订阅 + 快照（返回 {entries, pageInfo, subscriptionId, subscription}）
agents.ref(agentOrId)            // → PaseoAgentHandle（不发起 RPC，快照字段为 null）
agents.create(options)           // → Promise<PaseoAgentHandle>（内部受 creation lifecycle 保护）
agents.subscribe(handler)        // → 本地监听 agent_update（不发起 RPC）
```

- `list` 的非订阅分支直接 `fetchAgents`（`daemon-client-core.ts:3295-3323`），支持 `filter{query,workspaceId,cwd,labels,projectKeys,statuses,includeArchived,requiresAttention,thinkingOptionId,includeInternal,includeBackground}`（`protocol/src/messages.ts:1159-1172`）与 `page{cursor,limit}`、`sort`。
- `list({subscribe:{}})` 会 `observeAgents`，返回 `subscription.ready` 的快照；对 `agent_update` 逐条回调本地监听器（`index.ts:882-902`）。
- `create` 的两条路径：daemon 支持 `features.creationLifecycle` 时走 `agent.create.request` + `creation.subscribe.request`（`.../client/src/creation/index.ts:51-…`），否则回落到 legacy `create_agent_request`（`daemon-client-core.ts:3994-4027`）。

### 3.2 创建 agent：provider/model/mode/cwd/worktree

**SDK 门面** `PaseoAgentCreateOptions`（`index.ts:309-343`）：

```ts
{
  config: { provider: "codex/gpt-5.1-codex", modeId?, thinkingOptionId?,
            options?, featureValues?/*deprecated*/, systemPrompt?, toolPolicy?, mcpServers? };
  cwd: string;                       // 必填
  agentId?; idempotencyKey?; onEvent?(snap); parent?; title?; env?; prompt?;
  clientMessageId?; outputSchema?; images?; attachments?;
  git?; worktree?; autoArchive?; background?; requestId?; labels?; metadata?
}
```

- `config.provider` 是 **`provider/model` 复合串**，由 `parseProviderModel` 拆成 `{provider, model}`（`index.ts:1405-1408`）。
- `cwd` 在门面层**必填**（`:314`）；`workspaces.create({agent})` 那条路可以把 cwd 省掉，由 workspace 目录推导（`PaseoWorkspaceAgentCreateOptions = Omit<..., "cwd">`，`index.ts:345`）。
- 底层 `CreateAgentRequestOptions.cwd?` 可选，但最终 `AgentSessionConfig.cwd` 由 `resolveAgentConfig` 组装（`daemon-client-core.ts:9185-9215`，只是"给了就带上"，**不生成默认值**）。
- **服务端确实存在"不传 cwd"的默认行为，但只在 MCP/工具创建路径**：`resolveMcpInitialCwd` 对无父 agent 的情况 `expandUserPath(input.cwd ?? process.cwd())`（`.../agent/create-agent/create.ts:379-386`）。→ 插件不要依赖它；**永远显式传绝对 cwd**。
- 工作目录存在性会被校验：不存在直接抛 `Working directory does not exist: <cwd>`（`.../agent/agent-manager.ts:303-323`）。
- worktree：`worktree?: CreateAgentWorktreeTargetSchema`；`git`/`worktreeName` 是**已移除的 legacy**，传入会明确抛错并提示改用 `createWorkspace`（`daemon-client-core.ts:3948-3953`）。
- `metadata` 需要 host 支持 `features.entityMetadata`，否则抛错（`daemon-client-core.ts:3955`；`requireEntityMetadata`）。
- `background` 需要 `features.backgroundAgents`（`daemon-client-core.ts:3954` → `requireBackgroundCreation`）。

### 3.3 `PaseoAgentHandle` 精确签名（`index.ts:485-549`）

| 成员 | 签名 | 语义 / 错误 |
| --- | --- | --- |
| `id` | `readonly string` | Paseo agent id（uuid） |
| `address` | `AgentAddress` | `{serverId, agentId}`，跨 host 用 |
| `workspaceId`/`cwd`/`status`/`capabilities`/`availableModes`/`pendingPermissions`/`activeTurn`/`lastUsage`/`lastError`/`controls`/`options`/`metadata`/`runtimeInfo`/`archivedAt` | 只读快照 | **`ref()` 之后全是 `null`**，直到 `refresh()/run()/waitForFinish()/timeline.refetch()/subscribe()` 送来快照（`:488-513`） |
| `current()` | `() => PaseoAgent \| null` | 区分"unknown"与"null 值" |
| `refresh(requestId?)` | `→ PaseoAgentRefetchResult \| null` | `fetchAgent` + 写本地快照（`:1284-1288`） |
| `reload({requestId?})` | `→ refetch \| null` | **先 `refresh_agent_request`（中断当前 turn、重跑 session hook）再 fetch**（`:1289-1294`；语义 `index.ts:519-523`） |
| `send(text, options?)` | `→ Promise<void>` | 只拿 ack，不等回合（`:1295-1297`） |
| `setOptions(patch)` | `→ Promise<void>` | 改 agent 自身 provider options：**顶层键替换、`null` 删除**（`:1298-1300`；语义 `:526-531`）；底层 `applyAgentConfig({options})`（`daemon-client-core.ts:5140-5156, 5212-…`），provider 拒绝即 reject |
| `setMetadata(patch)` | `→ Promise<void>` | 顶层键替换、`null` 删除；需 `entityMetadata`（`:1301-1304`：`setAgentMetadata`） |
| `respondToPermission({requestId, response})` | `→ Promise<void>` | 见 §7；**fire-and-forget**（`daemon-client-core.ts:7290-7301` `sendSessionMessage`，不返回 ack） |
| `run(text, options?)` | `→ PaseoAgentRunResult` | `send` + `waitForFinish(timeoutMs ?? 10min)`（`:1308-1319`） |
| `waitForFinish(timeoutMs?)` | `→ PaseoAgentRunResult` | 默认 10 分钟（`:116`, `:1320-1329`） |
| `commands(options?)` | `→ ListCommandsResponse["payload"]` | 见 §6（`:1330`） |
| `archive()` | `→ {archivedAt: string}` | 归档 = 从 tabs 隐藏但保留历史/持久化句柄（`:1331-1337`） |
| `detach()` | `→ Promise<void>` | 见 `agent.detach.request`（`:1338-1340`） |
| `subscribe(handler)` | `→ () => void` | 只回调本 agent 的 `upsert`/`remove`（`:1341-1350`） |
| `timeline` | `PaseoAgentTimelineHandle` | §4 |
| `queue` | `PaseoAgentQueueHandle` | `list/withdraw/promote/subscribe`（`:468-483`） |
| `backgroundWork` | `PaseoAgentBackgroundWorkHandle` | `stop(item,{requestId,timeout})`、`list`、`subscribe(listener,{onError})`（`:430-466`） |

`PaseoAgentRunResult = WaitForFinishResult`（`daemon-client-core.ts:1272-1277`）：

```ts
{ status: "idle" | "error" | "permission" | "timeout";
  final: AgentSnapshotPayload | null;   // 结束时的快照
  error: string | null;
  lastMessage: string | null }
```

- **超时不抛错**：daemon 侧 `abortController.abort("timeout")` → 回 `status:"timeout"`（`.../session.ts:10494-10500, 10570-10580`）；client 侧 RPC deadline 是 `timeout+5000`（`daemon-client-core.ts:7824-7846`），所以"等待超时"以结果值返回，只有 RPC 本身失败才 throw `DaemonRpcError`。
- `waitForFinish` 对**已空闲**的 agent 立即返回（`waitForAgentEvent` 在 `waitForActive && !initialBusy` 时直接返回当前状态，`.../agent-manager.ts:6130-6136`），所以 `run()` 不存在"回合已结束→白等 10 分钟"的死锁。
- 幂等性：`send` 可带 `messageId`；不给时客户端生成 `crypto.randomUUID()`（`daemon-client-core.ts:4833`）。创建带 `idempotencyKey`（`protocol/src/messages.ts:2066`）。
- `send` 的 `activeTurnBehavior`：非 agent 来源默认 `interrupt`，agent 来源默认 `queue`，可选 `steer`（`daemon-client-core.ts:715-722`、`messages.ts:1692-1693`）。

### 3.4 枚举 / 引用 / 恢复历史会话

| 需求 | 做法 | 出处 |
| --- | --- | --- |
| 列出 agent | `api.agents.list({filter, page})` | `daemon-client-core.ts:3295-3323` |
| 按 id/标题/前缀引用 | 服务端解析：`send_agent_message_request.agentId` 接受"完整 id / 唯一前缀 / 精确标题" | `protocol/src/messages.ts:1684-1685` |
| 恢复历史会话 | 客户端 `resumeAgent` **不是 SDK 门面方法**；RPC 是 `resume_agent_request {handle: AgentPersistenceHandle, overrides?}` | `messages.ts:2203-2208`；`AgentPersistenceHandle` 在 `agent-types.ts`（`provider/sessionId/nativeHandle/metadata`） |
| 更常用的"恢复" | **直接对已存在的 agent id `send()`**：daemon 会 `ensureAgentLoaded()` 自动 resume 持久化会话（无需显式 resume） | `docs/agent-lifecycle.md:38-46` |
| 导入外部会话 | `import_agent_request {provider?, providerId?, sessionId?, providerHandleId?, cwd?, workspaceId?, newWorkspace?}` | `messages.ts:2210-2224` |
| fork 上下文（分支会话） | `buildAgentForkContext` / `agent.fork_context.request` | `daemon-client-core.ts:4774-4808` |

**结论**：插件的最小路径是"持久化 agent id"，不需要自己做 resume 状态机；重连后 `send()` 即恢复。

---

## 4. 时间线

### 4.1 两条通道（务必区分）

| 通道 | 内容 | 语义 |
| --- | --- | --- |
| `agent_stream` WS 帧 | 增量 lifecycle（`turn_started`/`timeline`/`permission_*`/`turn_completed` …） | **追加增量**，可能丢、可能合批；只为即时性 |
| `fetch_agent_timeline_request` | 权威投影后的完整条目 | 正确性来源；永远返回完整 item |

出处：`ref/paseo/docs/timeline-sync.md:3-6`、`docs/agent-stream-performance.md:9-19`。

### 4.2 `handle.timeline.subscribe()`

```ts
timeline.subscribe(handler: (event: PaseoAgentTimelineEvent) => void): PaseoAgentTimelineSubscription
```

`PaseoAgentTimelineSubscription = ReturnType<DaemonClient["subscribeAgentTimeline"]>`（`index.ts:405`）= `Object.assign(stop, { ready: Promise<void>, release, subscriptionId })`（`.../client/src/timeline-subscription/index.ts:71-77`）。

- **`ready` 必须在开始工作前 await**；建立失败会 reject（`index.ts:422-425` 注释）。
- 底层：`agent.timeline.set_subscription.request {agentIds, requestId, cursors?}` → `set_subscription.response {agentIds, subscriptionId, …freshness}`（`protocol/src/messages.ts:2394-2403`、`.../session.ts:1678-1698`）。
- 每次（重）连上并收到快照后：**第一次不发事件**，之后再收到快照 → 发 `subscription_restored`（`timeline-subscription/index.ts:50-60`）。
- 订阅错误 → 发 `agent.timeline.error` 并**释放该 observation**（`:43-49`）。

### 4.3 事件类型（`index.ts:384-395`）

```ts
type PaseoAgentTimelineEvent =
  | PaseoAgentStream                      // = agent_stream.payload
  | { agentId; event: {type:"replacement"; epoch: string} }
  | { agentId; event: {type:"rewind"; epoch: string; seq: number; retireFromSeq: number} }
  | { agentId; subscriptionId; event: {type:"subscription_restored"} }
  | { agentId; event: {type:"error"; error: string} };
```

`agent_stream.payload`（`protocol/src/messages.ts:4990-5003`）：

```ts
{ subscriptionId?, agentId, event: AgentStreamEventPayload, timestamp: string,
  seq?: number,        // 仅 timeline 事件，对应 daemon 内规范行
  epoch?: string }
```

`AgentStreamEventPayload` 的判别式（`messages.ts:939-…`）：

| `event.type` | 关键字段 | 用途 |
| --- | --- | --- |
| `thread_started` | `sessionId, provider` | provider 会话建立 |
| `turn_started` | `provider, turnId?` | 回合开始 |
| `turn_completed` | `provider, turnId?, usage?, metrics?` | 回合结束（含用量） |
| `turn_failed` | `provider, turnId?, error, code?, diagnostic?` | 回合失败 |
| `turn_canceled` | `provider, turnId?, reason` | 回合取消 |
| `timeline` | `provider, item: AgentTimelineItemPayload, turnId?, turnMetrics?` | **唯一承载内容的事件** |
| `permission_requested` | 见 §7 | 权限弹出 |
| `permission_resolved` | `requestId, resolution` | 权限结果 |
| 其它（`plan`/`usage`/通知类） | — | 由 provider 产生，按 item kind 处理 |

> 说明：上表前 6 项用 `messages.ts:939-1000` 直接读到；`permission_*` 之后的分支在同一 discriminatedUnion 里（`acp-agent.ts:3297,3024` 生产端可反证）。

### 4.4 增量语义（关键）

- **assistant / reasoning 文本是"追加片段"**：coalescer 把 60ms 窗口内的多个 delta 合并，`collapseEntries` 对同 stream（同 `messageId`、同 provider、同 turnId）做 `previous.text += entry.text`（`.../agent-stream-coalescer.ts:269-291`），flush 时把合并后的片段作为**一条** `timeline` 事件发出（`flushBuffer` `:226-267`，leading+trailing 计时在 `:210-217`）。
- 因此消费端必须：**按 `item.messageId` 缓冲、append**，而不是 replace。`messageId` 变化 ⇒ 新回复（`continuesAssistantMessage`，`.../agent/assistant-message.ts:8-15`）。
- 历史行的"合并"是读取期行为：`mergeAssistantChunks`/`mergeReasoningChunks` 在投影层把同 turn 相邻块拼起来（`docs/agent-stream-performance.md:30`）。
- `tool_call` 事件按 `callId` **原地合并**（update 覆盖 completed 时用 `mergeToolCallItems`，`.../timeline-projection.ts:113-139`、coalescer `:185-200`（`:192` 调 `mergeToolCallItems`））。终态（completed/failed/canceled）会立即 flush（`:115-116`，判定在 `:72-76`）。
- `seq`/`epoch` 只有 timeline 类事件有；`seq` 与 daemon 规范行 1:1（`messages.ts:4999-5001`）。
- `epoch` 标识"同一段历史身份"：`replacement` 使旧 epoch 失效；`rewind` 从活跃历史中移除 `[retireFromSeq, seq)` 但**不改 epoch**（`index.ts:400-417`、`messages.ts:5594-5601`）。
- 长条目会被预算裁剪：tool_call 64KiB、其它 256KiB，超限用 `…[truncated 12.3 MB]` 标记，>1KiB 的 data URL 被替换（`docs/timeline-sync.md:18-27`、`.../agent-timeline-content.ts:9-16`）。

### 4.5 历史分页 `timeline.refetch()`

```ts
refetch(options?: {
  direction?: "tail" | "before" | "after";
  cursor?: { epoch: string; seq: number };
  limit?: number;          // 0 = 该查询窗口内全部
  projection?: "projected" | "canonical";
  wholeTurns?: boolean;    // tail/before 页向前扩到完整回合
  requestId?: string;
}): Promise<FetchAgentTimelinePayload>
```

（`index.ts:345-357, 407-414`；wire schema `protocol/src/messages.ts:2264-2281`）

响应 `FetchAgentTimelineResponseMessagePayload`（`messages.ts:5562-5592`）：

```ts
{ requestId, agentId, agent: AgentSnapshotPayload | null,
  direction, projection, epoch,
  reset: boolean, staleCursor: boolean, gap: boolean,
  window: { minSeq, maxSeq, nextSeq },
  startCursor, endCursor, hasOlder, hasNewer,
  mergeWindow?: boolean,
  entries: AgentTimelineEntryPayload[],
  retirements?: {seq, retireFromSeq}[],   // 需 timelineRewindOperations
  activeSegmentStartSeq?: number,
  error: string | null }
```

- `AgentTimelineEntryPayload`（`messages.ts:5543-5554`）：`{provider, item, turnId?, timestamp, seqStart, seqEnd, sourceSeqRanges, collapsed[], turnMetrics?}`。
- 默认页大小 200 条（`docs/architecture.md:407`）。
- `refetch` 会顺带把响应里的 `agent` 快照写回 handle（`index.ts:409-413`）。
- `gap:true` / `staleCursor:true` / `reset:true` 是三种"需要重置本地副本"的信号（`messages.ts:5562-5592` + `docs/timeline-sync.md` 分页章节）。

### 4.6 从事件重建 UI（推荐算法）

```
state = { epoch, lastSeq, rows: Map<seq,row>, tailText: {messageId, text}[] }
on event:
  replacement      → 丢弃全部 rows，记新 epoch；随后必须 refetch({direction:"tail", wholeTurns:true})
  rewind           → 删除 seqStart 落在 [retireFromSeq, seq) 的行；epoch 不变
  subscription_restored → 可能漏事件：以 lastSeq 为 cursor 调 refetch({direction:"after", cursor:{epoch,seq:lastSeq}})
  agent_stream(event=timeline seq=S):
      if S <= lastSeq → 忽略（重复）
      if S > lastSeq+1 → gap：refetch after cursor lastSeq
      item.kind = assistant_message → 按 messageId append 文本
      item.kind = reasoning         → 同上，独立缓冲
      item.kind = tool_call         → 按 callId upsert（status 决定"开始/更新/结束"）
      item.kind = plan / usage / notification / provider_switch / plugin → 按 kind 渲染
  agent_stream(event=turn_completed/turn_failed/turn_canceled) → 收敛回合态、落 usage
  agent_stream(event=permission_requested) → 生成审批卡（§7）
```
（`AgentTimelineItem` 的完整 kind 全集见姊妹文档 `research/paseo-capabilities.md` §2。）

---

## 5. 模型目录与 provider 控制面

`api.providers`（`index.ts:953-981` + `PaseoProviderActions` `:614-649`）：

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `listModels(provider, {cwd?, requestId?})` | `{provider, models?: AgentModelDefinition[], error?, fetchedAt, requestId}` | 模型目录（`messages.ts:7315-7324`）。`cwd` 影响按目录发现（如 OpenCode） |
| `listModes(provider, {cwd?})` | `{provider, modes?: AgentMode[], …}` | 模式（`messages.ts:7326-7335`） |
| `listControls({provider:"p/m", ...draft}, {requestId?})` | `{provider, controls?, options?, …}` | 草稿态**控件**（该模型下可调项）+ 生效 options（`messages.ts:7337-7348`）。需 `providerOptionControls` 特性，老 daemon 走 legacy `listFeatures`（已 deprecated，`index.ts:631-634`） |
| `listFeatures(...)` | `{provider, features?, …}` | **已弃用**，等价于 controls 的旧形态 |
| `listAvailable({requestId?})` | `{providers: [{provider, available, error?}], error?, …}` | **可用性探测**：只回答"能不能用"（是否装 CLI / 能否初始化），不含模型（`messages.ts:7367-7376`） |
| `snapshot({cwd?, requestId?})` | `{cwd?, entries[], compactSnapshot?, snapshotHash?, fetchedAt?, notModified?, generatedAt}` | **一次拿全 provider 目录**（状态/模型/模式/安装信息），必须轮询到非 `loading`（`messages.ts:7378-7391`） |
| `waitForReady({cwd?, timeoutMs?})` | 同 snapshot | 等 daemon 懒加载发现完成（`index.ts:966-972`） |
| `refresh({cwd?, providers?, requestId?})` | `{acknowledged: boolean}` | 强制刷新（异步，靠 `subscribe`/snapshot 取结果） |
| `diagnostic(provider)` | `{provider, diagnostic: string, requestId}` | 人读诊断（命令/版本/ACP initialize/session-new/模型数/最终状态，`docs/custom-providers.md:600-606`） |
| `listUsage({requestId?})` | provider 用量/配额 | 需 `providerUsageList` |
| `subscribe(handler)` | 取消函数 | 监听 `providers_snapshot_update` |

补充事实：
- `ProviderSnapshotEntry` 里的 `status: "ready" | "loading" | "error" | "unavailable"`（`protocol/src/agent-types.ts:89`）。
- `AgentModelDefinition`：`{provider, id, aliases?, isSelectable?, label, description?, isDefault?, contextWindowMaxTokens?, thinkingOptions?[], defaultThinkingOptionId?, legacy?}`（`agent-types.ts:91-105`）——**thinking 档在这里**（`thinkingOptions` / `defaultThinkingOptionId`）。
- 安装/版本探测另有 `provider.installation.inspect.request`，返回 `{status:"installed", version?} | {status:"not_installed"} | {status:"error", message}`（`messages.ts:7425-7440`）；**这是"是否装了 CLI / 版本号"的权威 API**，而 `listAvailable` 只给可用布尔。
- daemon 侧每 ~30 分钟后台刷新一次每个 enabled provider（`docs/providers.md:235`），所以目录可能不是实时。

### 5.1 `setOptions` vs `setModel` 的差异（重要）

| 能力 | SDK 门面 | DaemonClient | RPC |
| --- | --- | --- | --- |
| 改 **provider options**（思考档之外的控件值） | ✅ `handle.setOptions(patch)` | `setAgentOptions(agentId, patch)` | `agent.config.apply.request {config:{options}}`（`daemon-client-core.ts:5140-5155, 5212-…`；schema `messages.ts:2476-2500`） |
| 改 **model** | ❌ 没有 handle 方法 | ✅ `setAgentModel(agentId, modelId \| null)` | `set_agent_model_request`（`daemon-client-core.ts:5070-5098`） |
| 改 **mode** | ❌ | ✅ `setAgentMode(agentId, modeId)` | `set_agent_mode_request`（`:5037-5067`） |
| 改 **thinking 档** | ❌ | ✅ `setAgentThinkingOption(agentId, id \| null)` | `set_agent_thinking_request`（`:5172-5200`） |
| 原子改「model+mode+thinking+options」 | ❌ | ✅ `applyAgentConfig(agentId, {modelId?, modeId?, thinkingOptionId?, options?})` | `agent.config.apply.request`（需 `features.agentConfigApply`，`messages.ts:2488-2493`） |
| **切换 provider**（换 agent 后端） | ❌ | ✅ `switchAgentProvider(agentId, {provider, model?, modeId?, thinkingOptionId?, text, …})` | `agent.provider.switch.request`（`daemon-client-core.ts:4873-4920`、`SwitchAgentProviderOptions` `:725-743`） |

结论：**DSH 插件如果要做模型下拉框，必须自己持有 `DaemonClient`（`createHostClient` 的返回值），不能只用 `createPaseoApi` 门面。**或者用 `switchAgentProvider`（会带 context handoff + provider_switch 时间线标记，`docs/timeline-sync.md` provider_switch 段）。

---

## 6. 斜杠命令

```ts
handle.commands({requestId?}) → Promise<ListCommandsResponse["payload"]>
// = { agentId, commands: AgentSlashCommand[], error: string | null, requestId }
```

- `AgentSlashCommand = {name, description, argumentHint, kind?: "command" | "skill"}`（`protocol/src/messages.ts:7734-7739`；`ListCommandsResponseSchema` `:7740-7748`）。
- 语义：**问运行中的会话**它实际加载了哪些命令/技能（能看到内建与打包项，而不是扫目录）；provider 答不了时**不 reject**，而是把原因放进 `error`（`index.ts:538-545`）。
- 命令**没有专用执行 RPC**：执行 = `handle.send("/<name> <args>")`（daemon 侧把文本交给 provider）。ACP 的 `available_commands_update` 是首帧来源，`GenericACPAgentClient` 默认等首批命令（`.../generic-acp-agent.ts:54`）。
- 相关的还有 `agent.timeline.list_prompts.request`（列出历史 prompt，供 `/` 补全历史）与 `agent.timeline.search.request`（`messages.ts:2280-2288`（search）、`:2288-2296`（list_prompts））。

---

## 7. 权限

### 7.1 `AgentPermissionRequest` 形状

`mapPermissionRequest`（`.../agent/providers/acp-agent.ts:4913-4948`）给出 ACP 的规范化形态：

```ts
{
  id: string;                                  // 权限请求 id（随机 uuid，ACP 侧生成）
  provider: string;
  name: string;                                // 工具/toolCall 名
  mcp?: {...};                                 // 来自 MCP 时附带
  kind: "tool" | "mode";                       // switch_mode 类请求 → "mode"
  title: string;
  detail?: ToolCallDetail;                     // 复用工具卡详情渲染
  actions: { id: string; label: string; behavior: "allow" | "deny" }[];
  metadata: { toolCallId, rawRequest, options }; // options 是 provider 原始选项
}
```

（`AgentPermissionRequest` 在 `agent-sdk-types.ts`；ACP 采用 `actions` 数组 —— **选项集由 provider 定义，Paseo 不做跨 provider 归一**，`behavior` 只做 allow/deny 二分。）

快照里也能读到：`AgentSnapshotPayload.pendingPermissions: AgentPermissionRequestPayload[]`（`messages.ts:1068`），所以**重连/新建 handle 后不必依赖事件也能恢复待审批列表**（`handle.pendingPermissions`，`index.ts:500`）。

### 7.2 `respondToPermission` 精确参数

**门面**：`handle.respondToPermission({requestId, response})`（`index.ts:525`，`PaseoAgentRespondToPermissionOptions` `:367-370`）。

**wire**：`agent_permission_response {agentId, requestId, response}`（`daemon-client-core.ts:7290-7301`）。

`AgentPermissionResponse` 是**按 `behavior` 判别的联合体**（`messages.ts:646-661`）：

```ts
| { behavior: "allow"; selectedActionId?: string;
    updatedInput?: Record<string, unknown>;        // provider 私有：改写工具入参
    updatedPermissions?: AgentPermissionUpdate[] } // allow 后可追加常驻规则
| { behavior: "deny";  selectedActionId?: string;
    message?: string;                              // 给 agent 看的拒绝理由
    interrupt?: boolean }                          // deny + interrupt → provider 取消当前回合（ACP: acp-agent.ts:3029-3032）
```

**校验规则（ACP）**：`selectedActionId` 必须存在，且其 `kind.startsWith("allow")` 推导出的 behavior 必须与 `response.behavior` 一致，否则抛
`ACP permission action '<id>' does not exist or does not match '<behavior>' behavior`（`acp-agent.ts:3002-3010, 4951-4960`）。无匹配 → 等价"取消"（`:3014-3021`）。

**返回值与错误**：
- 门面 `respondToPermission` 是 **fire-and-forget**（`sendSessionMessage`），不返回 ack、不抛业务错误（连不上时抛 `Transport not connected (...)`，`daemon-client-core.ts:2589-2605`）。
- 需要确认时用 `client.respondToPermissionAndWait(agentId, requestId, response, timeout=15000)` → `agent_permission_resolved`（`daemon-client-core.ts:7683-7700`）；服务端在现代连接上会回 `agent_permission_resolved {agentId, requestId, resolution}`（`.../session.ts:6149-6157`）。
- 未知 requestId → provider 抛 `No pending permission request with id '<id>'`（`acp-agent.ts:2995-2998`）。

### 7.3 超时 / 取消行为

- **没有权限超时**：ACP 侧只是把 promise 挂在 `pendingPermissions` Map 里等（`acp-agent.ts:3280-3290`），没有 timer。
- 取消路径：`interrupt()` → `cancelPendingPermissions()`（`acp-agent.ts:3060`）；关闭会话时同样先 `cancelPendingPermissions()`（`:3219`）。
- provider 侧 `deny + interrupt` 会显式 `connection.cancel({sessionId})`（`:3029-3032`）。
- 客户端侧：daemon 的 `wait_for_finish` 把"有待审批"映射成 `status:"permission"`（`.../session.ts:10538-10547`），所以 `run()` 会在需要审批时提前返回，而不是干等到超时。
- 自动通过：`options.auto_accept`（`acp-options.ts:5-6`）或 mode 级 unattended（`AGENT_MODE_PERMISSION_TIERS` / `isUnattended`，`agent-types.ts:76-87`）。

---

## 8. 工作区 / 项目 / cwd

### 8.1 三层对象

| 对象 | 含义 | 关键字段（以 wire schema 为准） |
| --- | --- | --- |
| **project** | 一个目录/仓库（daemon 全局） | `projectId, projectKey?, projectDisplayName, projectCustomName?, projectRootPath, projectKind: "git"\|"non_git"\|"directory"`（`WorkspaceProjectDescriptorPayloadSchema`，`messages.ts:5095-5112`） |
| **workspace** | project 上的一个工作区（worktree / local checkout / directory） | `id, projectId, projectDisplayName, projectRootPath, workspaceDirectory?, workspaceKind: "directory"\|"local_checkout"\|"checkout"\|"worktree", name, title?, branch?, baseBranch?, setupStatus?, worktreeSlug?, pinnedAt?`（`WorkspaceDescriptorPayloadSchema`，`messages.ts:4883-4960`） |
| **agent** | 在某个 cwd 上跑的会话 | `id, cwd, workspaceId?, provider, model, currentModeId, availableModes, pendingPermissions, …`（`messages.ts:1041-1089`） |

### 8.2 API

```ts
api.projects.list({sync?})          // → {projects: [...]}（project.list.request/response）
api.projects.subscribe(handler)     // 监听 project.update
api.workspaces.list({filter?, page?, subscribe?})
api.workspaces.ref(idOrHandle)      // 不发 RPC
api.workspaces.open(cwd | {cwd})    // → PaseoWorkspaceHandle
api.workspaces.create({source, agent?, title?, metadata?, background?, idempotencyKey?})
api.workspaces.archive(idOrHandle)
api.workspaces.subscribe(handler)
```

（`index.ts:917-946, 262-286`）

- `workspaces.open("</abs/path>")` → `open_project_request {cwd}`，**纯 lookup/创建**：`cwd` 只用于解析工作区，后续一律用返回的 `workspace.id`（`messages.ts:3191-3195`、`.../session.ts:8401-8412`）。
- `openProject` 的 RPC timeout = `0`（无限等），因为可能卡在 checkout gate（`daemon-client-core.ts:3597-3609`）。

### 8.3 cwd 与 agent 的关系

- agent 的持久化路径按 **cwd** 派生，与 workspace id 无关（`docs/architecture.md:413`）。
- 同一 cwd 上可以有多个 workspace（`directory` 与 `local_checkout` 并存），目录派生的状态（git status/diff）按 `(serverId, cwd)` 共享，workspace 自有状态按 `workspaceId` 独立（`docs/architecture.md:414-430`）。
- 创建 agent 时：**cwd 决定 provider 子进程 cwd**（`acp-agent.ts:3541`）；workspace 只是 UI/归属/生命周期容器。
- `workspaces.create({agent})` 时若省略 agent.cwd，会用 workspace 的实际目录并在内部换算相对路径（`.../client/src/creation/index.ts:60-90`、`relativeDirectory` `:248-259`）。

**给插件的建议**：cwd 始终传**绝对路径**；需要归属到某 workspace 时额外传 `workspaceId`；不要用 `git`/`worktreeName`（已移除）。

---

## 9. 多 host、多连接、进程存活

### 9.1 `PaseoHostActions` 概念

```ts
api.hosts: {
  list(): Promise<HostDirectory>;                 // self + hosts[]
  observe(): OwnedSubscription<HostDirectory>;
  add({connection, label?, metadata?, sourceKey?}): Promise<HostSummary>;
  update(registrationId, {label?, metadata?, enabled?, connection?, replaceIdentity?}): Promise<HostSummary>;
  remove(registrationId): Promise<void>;
  client(serverId): Promise<PaseoApi>;            // 路由到另一台 daemon 的 API
}
```

（`.../client/src/hosts/index.ts:9-16`、`protocol/src/hosts.ts:5-42`）

- host 注册表 **属于 daemon**（`$PASEO_HOME/hosts.json`），不是 app 的"已保存连接"（`docs/connected-hosts.md:3-8`）。
- 每个 enabled 注册拥有 1 条物理 daemon 链路，被状态监控与所有 routed API scope 共享；每个 scope 在对端是一个隔离的虚拟 session（`docs/connected-hosts.md:16-20`）。
- 能力 gate：`server_info.features.connectedHosts` / `hostMultiplexing`（`messages.ts` features 列表）。路由帧走 `hosts.route.*` 消息与二进制帧（`host-target.ts` + `hosts/index.ts:18-120`）。
- **对 DSH 的含义**：需求是"一个插件连一个 Paseo daemon"。多 host 只在"用户已有多台 Paseo"时才用得上；`hosts.client(serverId)` 能直接拿到远端 `PaseoApi`，不必自己实现多路复用。

### 9.2 单 daemon 多连接是否安全

**安全，且是设计目标。**

- 逻辑 session 可包含多条物理 socket；同一 clientId 允许同时存在（多标签页、直连+relay 并存）（`docs/architecture.md:278, 289`）。
- 服务端按 source 分发：`emitForSource`、`ownedSubscriptions`、`delivery.currentSource` 等机制把订阅和回复绑定到正确的 socket（`.../session.ts:1687-1698`、`6149-6157`）。
- 订阅是"owned"的：`OwnedSubscription` 有 `ready`/`release`/`subscriptionId`（`.../client/src/connection/index.ts:16-58`、`owned.ts`），释放是真 RPC（`connection/index.ts:29-35`）。
- 能力协商是 per-source 的（`capabilities` 在 hello 里按连接发送，`daemon-client-core.ts:8270-8295`），所以新旧客户端可共存。

**注意**：不要用同一个 `clientId` 伪装成不同用户；`clientId` 用于日志/来源识别与 `daemon.clients.list`（`messages.ts`）。插件应生成稳定但唯一的 `clientId`。

### 9.3 DSH 关掉后 agent 是否继续跑

**继续跑。**

- agent 进程由 daemon 管理，与客户端连接无关；`docs/architecture.md:354` 明确 "Creation is owned by the daemon across socket lifetimes"。
- 客户端断开只影响订阅与推送；agent 的 turn 继续，历史继续写 `paseo.db`。
- 唯一会回收 runtime 的是 daemon 自己的策略：**idle runtime cleanup**（默认 1 小时空闲后释放 provider 进程、保留 agent 记录与会话，下次 prompt 自动 resume）——可用 `agents.idleRuntimeCleanup: false` 关闭（`docs/agent-lifecycle.md:49-56`、`persisted-config.ts:399`）。
- daemon 重启后是否恢复 agent：默认**不恢复**，需 `agents.resumeOnStartup: true`（`docs/agent-lifecycle.md:17-28`、`persisted-config.ts:400`）。
- 所以插件的 UI 必须能表达"DSH 里看不见了，但 agent 还在跑/还在等审批"——重新连上后靠 `fetchAgents` + `pendingPermissions` + `timeline.refetch` 复原即可。

---

## 10. 版本、能力 gate、许可

### 10.1 npm 版本对齐规则

| 事实 | 值 / 出处 |
| --- | --- |
| 4 个包同版本发布：`@getpaseo/client`、`protocol`、`server`、`cli` 都是 `0.20.2` | `npm view <pkg>@0.20.2 version` |
| dist-tags：`latest = 0.20.2`、`beta = 0.20.2`、`canary = 0.19.1-canary…` | `npm view @getpaseo/client dist-tags` |
| client 对 protocol/relay 是**精确版本**（`"0.20.2"`，非 `^`） | `npm view @getpaseo/client@0.20.2 dependencies` |
| server/cli 对 client/protocol/server 也是精确版本 | `npm view @getpaseo/server@0.20.2 dependencies`、`@getpaseo/cli` 同 |
| 结论 | client 与 daemon 必须**同代**（同一 minor 的同一 patch 最稳）；跨 patch 靠下面的协议约定兜底 |

**协议约定（不是 semver 承诺）**（`docs/protocol-compatibility.md:9-22`）：
- 新字段一律 `.optional()`，永不删字段、永不把 optional 变 required、永不收窄类型；
- 未知字段忽略（wire schema 无 `.strict()`）；数组里的未知 variant 只丢该元素（`safeParseSkippingUnknownVariants`）；
- 每个兼容 shim 带 `// COMPAT(name): added in vX, remove after <date>`；
- `hello` 协商：daemon 接受"从最低版本到更新版本"的 client protocolVersion，取双方最大值的较小者，回报 `server_info.protocolVersion`（optional）。

**实践建议**：插件把 `@getpaseo/client` 与（如果自己拉起）`@getpaseo/cli`/`@getpaseo/server` 锁到**同一个精确版本**，并在运行时对比 `server_info.version` 与 `server_info.protocolVersion`。

### 10.2 `server_info.features` 能力 gate（插件真正需要的子集）

`server_info` 载荷（`protocol/src/messages.ts:4279-…`），`features` 是**全 optional boolean**（134 个键，见 `messages.ts` features 对象；抽取自源码）。插件必须 gate 的：

| feature | 用途 | 缺省时的行为 |
| --- | --- | --- |
| `providersSnapshot` | `providers.snapshot()` | 老 daemon 无快照 → 只能 listModels/listModes |
| `providersSnapshotCwd` | `snapshot({cwd})` | 忽略 cwd |
| `creationLifecycle` | 新创建流程（`agent.create.request`） | 回落 legacy `create_agent_request` |
| `agentRequestReceipts` | `send` 回 receipt（queued 等） | 无 receipt |
| `ownedSubscriptions` | 订阅所有权/`ready` | 走 legacy 广播订阅 |
| `selectiveAgentTimeline` | 按 viewed set 收 stream | 收全部（流量大） |
| `timelineRewindOperations` | 应用 `rewind` | 只能靠 `replacement` 重建 |
| `agentBackgroundWork` / `agentBackgroundWorkStop` | 后台任务 UI | 不可用 |
| `agentMessageQueue` / `nonAgentMessageQueue` | `handle.queue` | 不可用 |
| `entityMetadata` | `setMetadata` / `create({metadata})` | 抛错 |
| `agentConfigApply` | 原子改 model+mode+thinking+options | 用 4 个单字段 RPC |
| `providerInstallation` | 安装/版本探测 | 只有 `listAvailable` 布尔 |
| `providerOptionControls` | `listControls` | 回落 deprecated `listFeatures` |
| `agentThinkingUpdate` | `setAgentThinkingOption` | 不可用 |
| `connectedHosts` / `hostMultiplexing` | 多 host | 不可用 |
| `binaryChunkingV1` / `frameCodecs` | 大帧分块/压缩 | 不启用（`daemon-client-core.ts:8919-8934`） |
| `wholeTurnTimeline` | `refetch({wholeTurns})` | 忽略 |
| `pluginTimelineItems` | 第三方时间线条目 | 不发 |

**gate 纪律（来自 `ref/paseo/CLAUDE.md` 与 `docs/protocol-compatibility.md`）**：**只 gate 一次**（收到 `server_info` 时判定并缓存），不要在每条消息里做防御分支；缺失能力时"要么跑，要么提示升级 host"，不要写降级路径。

### 10.3 版本探测/漂移

- `server_info.version`（opaque string，`messages.ts:4274-4279`）、`server_info.serverId`（必填）、`protocolVersion`（optional）。
- `daemon.clients.list.request` 可看已连接客户端（`daemon-client-core.ts:2249-2259`）。
- `appVersion` 的历史坑：**早于 0.1.45 的 app 只认 `claude/codex/opencode`**，其它 provider 会被 daemon 从目录里隐藏（`.../server/session.ts:378-408, 2669-2681`）。现代 `@getpaseo/client` 默认 advertise `CLIENT_CAPS.allProviders`（`.../client/src/connection/index.ts:133-171`），所以**不传 appVersion 也能看到自定义 provider**；`docs/ad-hoc-daemon-testing.md:110-121` 的说法已过时（见 §11）。为兼容保守起见，仍建议传 `appVersion`（取插件 dependency 的 paseo 版本）。

### 10.4 许可与复用义务

- Paseo 仓库 `package.json` `license: "Apache-2.0"`（`ref/paseo/package.json:14`）；`LICENSE` 头部是 Apache-2.0 全文 + 第三方声明（`ref/paseo/LICENSE:1-16`）；4 个 npm 包 license 均为 `Apache-2.0`（`npm view`）。
- **Apache-2.0 义务**（对插件作者的实际影响）：
  1. 复制/修改 Paseo 源码分发时，保留版权与许可声明、附上 NOTICE 类文件；对本仓库而言 Paseo **没有独立 NOTICE 文件**（`ls NOTICE*` 为空），只有 `LICENSE` 头部的第三方说明；
  2. 修改过的文件需"携带显著变更说明"；
  3. 不得暗示 Paseo 作者为插件背书；
  4. 专利授权随 Apache-2.0 一起授予（含终止条款）。
- **实践**：插件**不要 vendored 复制 Paseo 源码**，而是以 `@getpaseo/client` 依赖方式引用（仅 API 调用，不构成衍生作品）；CI 的 ACP echo fixture 是 42 行自写脚本，与 Paseo 无版权关系（若要照抄请加注释注明来源与 Apache-2.0）。

---

## 11. 未确认

| # | 未确认点 | 为什么无法确认 |
| --- | --- | --- |
| U1 | `epoch` 的准确生命周期："每次 run 一个新 epoch"（`docs/architecture.md:407`）vs "历史创建时铸造一次"（`docs/timeline-sync.md:55`）**两份文档互相矛盾** | 代码层只看到 backend 用 `randomUUID()` 播种（`agent/timeline/internal/sqlite-backend.ts:613`、`memory-backend.ts:72`），未见 per-run 铸造点；需要跑真实 daemon 观察才定论。**保守做法：把 epoch 当不透明字符串，只在变化时重置本地副本。** |
| U2 | `agent_stream` 是否可能对同一 `messageId` 发送"重叠"文本（而不仅是纯 append） | coalescer 是纯 append（`agent-stream-coalescer.ts:269-291`），但**provider 适配层**（Claude/Codex/OMP）是否偶尔发累计文本未逐一核实；ACP 侧是 `agent_message_chunk` 明确增量（`docs/agent-stream-performance.md:19`）。**保守做法：按 `seqStart/seqEnd` 与 `messageId` 去重，append 后再用 `refetch` 校正。** |
| U3 | `list_available_providers_response` 的 `available` 判定是否包含"已登录" | 只能确认它调用 `host.listProviderAvailability()`（`.../session/provider/provider-catalog-session.ts:423-446`），未追到各 provider 实现；文档只说 "availability plus the entire catalog probe"（`docs/providers.md:206-215`）。**保守做法：可用性以 `snapshot().entries[].status` + `provider.installation.inspect` 为准。** |
| U4 | `appVersion` gate 是否仍会隐藏自定义 provider | 代码是 `supports(CLIENT_CAPS.allProviders) || appVersion>=0.1.45`（`server/session.ts:2669-2681`），而 `@getpaseo/client` 默认 advertise `allProviders`（`client/src/connection/index.ts:140`）→ 理论上无需 appVersion；但 `docs/ad-hoc-daemon-testing.md:110-121` 仍写"必须传"。未跑实验证伪。**保守做法：传。** |
| U5 | `fetchAgents()` 是否真的是"多数操作的前置握手" | `docs/ad-hoc-daemon-testing.md:137-139` 如此声明，但源码里 `sendInitialState()` 是空实现（`server/session.ts:2020-2022`），未找到硬性拒绝点。**保守做法：连上后立刻 `api.agents.list()`（成本极低）。** |
| U6 | ACP echo fixture 是否可能随包发布（某些构建变体） | `tsconfig.server.json:35` exclude 了 `src/server/daemon-e2e/**`，`files` 也不含该路径；但没有解包 tarball 验证。**保守做法：CI 自带 fixture。** |
| U7 | `handle.send()` 在 `interrupt` 语义下的"半截消息"行为 | 只确认 `activeTurnBehavior` 三值（`daemon-client-core.ts:715-722`），未验证 interrupt 后 provider 侧旧文本是否保留在时间线。 |
| U8 | 二进制帧（`binaryChunkingV1` / diff/terminal 帧）与 Node 传输的兼容细节 | 只确认能力协商与 codec 选择点（`daemon-client-core.ts:8919-8934`），未验证压缩 codec 与 `createHostTransportFactory` 的组合边界。 |

---

## 12. CI 跑真实 daemon 的最小步骤（命令级）

> 目标：GitHub Actions（ubuntu-latest）里用**真实 Paseo daemon + 一个自写 ACP echo agent**验证插件，不依赖真实 LLM、不需要任何 secret，全程确定性。
> 前置：Node 22.20.x（`actions/setup-node` with `node-version: 22.20.0`）。

```bash
# ---------- 0) 隔离环境 ----------
export RUNNER_TMP="${RUNNER_TEMP:-/tmp}/aaid-paseo"
export PASEO_HOME="$RUNNER_TMP/paseo-home"          # 关键：绝不碰 ~/.paseo（managed 模式仍会保留它）
export PORT_PASEO=6867                              # 端口走 config.json，不走 PASEO_LISTEN（见 §2.2/§2.3）
export DSH_HOME="$RUNNER_TMP/dsh-home"
mkdir -p "$PASEO_HOME" "$DSH_HOME" "$RUNNER_TMP/bin" "$RUNNER_TMP/work"

# ---------- 1) 装 paseo CLI（含 server） ----------
npm i -g @getpaseo/cli@0.20.2                        # 提供 bin `paseo` + @getpaseo/server 依赖
paseo --version                                      # 冒烟：确认 ESM + node 版本 OK

# ---------- 2) 写 config.json（端口 + 关 relay + 注册自定义 ACP provider） ----------
cat > "$PASEO_HOME/config.json" <<JSON
{
  "version": 1,
  "daemon": { "listen": "127.0.0.1:6867", "relay": { "enabled": false } },
  "agents": {
    "providers": {
      "echo": {
        "extends": "acp",
        "label": "Echo Agent",
        "command": ["node", "$RUNNER_TMP/bin/acp-echo-fixture.cjs", "$RUNNER_TMP/echo.pids"]
      }
    }
  }
}
JSON
# 注意：config.json 是 strict 的，拼错键 daemon 会直接拒绝启动（persisted-config.ts:337）

# ---------- 3) 放 ACP echo fixture（自写，42 行，见 §2.5） ----------
#   内容 = ref/paseo/packages/server/src/server/daemon-e2e/acp-echo-fixture.cjs 的等价实现
#   它把 pid 追加到 argv[2]，便于清理；对 initialize/session/new/session/prompt 回包

# ---------- 4) 启动 daemon（managed：CLI 自己 spawn detached 子进程并轮询 pid 锁到就绪） ----------
paseo daemon start --home "$PASEO_HOME" --timeout 60
paseo daemon status --home "$PASEO_HOME" --json      # 期望有 pid / listen
test -f "$PASEO_HOME/paseo.pid"                      # pid 锁已发布
test -f "$PASEO_HOME/local-credential"               # 本地凭据已写入（每次启动轮换）

# ---------- 5) 轻量连通性断言（不写 TypeScript 也能做） ----------
#   只断言"握手成功 + 拿到 server_info"：证明 daemon 活着、协议版本对得上、鉴权通过。
#   （provider 目录是否出现 echo 的等待放在步骤 6 的 waitForReady 里，因为首次探针要 5–15s。）
node - <<'JS'
const WebSocket = require('ws');     // 或 npm i ws@8.20.0
const ws = new WebSocket('ws://127.0.0.1:6867/ws');
ws.on('open', () => ws.send(JSON.stringify({
  type: 'hello', clientId: 'ci', clientType: 'cli', protocolVersion: 1,
  capabilities: { all_providers: true, owned_subscriptions: true },
  appVersion: '0.20.2',
})));
ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  // daemon → client 的帧统一包在 {type:"session", message:{...}} 里
  if (msg.type === 'session' && msg.message?.type === 'status'
      && msg.message.payload?.status === 'server_info') {
    console.log('server_info', msg.message.payload.version, msg.message.payload.features?.providersSnapshot);
    ws.close(); process.exit(0);
  }
});
setTimeout(() => { console.error('handshake timeout'); process.exit(1); }, 20000);
JS

# ---------- 6) 插件侧 e2e（用真实 SDK 跑一轮对话） ----------
#   node --expose-gc scripts/e2e-with-daemon.mjs
#   内部流程（对应本文 §1.3/§3.2/§4）：
#     createHostClient("127.0.0.1:6867", { localCredential: () => readLocalCredentialForTarget(PASEO_HOME,"127.0.0.1:6867") })
#     await client.connect()
#     const api = createPaseoApi(client)
#     await api.providers.waitForReady({ timeoutMs: 60_000 })          // 等 echo 变 ready
#     const h = await api.agents.create({ config: { provider: "echo/<model>" }, cwd: "$RUNNER_TMP/work" })
#     const sub = h.timeline.subscribe(e => ...); await sub.ready
#     const r = await h.run("ping", { timeoutMs: 30_000 })             // 期望 status==="idle" 且文本 "echo: ping"
#     await sub.release(); await api.dispose(); await client.close()

# ---------- 7) 收尾（无论成败） ----------
paseo daemon stop --home "$PASEO_HOME" || true
# 杀掉 fixture 子进程（daemon 正常停止会带走，但兜底）
[ -f "$RUNNER_TMP/echo.pids" ] && xargs -r kill < "$RUNNER_TMP/echo.pids" || true
```

**最小化变体（5 条命令，端口/配置全走 `config.json`）**：

```bash
npm i -g @getpaseo/cli@0.20.2
H=$PWD/.ci/paseo
mkdir -p "$H"
paseo daemon config set daemon.listen 127.0.0.1:6867 --home "$H"   # 首次会创建 config.json
paseo daemon start --home "$H" --timeout 60
node scripts/e2e-with-daemon.mjs                                   # 内部见步骤 6；内部用 readLocalCredentialForTarget 拿凭据
paseo daemon stop --home "$H"
```

> 注意：**不要**指望 `PASEO_LISTEN=... paseo daemon start` 生效——`managed` 启动会把 `PASEO_LISTEN`/`PORT` 从子进程环境删除（`config-environment.ts:5-59, 87-90`），只有 `paseo daemon run` 保留。

**必须遵守的 CI 纪律**（每条都有出处）：
1. **永不使用默认 home / 默认端口 6767**：会污染 runner（或开发机）上已有的 daemon；`ref/paseo/CLAUDE.md` 明确禁止重启 6767。
   （附带结论：`managed` 启动会剥离 `PASEO_LISTEN`/`PORT`，所以隔离端口**必须**写进 `config.json` 的 `daemon.listen`。）
2. 端口要么固定（如 6867）要么 `:0`；固定时先探测占用（`daemon.listen` 只能走 config，不能用 `--port`）。
3. 第一次 provider 探针要 5–15 秒，`waitForReady` 或轮询 `snapshot` 直到 `echo.status !== "loading"`（`docs/ad-hoc-daemon-testing.md:123-135`）。
4. `config.json` 是 strict：任何拼写错误都会让 daemon 启动失败——失败时先看 `$PASEO_HOME/daemon.log`。
5. daemon stop 必须放进 `if: always()`；同时兜底杀 fixture pid（fixture 的设计就是为这个，见 `acp-echo-fixture.cjs:1-7`）。
6. 不要在 CI 里用真实 provider（codex/claude/…）：需要登录与网络，且探针会拉起真实 CLI（`docs/ad-hoc-daemon-testing.md:163-165`）。

---

## 13. 三个最大集成风险

| 排名 | 风险 | 具体形态 | 缓解 |
| --- | --- | --- | --- |
| R1 | **门面 API 缺口迫使插件直连低层 client** | `createPaseoClient` 不含 `localCredential`/`transportFactory`/`clientType`（`index.ts:132-155`）；`PaseoAgentHandle` 没有 `setModel`/`setMode`/`setThinking`/`switchProvider`（§5.1）。要么放弃本地凭据认证、要么自己持有 `DaemonClient`，两条路都得写一层薄适配。 | 直接以 `createHostClient` + `createPaseoApi` 为基线（§1.3），并把"门面没有的能力"集中在 `paseo/low-level.ts` 一个文件里，避免门面与低层混用两份状态。 |
| R2 | **时间线是增量 + 双通道，本地副本容易与 daemon 分叉** | `agent_stream` 是 append 增量、会丢/会合批；权威性只在 `fetch_agent_timeline_request`；`epoch/replacement/rewind/gap/staleCursor` 五种失效信号都要处理（§4.3–4.5）；文档对 epoch 生命周期自相矛盾（U1）。 | 把"事件 → 行副本"做成纯 reducer，配 `lastSeq` 水位 + 三种 refetch（`tail` 初次、`after` gap、`before` 分页）；重连/恢复后无条件以 `after cursor=lastSeq` 对齐；不把 `agent_stream` 文本当全文。 |
| R3 | **自建 daemon 的生命周期与原生依赖** | 端口只能走 `config.json`（flag 已删，且 managed 启动会剥离 `PASEO_LISTEN`/`PORT`，见 §2.2）；home 必须隔离；每次启动轮换 `local-credential`；`node-pty` 是 native 且 npm 版**没有** paseo 的 patch（§2.6 坑 2）；Node ≥ 22.16 硬要求；daemon 重启默认不恢复 agent（`agents.resumeOnStartup` 默认 false）。 | **默认假设"用户已有 daemon"**，插件只做连接（`hosts.add` 或直连 `host:port`）；只有"一键安装/托管 daemon"时才用 `startDaemonInstance`，并把 home/port/日志/凭据轮换集中到一个 `daemon-supervisor.ts`；CI 用 §12 的隔离 home + echo provider。 |

---

### 附：本手册引用的关键常量速查

| 常量 | 值 | 出处 |
| --- | --- | --- |
| 默认 daemon 端口 | `6767` | `server/config.ts:40`、`persisted-config.ts:436` |
| 默认 home | `~/.paseo` | `server/paseo-home.ts:15` |
| 连接/握手超时 | `15_000 ms` | `client/daemon-client-core.ts:1450` |
| RPC 默认超时 | `60_000 ms` | 同上 `:1444` |
| `send` RPC 超时 | `150_000 ms` | 同上 `:1446` |
| 重连退避 | base `1500 ms`、max `30_000 ms` | 同上 `:1441-1442` |
| 心跳 | 10s，2 次失败判死 | 同上 `:684-689, 1460` |
| `run`/`waitForFinish` 默认超时 | `10 min` | `client/index.ts:116` |
| 时间线默认页 | 200 条 | `docs/architecture.md:407` |
| 文本合并窗口 | 60 ms（leading+trailing） | `agent-stream-coalescer.ts:4, 95-100` |
| 条目裁剪预算 | tool_call 64KiB / 其它 256KiB | `agent-timeline-content.ts:10-11` |
| daemon 启动就绪超时 | `600_000 ms` | `daemon-instance.ts:229`、`daemon-files.ts:69` |
| provider 目录刷新周期 | ~30 min | `docs/providers.md:235` |
