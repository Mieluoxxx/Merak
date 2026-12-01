# Supabase 部署指南

Merak 默认以内置 SQLite + 本地文件系统运行；当需要云端托管数据库与对象存储时，可将持久化后端切换为 **Supabase PostgreSQL + Supabase Storage**，继续保留 Merak 现有的 Hono 服务、Better Auth 会话认证、WebSocket 实时协作与 `/mcp` 服务端。

相关配置文件：
- [`.env.supabase.example`](../.env.supabase.example)
- [`supabase/config.toml`](../supabase/config.toml)
- [`supabase/migrations/0001_init.sql`](../supabase/migrations/0001_init.sql)

---

## 架构说明

| 组件 | 本地默认模式 | Supabase 模式 |
| --- | --- | --- |
| 数据库 | SQLite（`better-sqlite3`） | Supabase PostgreSQL（`pg` + Drizzle `schema.pg.ts`） |
| 全文检索 | SQLite FTS5 trigram | PostgreSQL `nodes_search` + `pg_trgm` GIN 索引 |
| 媒体存储 | 本地 `MEDIA_DIR` 目录 | Supabase Storage 私有 Bucket（默认 `merak-media`） |
| 认证系统 | Better Auth (`sqlite`) | Better Auth (`pg`)，继续复用现有表与 cookie |
| 备份策略 | SQLite 在线快照 | 由 Supabase 托管（后台管理页显示 Managed 状态） |

---

## 第一步：准备 Supabase 项目与 Schema

### 方式 1：使用 Supabase CLI（推荐）

```bash
supabase login
supabase link --project-ref <YOUR_PROJECT_REF>
supabase db push
```

[`supabase/migrations/0001_init.sql`](../supabase/migrations/0001_init.sql) 会创建：
- Better Auth 核心与组织表（`user`、`session`、`account`、`verification`、`organization`、`member`、`invitation`）
- Merak 工作区表（`app_settings`、`invite_codes`、`spaces`、`nodes`、`revision_blobs`、`node_revisions`、`media`、`media_refs`、`mcp_tokens`、`comment_threads`、`comment_messages`）
- 全文检索表 `nodes_search` 及 `pg_trgm` GIN 索引（若当前角色允许安装扩展）
- 为 `public` 下所有表启用 RLS，并对 `anon` / `authenticated` 角色回收权限，避免通过 Supabase Data API 直接暴露后端数据表

### 方式 2：使用 Drizzle 推表或启动自动建表

如果跳过 `supabase db push`，也可以：
1. 在保持 `DATABASE_AUTO_MIGRATE=true`（默认）时直接启动 Merak 服务端，服务会在连接就绪后自动执行幂等建表与 `pg_trgm` 索引检查；或
2. 执行 `DATABASE_URL=... pnpm db:push:pg` 手动同步 [`apps/server/src/db/schema.pg.ts`](../apps/server/src/db/schema.pg.ts)。

---

## 第二步：配置环境变量

复制并填写 [`.env.supabase.example`](../.env.supabase.example)：

```bash
cp .env.supabase.example .env
```

核心必填项：
- `DB_PROVIDER=postgres`（当配置了 `DATABASE_URL` 时也会自动识别为 `postgres`）
- `DATABASE_URL`：推荐使用 Supabase **Session Pooler**（端口 `5432`）或 **Direct Connection** 连接串。
  - 若使用自有自签证书或特殊 SSL 环境，可调整 `DATABASE_SSL=auto | require | no-verify | disable`。
- `STORAGE_PROVIDER=supabase`（同时配置了 `SUPABASE_URL` 与服务端密钥时也会自动识别）
- `SUPABASE_URL`：`https://<PROJECT_REF>.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY`（或新版密钥 `SUPABASE_SECRET_KEY=sb_secret_...`）
- `SUPABASE_STORAGE_BUCKET=merak-media`
  - 默认开启 `SUPABASE_STORAGE_AUTO_CREATE_BUCKET=true`，服务端首次访问 Storage 时若 bucket 不存在会自动创建私有 bucket；如希望手动管理 bucket，可在控制台预建名为 `merak-media` 的私有 bucket 并将该项设为 `false`。
- `BETTER_AUTH_SECRET`：至少 32 位随机密钥（可用 `openssl rand -base64 32` 生成）。
- `PUBLIC_BASE_URL` / `BETTER_AUTH_URL` / `WEB_ORIGIN` / `CORS_ORIGINS`：均设置为你的对外访问域名（HTTPS 反向代理环境务必开启 `TRUST_PROXY=true`）。

> **安全提示**：连接 `DATABASE_URL` 请使用 Supabase 提供的 `postgres`（或 `postgres.<PROJECT_REF>`）所有者账号，且**不要**将 `SUPABASE_SERVICE_ROLE_KEY` 暴露到前端环境变量（不要加 `VITE_` 前缀）。

---

## 第三步：部署应用容器或 Node 进程

Merak 作为单个全栈服务运行（Hono 托管 API、`/ws`、`/mcp`、`/ui-sdk/*` 与前端 `apps/web/dist`），可部署到任意支持持久化长连接（WebSocket）的容器平台，如 Fly.io、Railway、Render、Cloud Run 或自有 VPS Docker。

### Docker 启动示例

使用仓库根目录 [`Dockerfile`](../Dockerfile) 构建并运行：

```bash
docker build -t merak:latest .
docker run -d \
  --name merak \
  --env-file .env \
  -p 3000:3000 \
  merak:latest
```

### 本地对接 `supabase start` 验证

仓库内 [`supabase/config.toml`](../supabase/config.toml) 已预置 `db` 与私有 bucket `merak-media`：

```bash
supabase start
supabase db reset
pnpm build
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
SUPABASE_URL="http://127.0.0.1:54321" \
SUPABASE_SERVICE_ROLE_KEY="<local-service-role-key>" \
node apps/server/dist/index.js
```

启动后访问 `GET /api/health`，确认返回包含 `"status": "ok"`、`"dbProvider": "postgres"` 与 `"storage": "supabase"`。
