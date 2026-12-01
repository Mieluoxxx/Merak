# Firebase 部署指南

Merak 支持两种官方 Firebase 部署方式，后端均采用 **PostgreSQL（Cloud SQL / 外部 Postgres / Supabase）+ Cloud Storage for Firebase（GCS）**：

1. **方案一：Firebase App Hosting（推荐）** — 同源全栈托管在 Cloud Run 上，原生支持 HTTP Cookie 与 `/ws` WebSocket，配置最简单。
2. **方案二：Firebase Hosting + Cloud Run** — 静态 SPA 托管在 Firebase Hosting CDN，API 请求通过 `firebase.json` Rewrite 转发至 Cloud Run（或通过 `VITE_API_BASE_URL` 跨域直连），并通过 `__session` Cookie 与无状态 WebSocket Ticket 完成鉴权与实时通信。

相关配置文件：
- [`apphosting.yaml`](../apphosting.yaml)
- [`firebase.json`](../firebase.json)
- [`.firebaserc.example`](../.firebaserc.example)
- [`.env.firebase.example`](../.env.firebase.example)

---

## 前置条件：准备数据库与 Firebase Storage

### 1. 对象存储（Cloud Storage for Firebase / GCS）

在 Firebase 控制台开启 Storage 后，记下默认 bucket 名称（通常为 `<PROJECT_ID>.firebasestorage.app` 或 `<PROJECT_ID>.appspot.com`）：
- 设置 `STORAGE_PROVIDER=gcs` 与 `GCS_BUCKET=<YOUR_BUCKET>`（也兼容 `FIREBASE_STORAGE_BUCKET`）。
- 在 Cloud Run / Firebase App Hosting 运行时，Merak 会自动使用服务账号的 **Application Default Credentials (ADC)**，只需确保运行服务账号具备目标 bucket 的 `roles/storage.objectAdmin` 权限，无需配置静态 JSON 密钥。
- 若在其他平台（或本地）连接 GCS，可设置 `GOOGLE_APPLICATION_CREDENTIALS` 或 `GCS_CREDENTIALS_JSON`。
- 本地配合 Firebase Storage Emulator 测试时，可设置 `STORAGE_EMULATOR_HOST=http://127.0.0.1:9199`。

### 2. PostgreSQL 数据库

Cloud Run / App Hosting 为无状态弹性容器，生产环境请勿使用本地 SQLite 文件，改用：
- **Cloud SQL PostgreSQL**：在 Cloud Run / App Hosting 配置 Cloud SQL 连接后，可通过 Unix Socket（`CLOUD_SQL_CONNECTION_NAME=<PROJECT>:<REGION>:<INSTANCE>`）或内网 VPC 连接；或
- **外部托管 PostgreSQL**（如 Supabase PostgreSQL / Neon）：直接填写 `DATABASE_URL`。

首次启动时若 `DATABASE_AUTO_MIGRATE=true`，服务端会自动创建全部表结构及 `pg_trgm` 搜索索引；也可预先执行 `DATABASE_URL=... pnpm db:push:pg` 或应用 [`supabase/migrations/0001_init.sql`](../supabase/migrations/0001_init.sql)。

---

## 方案一：Firebase App Hosting（单域名，推荐）

Firebase App Hosting 在同一域名下通过 Cloud Load Balancer 转发到 Cloud Run 容器，支持完整 Cookie 与原生 `/ws` 升级，无需 `__session` 限制或跨域 CORS。

### 1. 配置 Secret Manager 密钥

```bash
firebase apphosting:secrets:set merak-better-auth-secret
firebase apphosting:secrets:set merak-database-url
```

> `merak-better-auth-secret` 长度需不少于 32 位（可用 `openssl rand -base64 32` 生成）。

### 2. 调整 [`apphosting.yaml`](../apphosting.yaml)

编辑项目根目录 [`apphosting.yaml`](../apphosting.yaml)：
- 更新 `GCS_BUCKET` 为你的 Firebase Storage bucket。
- 将 `PUBLIC_BASE_URL`、`BETTER_AUTH_URL`、`WEB_ORIGIN` 更新为实际 App Hosting 域名（或绑定后的自定义域名）。
- 如需 Cloud SQL Socket，可补充 `CLOUD_SQL_CONNECTION_NAME` 环境变量并按需在控制台或 `apphosting.yaml` 绑定 VPC/Cloud SQL 实例。
- 注意：**不要**在 `apphosting.yaml` 中配置 `scripts.buildCommand`（避免 Firebase Node Buildpack 在重写 `package.json` 时剥离 pnpm monorepo `workspaces` 字段）；构建交给仓库默认 `pnpm build`，启动命令已由 `scripts.runCommand: node apps/server/dist/index.js` 指定。

