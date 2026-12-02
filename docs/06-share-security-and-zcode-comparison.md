# 分享 URL 根路径访问防御机制与 ZCode 分享体系深度对比

> **核心问题**：当 CYF 生成形如 `http://<ip>:<port>/s/<shareId>#<secret>`（或穿透域名）的链接并发给外部同事时，如果对方删掉路径直接访问 `http://<ip>:<port>/`，会不会看到本机全部会话？这与智谱 **ZCode（`zai-org/ZCode`）** 的分享/远控机制有什么本质区别？

---

## 一、访问 `ip:port/` 会泄露全部会话吗？—— CYF 四层隔离防御拆解

**结论：不会泄露。** 在局域网直连或标准 HTTP 反向代理/内网穿透环境下，外部访客即使截断 URL 直接访问 `http://<ip>:<port>/` 或探测后端接口，也会被网关硬性拦截在主控台之外，无法读取任何本地会话列表、对话原文或历史分享记录。

```mermaid
flowchart TB
    Visitor["外部访客 / 局域网同事"]
    RootReq["访问根路径 http://ip:port/"]
    ShareReq["访问专属链接 /s/shr_xxx#secret"]
    StaticShell["返回纯静态空壳 index.html (零业务数据)"]
    OwnerAPI["前端请求 /api/owner/discovery"]
    Guard["网关门禁 isRemoteOrProxiedRequest()"]
    Block403["HTTP 403 REMOTE_OWNER_RESTRICTED"]
    LockUI["前端降级渲染「主控台已受本机隔离保护」卡片"]
    GuestAuth["POST /api/guest/shares/:id/auth (#secret 不上送路径)"]
    ScopedToken["签发绑定单一 shareId 的 spg.* HMAC 令牌"]
    ShadowSession["仅访问脱敏后的受控影子分支会话"]

    Visitor --> RootReq
    Visitor --> ShareReq
    RootReq --> StaticShell --> OwnerAPI --> Guard
    Guard -- "非本机网卡 IP 或含外部代理头" --> Block403 --> LockUI
    ShareReq --> GuestAuth --> ScopedToken --> ShadowSession
```

### 第 1 层：静态空壳 SPA 与业务数据面彻底分离
- **实现位置**：`packages/gateway/src/server.ts`（静态资源托管与 SPA Fallback）
- 访问 `http://<ip>:<port>/` 返回的仅是编译后的纯前端静态壳（`index.html` + JS/CSS），**构建产物中不包含任何本地会话索引、对话内容或密钥**。
- 所有主机侧敏感能力（扫描 5 大 Agent 本地存储、读取完整对话、创建/删除分享、实时审计流、命令审批）全部收口在 `/api/owner/*` 命名空间下。

### 第 2 层：后端 `/api/owner/*` 网卡集合 + 代理头双重门禁（核心防线）
- **实现位置**：`packages/gateway/src/server.ts` 中的 `collectOwnLocalIpv4Set()`、`isRemoteOrProxiedRequest()` 与 `/api/owner/*` 前置中间件。
- 除独立校验 `X-CYF-Daemon-Token` 哈希的守护进程关停接口（`/api/owner/daemon/shutdown`）外，所有 `/api/owner/*` 请求均强制执行两项检查：
  1. **底层 Socket 来源 IP 校验**：提取 TCP 连接的 `socket.remoteAddress`，与当前机器自身的网卡地址集合（`127.0.0.1`、`::1` 以及 `os.networkInterfaces()` 枚举出的本机网卡 IPv4）比对。
     - **机主本机浏览器访问**：无论用 `127.0.0.1:4780` 还是本机局域网 IP 打开，来源地址均属于本机自身网卡 $\rightarrow$ **放行**。
     - **局域网其他设备访问**：例如同事从 `192.168.1.50` 访问你的 `192.168.1.88:4780`，`remoteAddress` 为对方 IP，不在本机集合中 $\rightarrow$ **立即返回 `403 REMOTE_OWNER_RESTRICTED`**。
  2. **内网穿透 / 反向代理转发头识别**：当使用 `cloudflared`、`ngrok`、Nginx、Caddy 或 Tailscale Funnel 等 HTTP 隧道时，虽然本地代理进程以 `127.0.0.1` 连入网关，但只要请求携带非回环的 `CF-Connecting-IP`、`X-Forwarded-For`、`X-Real-IP` 或 `Forwarded` 头，网关即判定为外部穿透流量并 **拒绝访问（`403`）**——除非机主显式配置了 `CYF_OWNER_TOKEN` 并在请求中携带匹配的凭证（SHA-256 常量时间比对）。

### 第 3 层：前端 403 拦截态自动降级展示
- **实现位置**：`apps/web/src/lib/api.ts` 与 `apps/web/src/components/OwnerStudioView.tsx`
- 当外部浏览器加载根路径 `/` 后请求 `/api/owner/discovery` 收到 `403` 时，前端状态标记 `remoteRestricted = true`，**直接阻断整个主控台组件树渲染**，转而展示独立的隔离拦截卡片（*“主控台已受本机隔离保护”*），仅提供一个输入框引导对方粘贴自己收到的 `/s/shr_xxx#secret` 链接跳转。

