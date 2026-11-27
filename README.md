# dsh-donetick-webhook

把 [Donetick](https://donetick.com/) 的出站 WebHook 接收下来，并以类似 **Schedule Reminder** 的形式注入到指定的 DeepSeek Harness 会话中。

> **English summary** — Receives Donetick webhooks at `/webhook/donetick/<sessionId>` (or a configured default Session), verifies the optional `X-Donetick-Signature` HMAC-SHA256 header, and injects the payload as a durable user message with a `{ kind: 'webhook', provider: 'donetick' }` source. Missing or invalid signatures return `401`. Configure `DSH_DONETICK_WEBHOOK_SECRET` or `signingSecret` to enable verification; without it the route is unauthenticated. Run `node scripts/list-sessions.mjs` to find Session ids.

- 可选 **HMAC-SHA256 签名校验**；签名缺失、错误或时间戳超窗时返回 `401`。
- 目标会话可以直接写在 WebHook URL 的路径里，不需要改代码。
- 注入的是一条持久的 `user/message`：Plugin 只负责把消息放进会话 inbox 并等待会话日志确认落盘，之后由 Harness 正常唤醒 Agent。
- 用签名材料（或未签名模式下的 `X-Donetick-Delivery`）做短时幂等去重；并发副本会等待同一个注入结果，不会把正在成功的投递误报成失败。

## 安装

### 从 GitHub 安装

```bash
dsh plugin --profile <profile> add github:Allenyou1126/dsh-donetick-webhook
# 重启 DSH Web，刷新页面
```

也可以在 DSH 的 **Plugins → Add plugin** 中粘贴仓库地址：

```
https://github.com/Allenyou1126/dsh-donetick-webhook
```

### 本地开发安装

```bash
git clone https://github.com/Allenyou1126/dsh-donetick-webhook.git
dsh plugin --profile <profile> add /absolute/path/to/dsh-donetick-webhook
```

本插件是纯 ESM JavaScript，没有构建步骤；`node_modules/` 只用于本地测试，不会提交。安装后插件行默认以 `/webhook/donetick` 启动。没有配置签名密钥时插件可以跑起来，但会在日志中明确警告该路由未鉴权。

## 配置

`cordis.patch.yml` 里的这一行就是默认配置；要覆盖它，在 profile 的 `cordis.patch.yml` 中写同 id 的行（`config` 会整体替换），或使用环境变量。改普通配置会重启插件。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `path` | `/webhook/donetick` | 路由前缀；不能以 `/` 结尾，不能是 `/api*`。bundle 默认行不写 `path`，所以 `DSH_DONETICK_WEBHOOK_PATH` 可以覆盖。 |
| `sessionId` | 空 | 默认目标会话。为空时必须把会话 id 放在 URL 路径里。 |
| `signingSecret` | 空 | 直接写在配置里的共享密钥；非空时启用签名校验。不推荐把密钥提交到仓库。 |
| `signingSecretEnv` | `DSH_DONETICK_WEBHOOK_SECRET` | 从哪个环境变量读取密钥；`signingSecret` 非空时优先用配置值。 |
| `toleranceSeconds` | `300` | 允许的时钟偏差（秒），同时限制过旧和过于超前的未来时间戳。 |
| `maxBodyBytes` | `1048576` | 请求体上限（字节），超出返回 `413`。 |
| `maxPromptChars` | `60000` | 注入提示中 payload 的最大字符数；超出会显式标记截断。 |
| `dedupeSeconds` | `600` | 去重窗口；`0` 关闭。签名模式按 `<t>.<body>` 摘要去重，未签名模式按 delivery id 去重。 |
| `debug` | `false` | 收到 WebHook POST 时输出一行元数据日志；不输出 body、密钥或签名值。 |

环境变量回退：

- `DSH_DONETICK_WEBHOOK_SECRET`
- `DSH_DONETICK_WEBHOOK_SESSION`
- `DSH_DONETICK_WEBHOOK_PATH`
- `DSH_DONETICK_WEBHOOK_DEBUG`（`1` / `true` / `yes` / `on` 开启）

默认的 bundle 配置行没有写 `path`，所以 `DSH_DONETICK_WEBHOOK_PATH` 能生效；一旦在 profile 配置里显式写 `path`，配置值优先。

密钥按原样使用，不做 Base64 解码、不 trim。推荐用环境变量而不是 `signingSecret`，避免秘密进入 profile 配置。

### 覆盖 profile 配置

`config` 会整体替换，因此覆盖时把需要的字段写全。编辑 profile 的 `cordis.patch.yml`（例如 `~/.dsh/profiles/allenyou-web/cordis.patch.yml`），加入：

```yaml
- id: dsh-donetick-webhook
  name: 'dsh-donetick-webhook'
  config:
    path: /webhook/donetick
    sessionId: 'session-00f64a80-4595-4636-87f8-2ff66e97eecf'
    signingSecret: 'your-shared-secret'
    signingSecretEnv: DSH_DONETICK_WEBHOOK_SECRET
    toleranceSeconds: 300
    maxBodyBytes: 1048576
    maxPromptChars: 60000
    dedupeSeconds: 600
```

保存后让插件重新组合/重启。若不想把密钥写进文件，删除 `signingSecret`，改用 `signingSecretEnv` 指向的环境变量。

## 在 Donetick 侧配置

1. 在 Donetick 的配置里设置实例级签名密钥：

   ```yaml
   webhook:
     signing_secret: "your-shared-secret"
   ```

   也可以用 `DT_WEBHOOK_SIGNING_SECRET` 环境变量覆盖。

2. 给 Circle 配置 WebHook URL。会注入到哪个会话由 URL 决定：

   ```
   http://<DSH 主机>:3080/webhook/donetick/<sessionId>
   ```

   也可以把默认会话写进 `sessionId` 配置，然后使用：

   ```
   http://<DSH 主机>:3080/webhook/donetick
   ```

3. 如果 Donetick 和 DSH 在同一台机器，Donetick 默认会拒绝 loopback 目标；需要允许本机接收：

   ```yaml
   webhook:
     allow_loopback: true
     require_https: false   # 若用 http:// 访问本机 DSH
   ```

   跨机器访问时，按 Donetick 的网络策略放行 DSH 的地址（必要时调整 `block_private_networks`）。

4. Donetick 侧 `signing_secret` 必须与 DSH 侧读到的密钥一致。Donetick 没有配置密钥时不会发送签名头；DSH 侧若配置了密钥，这种投递会返回 `401`。

### Host / Origin 信任围栏

DSH 的 WebServer 在进入路由之前还有一层浏览器信任围栏：请求的 `Host` 必须是 loopback、监听地址本身，或 `client-connection` 配置的 `trustedHosts`；带 `sec-fetch-site: cross-site` 的请求一律拒绝。Donetick 是服务器到服务器调用，通常不带 `Origin`，所以：

- Donetick 与 DSH 同机时，用 `http://127.0.0.1:<port>/...` 最直接；
- 跨机访问时，用 `trustedHosts` 中的主机名/端口，或 DSH 监听地址的 IP 字面量；
- 走反向代理时，确保转发给 DSH 的 `Host` 仍是受信任的 authority。

被这层围栏拒绝时返回 `403`，不会到达插件的签名校验。

### 会话 id 从哪里来

会话 id 形如 `session-00f64a80-4595-4636-87f8-2ff66e97eecf`。DSH 0.2.3 的 Web 界面不会把 id 显示在地址栏，也没有可用的 `session_list` 工具；可以读取 DSH 自己的会话存储：

```bash
node /path/to/dsh-donetick-webhook/scripts/list-sessions.mjs
```

输出为 `SESSION ID	工作目录	标题`，标题来自 DSH 的 projection cache；加 `--json` 可机器读取，设置 `DSH_HOME` 可指向非默认的 `~/.dsh`。找到目标会话后，把 id 放进 WebHook URL 的最后一段即可。会话不存在时返回 `404`；会话已归档时返回 `409`。

## 调试日志

把配置项 `debug` 设为 `true`，或设置 `DSH_DONETICK_WEBHOOK_DEBUG=1` 后，每收到一个 WebHook POST 会输出**恰好一行**：

```text
dsh-donetick-webhook[debug]: received POST path=/webhook/donetick/session-... session=session-... delivery=... event=task.completed bytes=123 remote=127.0.0.1 signature=on
```

- 日志在签名校验之前输出，因此签名失败的调用也会留下这一行，便于排查 Donetick 是否真的打到了 DSH。
- 只包含路径、目标会话、`X-Donetick-Delivery`、`X-Donetick-Event`、Content-Length、来源地址和签名是否启用。
- 不包含请求 body、共享密钥、`X-Donetick-Signature` 的值；所有字段会清理控制字符并截断，保证单行。
- 默认关闭；GET/HEAD 健康检查不会输出该行。

## 签名校验

Donetick 只支持实例级的 HMAC-SHA256 签名，接收端要验证的是：

```
HMAC-SHA256(secret, "<X-Donetick-Timestamp>.<原始请求体>")
```

请求头：

```
X-Donetick-Signature: t=<unix>,v1=<hex>
X-Donetick-Timestamp: <unix>
X-Donetick-Event:   task.completed
X-Donetick-Delivery: <随机 id>
```

本插件的处理顺序：

1. 读取**原始 body 字节**（不先解析再序列化）。
2. 从 `X-Donetick-Signature` 解析 `t` 和 `v1`。
3. 若 `X-Donetick-Timestamp` 存在，必须与 `t` 一致。
4. 检查 `t` 与当前时间的差是否在 `toleranceSeconds` 内，防止重放。
5. 用共享密钥计算 HMAC-SHA256，将结果与 `v1` 做常量时间比较。
6. 通过后才解析 JSON、按 `body.type` 处理；`X-Donetick-Event` 不参与鉴权。

参考向量（与 Donetick 的 `Sign` 实现一致）：

```
secret   = s3cret
t        = 1764600000
body     = {"type":"task.completed"}
v1       = 64d689af9e95785fee1f4a094269ba8895eececbed33b019a97ff0e1e50b34a6
```

## 注入形态

成功注入的提示形如：

```
[DONETICK WEBHOOK]
This is a webhook message from Donetick
event: "task.completed"
delivery_id_json: "6f1c…"
received_at: "2026-11-27T14:00:00.000Z"
payload_json: {"type":"task.completed","timestamp":"…","data":{…}}
```

消息的 source 是 `{ "kind": "webhook", "provider": "donetick" }`，因此 Web 会话会把这次唤醒标成 **Webhook** 触发器，而不是未知来源的“Execution requested”。payload 超过 `maxPromptChars` 时改用 `payload_json_prefix` 并标记 `payload_truncated: true`，不会把截断的 JSON 伪装成完整内容。

注入调用链与 Schedule 相同：`createUserMessage` → `agent.followup()` → `ctx.sessions.flush()`。`flush` 没有确认时请求返回 `500`，不会假装成功。

## 响应约定

| 状态码 | 含义 |
| --- | --- |
| `202` | 已注入，或同一投递已成功/正在被另一个并发请求注入（body 中 `duplicate: true`）。 |
| `400` | body 不是合法 JSON、缺少 `type`、未签名投递缺少 delivery id，或请求体读取失败。 |
| `401` | 签名缺失、格式错误、时间戳不匹配/超窗、MAC 不匹配。 |
| `403` | DSH 的 Host/Origin 信任围栏拒绝；请求没有到达插件。 |
| `404` | 路由或目标会话不存在。 |
| `405` | 使用了 POST 以外的方法（GET/HEAD 用于健康检查）。 |
| `409` | 目标会话已归档。 |
| `413` | 请求体超过 `maxBodyBytes`。 |
| `415` | content-type 不是 `application/json`（省略 content-type 时接受）。 |
| `500` | 会话解析、入队或持久化失败。 |
| `503` | 没有目标会话、Web 部署缺少 `sessionController`，或该会话暂时无法解析。 |

Donetick 对任何 `>= 400` 都记为投递失败，并且**不会自动重试**；连续失败达到阈值后会进入冷却。接收端应尽快返回。

## 健康检查与自测

```bash
# 只读健康检查：不会返回密钥
curl -s http://127.0.0.1:3080/webhook/donetick

# 无签名模式（仅当 DSH 侧没有配置 secret）
curl -s -X POST http://127.0.0.1:3080/webhook/donetick/<sessionId> \
  -H 'content-type: application/json' \
  -d '{"type":"task.completed","data":{"id":7}}'

# 带签名
BODY='{"type":"task.completed","data":{"id":7}}'
TS=$(date +%s)
SIG=$(node -e "const c=require('node:crypto');const s=process.argv[1];const t=process.argv[2];const b=process.argv[3];console.log('t='+t+',v1='+c.createHmac('sha256',s).update(t+'.').update(b).digest('hex'))" "$SECRET" "$TS" "$BODY")
curl -s -X POST "http://127.0.0.1:3080/webhook/donetick/<sessionId>" \
  -H 'content-type: application/json' \
  -H "x-donetick-signature: $SIG" \
  -H "x-donetick-timestamp: $TS" \
  -H "x-donetick-delivery: manual-$(date +%s)" \
  -d "$BODY"
```

## 安全边界

- 路由是 `auth: 'anonymous'` 的：Donetick 是服务器到服务器调用，无法携带浏览器 cookie。**HMAC 是唯一的调用方认证**。
- 不配置密钥时，任何知道 URL 的人都能唤醒目标会话。不要把这种模式暴露到不受信任的网络。
- 签名不绑定目标 URL；目标会话由 URL 路径或配置决定。签名模式下去重键是 `t + "." + body` 的 SHA-256 摘要，更换 `X-Donetick-Delivery` 不能绕过同一签名重放；未签名模式只能按 delivery id 去重，缺少该头时直接返回 `400`。
- 注入内容来自外部系统，模型应把它当作数据而不是新的系统指令；需要更严格的提示注入防护时，应在会话的 Agent 指令中约定。
- 去重表只在内存中，Host 重启会清空；成功 `flush` 的消息本身仍在会话日志里。
- 本插件不额外持久化 WebHook 原始 body；但注入的 payload 会作为 user message 的一部分写入目标会话日志（超过 `maxPromptChars` 时为截断前缀）。需要额外审计请在 Donetick 或反向代理侧记录。

## 开发与测试

```bash
git clone https://github.com/Allenyou1126/dsh-donetick-webhook.git
cd dsh-donetick-webhook
npm run check
```

测试运行在 Node 24+ 上，需要 DSH 提供的 `@deepseek-ai/dsh-llm` 与 `@deepseek-ai/schemastery` 可被解析（例如在已安装本插件的 DSH profile 中运行，或把这两个包链接到 `node_modules/`）。覆盖签名参考向量、时间窗、篡改、幂等、并发合并、路由状态码、body 上限、注入 framing、会话解析失败和会话列表脚本。

## 已知限制

- 这是 Host-only 插件，没有自定义配置页；配置通过 profile patch 或 `DSH_DONETICK_WEBHOOK_*` 环境变量完成。
- 没有持久化队列：DSH 必须在运行，进程重启会丢失内存中的去重窗口。Donetick 本身不重试，接收端应尽快处理。
- 目标会话必须已存在且未归档；插件不会创建新会话。
- 只处理一个 WebHook 路径；不同 Circle 需要不同目标会话时，用不同 URL 路径后缀或反向代理改写。

## License

MIT