> **关于多实例 WebSocket 协作**：Merak 当前的 WebSocket 房间订阅与实时广播保存在单进程内存 `WsHub` 中。`apphosting.yaml` 默认设置 `maxInstances: 1`，以保证所有在线协作者连接到同一实例并互相收到实时更新；若调高 `maxInstances`，请结合团队在线场景评估影响。

### 3. 创建并部署 App Hosting 后端

按照 Firebase 控制台或 `firebase apphosting:backends:create` 向导绑定 GitHub 仓库并触发部署。部署完成后检查 `GET https://<your-app>.hosted.app/api/health`。

---

## 方案二：Firebase Hosting + Cloud Run

如果希望静态资源由 **Firebase Hosting CDN** 分发、后端单独以 Docker 镜像部署到 **Cloud Run**，需注意 Firebase Hosting 的两条平台限制：
1. **Cookie 限制**：Firebase Hosting Rewrite 仅透传名为 **`__session`** 的 Cookie，其它 Cookie 均会被边缘节点剥离。
2. **WebSocket 限制**：Firebase Hosting Rewrite **不支持代理 WebSocket 连接（`/ws`）**，实时协作需直连 Cloud Run 的 `wss://` 域名，并配合短期 HMAC Ticket（`POST /api/ws-ticket`）完成握手认证。

Merak 已内置上述全部适配能力。

### 1. 部署后端容器到 Cloud Run

```bash
gcloud run deploy merak-server \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --max-instances 1 \
  --set-env-vars "NODE_ENV=production,TRUST_PROXY=true,SERVE_STATIC=false,DB_PROVIDER=postgres,STORAGE_PROVIDER=gcs,GCS_BUCKET=<YOUR_BUCKET>,FIREBASE_HOSTING_COOKIE=true,PUBLIC_BASE_URL=https://<PROJECT_ID>.web.app,BETTER_AUTH_URL=https://<PROJECT_ID>.web.app,WEB_ORIGIN=https://<PROJECT_ID>.web.app,CORS_ORIGINS=https://<PROJECT_ID>.web.app,https://<PROJECT_ID>.firebaseapp.com"
```

同时通过 Secret Manager 或 `--set-secrets` 注入 `BETTER_AUTH_SECRET`、`DATABASE_URL`（若使用 Cloud SQL，再加 `--add-cloudsql-instances` 与 `CLOUD_SQL_CONNECTION_NAME`）。

记下 Cloud Run 生成的服务域名（例如 `https://merak-server-xxxxx-uc.a.run.app`），为 Cloud Run 服务补充设置：

```bash
gcloud run services update merak-server \
  --region us-central1 \
  --update-env-vars "PUBLIC_WS_URL=wss://merak-server-xxxxx-uc.a.run.app/ws"
```

> 说明：开启 `FIREBASE_HOSTING_COOKIE=true` 后，Better Auth 会将会话 Cookie 命名为 `__session`，从而穿透 Firebase Hosting Rewrite；服务端会在 `/api/me` 中返回 `wsUrl`，前端自动先请求同源 `POST /api/ws-ticket`（携带 `__session`）换取 60 秒有效的无状态签名票据，再建立 `wss://<cloud-run-host>/ws?ticket=...` 直连。

### 2. 检查 [`firebase.json`](../firebase.json) 并部署前端

复制 `.firebaserc.example` 为 `.firebaserc` 并填入你的项目 ID：

```bash
cp .firebaserc.example .firebaserc
```

确认 [`firebase.json`](../firebase.json) 中的 `serviceId`（默认 `merak-server`）与 `region`（默认 `us-central1`）与 Cloud Run 服务一致：
- `/api/**`、`/mcp`、`/mcp/**`、`/ui-sdk/**` Rewrite 到 Cloud Run。
- 其余路径回落到 `/index.html` 支持前端 SPA 路由。

构建并发布 Hosting 静态站点：

```bash
pnpm build
firebase deploy --only hosting
```

### 可选变体：前端纯静态托管，直接跨域请求 Cloud Run

若文件上传体积或 API 耗时需要绕过 Firebase Hosting 60 秒请求限制，也可不依赖同源 Rewrite，直接让浏览器连接 Cloud Run 域名：
1. 构建前端时注入 `VITE_API_BASE_URL=https://merak-server-xxxxx-uc.a.run.app`（及可选 `VITE_WS_URL=wss://merak-server-xxxxx-uc.a.run.app/ws`）再执行 `pnpm build`。
2. 服务端设置 `CORS_ORIGINS=https://<PROJECT_ID>.web.app,https://<PROJECT_ID>.firebaseapp.com`、`WEB_ORIGIN=https://<PROJECT_ID>.web.app`，并在跨域使用 Cookie 时设置 `AUTH_COOKIE_SAMESITE=none`、`BETTER_AUTH_URL=https://merak-server-xxxxx-uc.a.run.app`、`PUBLIC_BASE_URL=https://merak-server-xxxxx-uc.a.run.app`。