### 第 4 层：访客端 `/api/guest/*` 零枚举与单会话最小权限锁死
- **实现位置**：`packages/gateway/src/crypto-auth.ts` 与 `packages/gateway/src/server.ts`
- **无列表枚举接口**：`/api/guest/*` 下不存在任何列出活跃分享的路由，`shareId` 采用密码学随机数生成（`shr_<12位hex>`）。
- **URL `#fragment` 密钥防泄露**：24 字节高熵随机密钥挂在 `#` 号之后（`/s/<shareId>#<secret>`）。浏览器规范保证 `#fragment` **不会进入 HTTP 请求行**，从而避免密钥残留在反向代理 Access Log、网关日志或 `Referer` 头中；SQLite 账本仅存储 `SHA-256(secret)` 哈希值。
- **双因子换票与单会话绑定**：访客必须通过 `POST /api/guest/shares/:shareId/auth` 校验 `secret`（及可选口令 `passcode`），换取网关 HMAC-SHA256 签名的短效 `spg.*` 令牌；该令牌在载荷中硬编码绑定单一 `shareId`，无法跨分享横向越权，且受有效时长（TTL）与最大对话轮数配额双重约束。

---

## 二、公网穿透部署下的 3 个边界盲区与加固清单

基于对当前网关源码的安全审计，若计划将端口通过隧道暴露至**不可信公网**，需注意以下 3 个实现细节边界：

> [!WARNING]
> 若使用**四层纯 TCP 转发**（如 `frp` 的 `type = tcp`、`ssh -R`、`ngrok tcp`）而非七层 HTTP 反向代理，本机转发客户端连入 `127.0.0.1:4780` 时不会注入 `X-Forwarded-For` 等 HTTP 头，当前仅靠 Socket IP 与转发头检查将无法区分公网流量与本机访问。

| 序号 | 风险点定位 | 触发条件与绕过原理 | 推荐加固方案 |
| :--- | :--- | :--- | :--- |
| **1** | **四层纯 TCP 隧道无转发头漏判**<br>`server.ts` (`isRemoteOrProxiedRequest`) | `frp tcp` / `ssh -R` 直接转发原始 TCP 字节流，`socket.remoteAddress` 为 `127.0.0.1` 且无 `X-Forwarded-*` 头，网关误判为本机请求。 | 校验 HTTP `Host` 请求头：仅当 `Host` 属于 `localhost`、`127.0.0.1`、`[::1]` 或本机自身网卡 IP 时才视为本机直连；公网域名/公网 IP 的 `Host` 一律按远程请求拦截。 |
| **2** | **`X-Forwarded-For` 仅取首项 IP**<br>`server.ts` (`val.split(",")[0]`) | 若本机运行追加模式（Append）的 HTTP 反向代理，且未覆写客户端伪造头、也未注入 `CF-Connecting-IP` / `X-Real-IP`，攻击者发 `X-Forwarded-For: 127.0.0.1` 会拼成 `127.0.0.1, <公网IP>`，首项 `127.0.0.1` 会绕过非回环判定。 | 将 `val.split(",")[0]` 改为遍历 `X-Forwarded-For` 中的**每一项 IP**——只要存在任意一个非回环 IP（或格式非法项），即判定为远程代理请求。 |
| **3** | **`/api/owner/*` 共享宽松 CORS**<br>`server.ts` (`origin: "*"`) | `/api/*` 统一配置了 `Access-Control-Allow-Origin: *`。虽然外机直连会被网卡 IP 拦住，但若机主本机浏览器打开恶意站点，在缺乏浏览器 PNA 保护的环境下存在跨站请求 `127.0.0.1:4780/api/owner/*` 的风险。 | 仅对 `/api/guest/*` 开放跨域（或同源收敛），对 `/api/owner/*` 校验 `Origin` 头必须为空或匹配本机回环/本机局域网 Origin。 |

---

## 三、与智谱 ZCode（`zai-org/ZCode`）分享机制的全景对比

智谱开源的 AI 编程工作台 **ZCode** 围绕跨端与分享提供了三种机制：
1. **云端会话分享（`zcode.z.ai/cn/share`）**：导出上传静态会话回放链接；
2. **Remote Control（移动端远程控制）**：桌面端生成二维码/配对链接（`zcode.z.ai/remote/...`），通过官方云端中继（`webRemoteControlRelayV2`）在手机上远程查看进度并下发指令；
3. **Web 工作台模式（`zcode --web --host 0.0.0.0`）**：在本地或远程主机启动 Web 服务，自动生成 `http://<ip>:<port>/?token=<token>` 访问地址。

### 3.1 核心定位差异：两极之外的「受控跨人协作层」

```mermaid
flowchart LR
    subgraph ZCodeModes["ZCode 的两类能力边界"]
        ZStatic["云端会话分享 (只读静态快照：别人能看不能问)"]
        ZRemote["Remote Control / --web?token= (主人全权限遥控：能互动但不能发给外人)"]
    end

    subgraph CYFModes["CYF 的双模受控网关"]
        CTeam["分享给同事 TEAMMATE (免装免登可对话 + 隐藏私密历史 + 只读沙箱围栏 + 结论回流)"]
        CSelf["发给自己 SELF_REMOTE (纯本地自托管远控 + 零第三方云端中继 + 单会话锁死)"]
    end

    ZStatic -. "补齐受控对话与隐私裁剪" .-> CTeam
    ZRemote -. "去云端账号中继与最小权限收敛" .-> CSelf
```

### 3.2 六大维度深度对标表

| 对比维度 | 智谱 ZCode（`zai-org/ZCode`） | CYF（`cyfsh` · Chat Yourself） |
| :--- | :--- | :--- |
| **1. 核心产品形态与引擎侵入性** | **独立 AI 编程工作台（ADE）**：拥有自有桌面端/Web 端与运行时，日常开发需在 ZCode 会话体系内进行（跨 Claude Code / Codex 需走导入迁移）。 | **零侵入跨引擎协作网关**：无需改变终端习惯，自动扫描本机 **Claude Code / Codex / OpenCode / Dsh / CodeBuddy** 原生会话并按需派生分享。 |
| **2. 给同事分享的交互能力** | **纯静态只读回放**：分享链接仅用于浏览历史对话，产品/前后端同事**无法在页面上继续向你的本地 Agent 追问或碰撞方案**。 | **实时可交互影子分支**：同事点开网页无需安装客户端或登录账号即可直接与 AI 对话，底层运行在 Fork/无痕子会话中，**绝不阻塞或污染你的主会话**。 |
| **3. URL 凭证粒度与 `ip:port/` 防御** | **`--web` 为实例级全局钥匙（Master Token）**：`http://ip:port/?token=xxx` 挂在 Query 参数上，拿到该链接即可进入**完整 Web 工作台**，查看整个工作区与全部历史并拥有主人权限，不能外发给同事。 | **单次分享级最小权限（Per-Share Capability）**：`/s/shr_xxx#<secret>` 密钥置于 `#fragment` 不上送路径，换取的令牌**仅绑定单个派生分享**（含 TTL 与轮数上限）；访问根路径 `/` 的主控台 API 硬性拦截返回 `403`。 |
| **4. 历史上下文隐私脱敏** | **UI 与底层上下文 1:1 强绑定**：打开会话即暴露完整前序对话、试错吐槽与工具调用原文，不支持局部隐藏。 | **UI 可见历史与 AI 运行时记忆双层解耦**：支持 **盲盒胶囊（Mode A）**（同事界面 0 历史，AI 底层携带脱敏架构摘要作答）与 **按条勾选（Mode B）**，自动剥离敏感输出与内部 Thinking。 |
| **5. 权限沙箱与主人实时控场** | **单主人信任模型**：权限档位（确认 / 构建 / YOLO）跟随主工作区，Remote Control 强绑定同一 ZCode 账号且走官方云端中继，无外部访客隔离围栏。 | **身份感知动态降级 + 实时监工台**：同事端强制启用 **Fail-closed 只读围栏**（拦截 `.env`/私钥读取、`--strict-mcp-config` 剥离私密 MCP）；灰区命令（如 `npm test`）挂起推送主人审批，支持后台发 **私密交代（Whisper）** 控场。 |
| **6. 结束熔断与结论回流闭环** | 远控直接修改原会话状态；静态分享发出即单向脱节，无分支结论合并机制。 | **毫秒级 Kill Switch + `<cyf-handoff>` 回流**：点击「结束分享」瞬时切断访客连接（后续请求全 `403`），自动提炼结构化共识与待决问题 XML 卡片，一键粘回主会话继续编码。 |

---

### 3.3 什么时候选 ZCode，什么时候用 CYF？

1. **适合直接用 ZCode 的场景**：
   - 你希望使用一套集成桌面 GUI、内置终端与官方云端扫码中继（免自己配局域网或内网穿透）的一体化开发环境，且**自始至终只有你本人**在电脑和手机之间切换看长任务进度。
2. **必须用 CYF 的场景**：
   - **跨角色需求对齐 / 联调排障**：产品经理、前端/后端同事来问细节，你不想当“飞书 $\leftrightarrow$ 终端”人肉传话筒，想直接甩一个链接过去让对方自己问你的 AI，同时**隐藏你前几轮的吐槽和 `.env` 密钥**、防止对方乱改你本地代码，聊完一键把结论收回主会话；
   - **多 CLI 混合重度用户**：主力工具是原生的 Claude Code、Codex、OpenCode、Dsh 或 CodeBuddy，不想迁移工作流；
   - **纯私有化自托管手机远控**：希望通过局域网、Tailscale 或自建 `cloudflared` 在手机网页上远程操控本机 Agent（`发给自己` 模式），且**不希望任何代码上下文经过第三方厂商的云端 Relay 中继服务器**。
