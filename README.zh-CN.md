<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/logo.png" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/logo-transparent.png" />
  <img alt="Merak" src="./assets/logo.png" width="120" />
</picture>

# Merak

**面向人类与 AI Agent 协同共创的自托管活态工作台——在一个空间里统一编排文档、白板、空间画布与可交互 HTML Artifact。**

[English](./README.md) · [简体中文](./README.zh-CN.md)

[![Release](https://img.shields.io/github/v/release/Mieluoxxx/Merak?style=flat-square&color=2383e2)](https://github.com/Mieluoxxx/Merak/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Mieluoxxx/Merak/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/Mieluoxxx/Merak/actions/workflows/ci.yml)
[![Docker](https://img.shields.io/badge/ghcr.io-Mieluoxxx%2FMerak-2383e2?style=flat-square&logo=docker&logoColor=white)](https://github.com/Mieluoxxx/Merak/pkgs/container/merak)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-448361?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![MCP v2](https://img.shields.io/badge/MCP-Streamable%20HTTP%20v2-191919?style=flat-square)](https://modelcontextprotocol.io/)

[核心资产](#五大原生资产类型) · [AI Agent 协同](#为-ai-agent-而生mcp-v2) · [快速开始](#快速开始) · [接入 MCP 客户端](#接入-ai-agentmcp-配置) · [系统架构](#系统架构) · [环境变量](#环境变量配置) · [自动备份与恢复](#内置自动备份与灾备恢复)

</div>

---

## 为什么选择 Merak？

大多数知识库只是在传统文档边上“挂”了一个 AI 对话侧边栏。**Merak** 从第一天起就按**人机协同工作台（Human–Agent Living Workspace）**来设计：

- **五类原生资产，同一棵目录树**：在一个工作区里统一管理富文本 Markdown 文档、Excalidraw 手绘白板、JSON Canvas 无限画布、沙箱可交互 HTML Artifact 与文件夹，并支持彼此跨节点链接与内嵌预览。
- **把 AI Agent 当作一等协作者**：原生提供 Streamable HTTP **MCP v2** 服务端（`/mcp`），内置 **18 个结构化工具**，支持渐进式省 Token 读取、单次批量建树、零 Token 媒体直传票据，以及服务端防重叠图表自动排版。
- **完善的人类控制护栏**：细粒度 Token 权限/空间/工具组隔离、一键**页面锁定**（`NODE_LOCKED`，禁止 Agent 写入）、乐观锁版本校验（`CAS`）、块级评论批注与全量版本历史回滚。
- **单进程极简自托管，亦支持云端平滑扩展**：编译为单个 Node.js 服务（REST API + WebSocket + MCP + 静态 React 前端），默认内置 **SQLite（WAL + FTS5 trigram 全文检索）** 与自动校验备份引擎——零外部依赖开箱即用；需要云端弹性部署时，可无缝切换为 **PostgreSQL（`pg_trgm`）** + **Supabase Storage** 或 **Cloud Storage for Firebase（GCS）**。

---

## 五大原生资产类型

Merak 的每个空间都通过 LexoRank 有序树组织五种原生节点类型：

| 资产类型 | 编辑器 / 引擎 | 适用场景 | 核心能力 |
| --- | --- | --- | --- |
| **文档** (`doc`) | BlockNote + 定制扩展 | 技术方案、ADR、Runbook、研究笔记 | 多栏排版（`:::columns`）、行内节点嵌入（`::embed`）、子页面卡片（`::child`）、KaTeX 数学公式（`$$`）、Shiki 代码高亮、悬浮目录 TOC、拖拽/粘贴传图、结构化页面属性与块级评论 |
| **手绘白板** (`excalidraw`) | Excalidraw | 架构图、流程图、系统草图 | 浏览器端完整手绘白板体验；Agent 可调用服务端 `layout_graph`（中英文感知、防重叠自动排版）或增量 `patch` 精准修改节点与连线 |
| **空间画布** (`canvas`) | React Flow (`@xyflow/react`) | 思维导图、项目看板、资料墙 | 兼容 JSON Canvas 节点（`text`、`group`、`link`、`file`），图片自动按原尺寸等比缩放，支持直接关联工作区内的任意页面与图表 |
| **HTML Artifact** (`html`) | CodeMirror 6 + 沙箱预览 | 交互式仪表盘、原型工具、可视化演示 | 左右/上下分屏实时预览，运行于 `<iframe sandbox="allow-scripts">`（无 `allow-same-origin`），自动注入 `/ui-sdk/*` 设计 Token、明暗主题同步与 `postMessage` 通信桥，无需外部 CDN |
| **文件夹** (`folder`) | 目录视图 | 按主题归类文档、白板与原型 | 顶部快捷新建各类型资产、子项元信息总览、拖拽重组层级顺序 |

### 工作台与协同体验

- **项目级权限协作（`Shared` 与 `Private` 空间）**：以单个项目（Space）为独立协作单元，通过 `space_members` 精细管理 `owner`、`editor`、`viewer` 三级角色。在任意页面右上角点击 **Share** 即可按邮箱邀请协作者加入单个项目（邀请他人加入 `private` 项目会自动升级为 `shared`），同一套项目权限贯通 Web 工作台、WebSocket 实时房间、媒体库与 MCP Token。
- **实时同步与并发保护**：通过 WebSocket（`/ws`）实时广播人类与 Agent 的每一次变更，清晰标注编辑者身份（人类 / Agent 与 Token 名称），并借助 CAS 版本校验与过期冲突提示条防止互相覆盖。
- **结构化页面属性**：支持 `text`、`select`、`multi_select`、`date`、`url`、`checkbox` 六种强类型属性，直接展示在页面顶部并纳入全文搜索索引，告别正文里杂乱的 YAML Frontmatter。
- **中英文全量全文检索**：默认基于 SQLite **FTS5 trigram** 索引（云端 PostgreSQL 模式下自动切换为 **`pg_trgm` GIN** 索引），同时检索标题、结构化属性与正文内容，随时通过全局命令面板（Command Palette）直达。
- **版本历史与回收站**：自动记录节点历史快照，支持 Diff 对比与一键恢复；节点删除进入回收站，可随时还原。
- **媒体库管理**：内容寻址存储（支持本地磁盘、Supabase Storage 与 GCS）、自动识别图片宽高、SSRF 安全防护的外链导入，以及孤儿（未引用）媒体文件清理。
- **桌面级与移动端原生体验**：侧边栏单焦点树导航、桌面客户端风格防误选 UI 控件、CSS `@container` 自适应编辑器、移动端独立布局与手势滑动抽屉，以及完整明暗主题切换。
- **内置实例管理后台**：在 **Workspace → Admin & Backups** 中直接切换注册策略（开放 / 仅邀请码 / 关闭）、签发 `MRK-XXXX-XXXX` 邀请码、触发与下载校验备份。

---

## 为 AI Agent 而生（MCP v2）

Merak 在 `/mcp` 端点提供符合最新规范的 **Streamable HTTP MCP 服务端**（`merak-mcp` v0.2.0）。全部 18 个工具均声明完整的 Zod `outputSchema`，并返回结构一致的 `structuredContent`。

```mermaid
sequenceDiagram
    participant H as 人类协作者 (Web 工作台)
    participant M as Merak 服务端 (/api, /ws, /mcp)
    participant A as AI Agent (Claude Code / Codex / Cursor)

    A->>M: get_workspace / search_workspace (紧凑目录与全文检索)
    A->>M: read_node(mode: "outline" → "slice") 渐进式按需读取
    A->>M: create_upload_ticket(files[]) 批量申请传图票据
    M-->>A: 返回一次性 5 分钟直传 URL
    A->>M: curl -F "file=@diagram.png" (零 LLM Token 消耗)
    A->>M: create_nodes / edit_doc / edit_excalidraw (携带 expectedVersion)
    M-->>H: WebSocket 实时推送更新并展示 Agent 标识
    H->>M: 添加块级评论或锁定页面防止覆盖
    A->>M: manage_comments(读取评论 → 修改文档 → 回复并标记已解决)
```

### 面向 Agent 的核心设计

- **渐进式省 Token 读取**：目录树默认采用紧凑格式；大文档支持先读 `meta` / `outline`，再按标题或行号 `slice` 精准拉取，避免一次灌入整篇正文。
- **单回合批量建树**：`create_nodes` 支持在一次调用内创建整棵文档/图表/HTML 子树，通过临时 `ref`/`parentRef` 与 `"$ref"` 互链、服务端自动排版图表，并支持 `idempotencyKey` 幂等重试。
- **零 Token 媒体直传**：本地 CLI Agent 调用 `create_upload_ticket` 获取一次性短时上传链接后，直接用 `curl -F` 上传本地图片，服务端返回自带宽高的可嵌入 Markdown，无需把 base64 塞进上下文。
- **最小权限 Token 管控**：每个 Bearer Token 均可独立限定读写权限（`read` / `write`）、可访问的 `spaceIds`、可见的 `toolGroups`（`workspace`、`docs`、`html`、`diagrams`、`media`、`comments`）以及过期时间；只读 Token 在 `tools/list` 阶段即隐藏所有写入工具。
- **内置 Agent Playbook Skill**：仓库自带 [`skills/merak/SKILL.md`](./skills/merak/SKILL.md)，让 Agent 开箱即遵循渐进读取、指令排版、防重叠绘图与评论闭环最佳实践。

<details>
<summary><strong>完整 MCP v2 清单 — 18 个工具与 3 个资源</strong></summary>

#### MCP 工具列表

| 工具分组 | 工具名称 | 所需权限 | 功能说明 |
| --- | --- | --- | --- |
| `workspace` | `get_workspace` | `read` / `write` | 列出空间或查看指定空间的节点树（支持 `compact` / `json`），附带版本号、`[locked]` 锁定状态与未解决评论数 |
| `workspace` | `search_workspace` | `read` / `write` | 中英文全文检索（覆盖标题、结构化属性与正文），支持按空间和节点类型过滤 |
| `workspace` | `manage_space` | `write` | 创建、更新或删除当前账号有权限的 `shared` / `private` 项目空间（删除需传入 `confirmName`） |
| `workspace` | `get_authoring_guide` | `read` / `write` | 获取 Markdown 扩展语法、HTML UI SDK、Excalidraw 与 Canvas 的最新编写规范 |
| `workspace` | `read_node` | `read` / `write` | 渐进式读取节点（`meta` / `outline` / `slice` / `full`），可选附带未解决的块级评论 |
| `workspace` | `create_nodes` | `write` | 单次批量创建层级节点，支持 `ref`/`parentRef`、`"$ref"` 引用、结构化属性、服务端图表自动排版与幂等键 |
| `workspace` | `manage_node` | `write` | 重命名/改图标、移动与 LexoRank 排序、增删结构化属性 `properties`、软删除、回收站还原与查询 |
| `workspace` | `node_revisions` | `read`（`list`/`diff`），`write`（`restore`） | 查看历史版本列表、对比版本差异以及一键回滚到历史快照 |
| `docs` | `edit_doc` | `write` | 原子化精准修改 Markdown（`replace_section`、`insert_section`、`replace_lines`、`replace_text`、`insert_block`），支持 CAS `expectedVersion` |
| `html` | `publish_html_artifact` | `write` | 发布或全量更新可交互沙箱 HTML Artifact（自动挂载 `/ui-sdk/*`） |
| `html` | `patch_html_artifact` | `write` | 对已有 HTML Artifact 执行 `replace_text` / `replace_lines` 增量补丁 |
| `diagrams` | `edit_excalidraw` | `write` | 服务端防重叠自动布局（`layout_graph`）或增量编辑（`patch`：`add`/`update`/`move`/`delete`/`connect`） |
| `diagrams` | `edit_canvas` | `write` | JSON Canvas 自动布局（`layout_graph`）或精准节点/连线补丁（`patch`） |
| `media` | `list_media` | `read` / `write` | 列出媒体资源或排查孤儿未引用文件（`onlyOrphans: true`） |
| `media` | `upload_media` | `write` | 通过公网 HTTP(S) 地址（带 SSRF 校验）或 `base64Data` 上传媒体并自动识别宽高 |
| `media` | `create_upload_ticket` | `write` | 批量签发一次性 5 分钟上传 URL，配合 `curl -F` 实现零 Token 传图 |
| `media` | `delete_media` | `write` | 永久删除指定媒体文件 |
| `comments` | `manage_comments` | `read`（`list`），`write`（`create`/`reply`/`resolve`/`reopen`/`delete`） | 围绕文档块级评论开展人机评审与闭环处理 |

#### MCP 资源列表

| 资源 URI | MIME 类型 | 说明 |
| --- | --- | --- |
| `merak://ui-sdk/manifest` | `application/json` | `@merak/ui` 组件原语、`.mk-*` 样式类与 HTML Artifact 运行时能力清单 |
| `merak://ui-sdk/merak-ui.css` | `text/css` | 定义 `var(--mk-*)` 设计变量与 `.mk-*` 实用样式的参考样式表 |
| `merak://guide/authoring` | `application/json` | Merak Markdown、HTML Artifact、Excalidraw 与 Canvas 的完整创作指南 |

</details>

---

## 快速开始

### 方式一：Docker Compose 部署（推荐自托管）

```bash
git clone https://github.com/Mieluoxxx/Merak.git
cd Merak
cp .env.example .env
```

生成随机认证密钥并写入 `.env`（设置 `BETTER_AUTH_SECRET`，并将 `PUBLIC_BASE_URL`、`BETTER_AUTH_URL`、`WEB_ORIGIN` 改为你的域名或 `http://localhost:3000`）：

```bash
openssl rand -base64 32
```

构建并启动服务（SQLite 数据库、媒体文件与备份均持久化在 `./data`）：

```bash
docker compose up -d --build
```

> **使用预构建镜像**：每次发布标签都会同步推送至 GitHub Container Registry：`ghcr.io/mieluoxxx/merak:latest`（默认监听 `3000` 端口并内置 `/api/health` 健康检查）。

```bash
docker run -d \
  --name merak \
  --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -e BETTER_AUTH_SECRET="$(openssl rand -base64 32)" \
  -e PUBLIC_BASE_URL="http://localhost:3000" \
  -e BETTER_AUTH_URL="http://localhost:3000" \
  -e WEB_ORIGIN="http://localhost:3000" \
  -v "$(pwd)/data:/app/data" \
  ghcr.io/mieluoxxx/merak:latest
```

### 方式二：本地开发启动

**环境要求**：Node.js `24+`、pnpm `12`（可通过 corepack 或 `npm i -g pnpm@12.0.0` 安装）。

```bash
git clone https://github.com/Mieluoxxx/Merak.git
cd Merak
pnpm install --frozen-lockfile
```

在两个终端中分别启动后端与前端：

```bash
# 终端 1 — API、WebSocket 与 MCP 服务 (http://localhost:3000)
pnpm dev:server

# 终端 2 — Vite React 前端工作台 (http://localhost:5173)
pnpm dev:web
```

Vite 开发服务器会自动将 `/api`、`/ws`、`/mcp` 与 `/ui-sdk` 代理到 `http://localhost:3000`（可通过 `MERAK_API_URL` 覆盖）。

### 方式三：单机 / Mac Mini 公网生产部署

如需直接使用裸机 Node.js 搭配 **Cloudflare Tunnel** 或 **Caddy**（自动 HTTPS）以及 macOS `launchd` 常驻守护，请参阅完整部署手册：[`docs/deploy-mac-mini.md`](./docs/deploy-mac-mini.md)。

### 方式四：云托管部署（Supabase / Firebase）

在无状态弹性容器或云端托管环境下，可将持久化后端切换为 **PostgreSQL + 云端对象存储**：

- **Supabase（PostgreSQL + Supabase Storage）**：配置 `DB_PROVIDER=postgres` 与 `STORAGE_PROVIDER=supabase`，配套模板见 [`.env.supabase.example`](./.env.supabase.example) 与 [`supabase/migrations/0001_init.sql`](./supabase/migrations/0001_init.sql)，详见 [`docs/deploy-supabase.md`](./docs/deploy-supabase.md)。
- **Firebase（App Hosting 或 Hosting + Cloud Run）**：搭配 Cloud SQL / 外部 PostgreSQL 与 Cloud Storage for Firebase（`STORAGE_PROVIDER=gcs`），配套配置见 [`apphosting.yaml`](./apphosting.yaml)、[`firebase.json`](./firebase.json) 与 [`.env.firebase.example`](./.env.firebase.example)，详见 [`docs/deploy-firebase.md`](./docs/deploy-firebase.md)。

### 首次初始化

1. 在浏览器打开你的 Merak 地址（如 `http://localhost:3000` 或 `http://localhost:5173`）注册首个账号。
2. **首位注册的用户**会自动成为实例管理员（`isAdmin = true`），即使 `DEFAULT_REGISTRATION_MODE` 设为 `invite_only` 或 `closed` 也不受阻塞。
3. 随后可在侧边栏 **Workspace → Admin & Backups** 中自由切换注册模式（开放 / 邀请码 / 关闭）、生成邀请码以及管理备份快照。
4. 在任意页面右上角点击 **Share**，即可按项目粒度邀请已注册协作者加入并分配 `owner` / `editor` / `viewer` 权限。

---

## 接入 AI Agent（MCP 配置）

1. 在 Merak 界面进入 **Workspace → MCP Tokens**，创建一个按需授权的 Token（可指定读写权限、空间白名单、工具分组与过期时间）。
2. Merak 界面内已自带一键复制的客户端配置引导，你也可以直接使用下方模板（替换 `<YOUR_MERAK_URL>` 与 `<YOUR_TOKEN>`）：

#### Claude Code

```bash
claude mcp add --transport http merak "https://<YOUR_MERAK_URL>/mcp" \
  --header "Authorization: Bearer <YOUR_TOKEN>"
```

#### OpenAI Codex CLI

```bash
export MERAK_MCP_TOKEN="<YOUR_TOKEN>"
codex mcp add merak \
  --url "https://<YOUR_MERAK_URL>/mcp" \
  --bearer-token-env-var MERAK_MCP_TOKEN
```

#### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "merak": {
      "url": "https://<YOUR_MERAK_URL>/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN>"
      }
    }
  }
}
```

#### VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "merak": {
      "type": "http",
      "url": "https://<YOUR_MERAK_URL>/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN>"
      }
    }
  }
}
```

> **最佳实践**：建议同时在你的 Agent 环境中加载 [`skills/merak/SKILL.md`](./skills/merak/SKILL.md)，让 Agent 自动掌握渐进式读取、单次批量建树、零 Token 传图与块级评论协作规范。

---

## 系统架构

Merak 采用统一 TypeScript Monorepo 构建，生产环境打包为单个自包含 Node.js 进程运行：

```mermaid
flowchart LR
    subgraph Clients["客户端"]
        Web["Web 工作台 (React 19 + StyleX + @merak/ui)"]
        Agent["AI Agent (Claude Code / Codex / Cursor / VS Code)"]
    end

    subgraph Server["单进程 Node.js 服务 (@merak/server / Hono)"]
        REST["REST API 与 Better Auth (/api/*)"]
        WS["WebSocket 实时广播 (/ws)"]
        MCP["MCP v2 服务端 (/mcp)"]
        SDK["静态 SPA 与 Artifact UI SDK (/ui-sdk/*)"]
        Backup["自动校验备份调度器"]
    end

    subgraph Storage["持久化存储 (本地默认 / 云托管可选)"]
        DB["SQLite WAL + FTS5 (默认) / PostgreSQL + pg_trgm"]
        Media["本地媒体库 (media/) / Supabase Storage / GCS"]
        Snap["SQLite 校验快照 (backups/) / 云数据库托管备份"]
    end

    Web <--> REST
    Web <--> WS
    Web --> SDK
    Agent <--> MCP
    REST --> DB
    REST --> Media
    MCP --> DB
    MCP --> Media
    MCP -.->|"推送变更事件"| WS
    REST -.->|"推送变更事件"| WS
    Backup --> DB
    Backup --> Media
    Backup --> Snap
```

### Monorepo 目录结构

| 路径 | 包名 | 职责 |
| --- | --- | --- |
| `apps/server` | `@merak/server` | Hono HTTP API、Better Auth 会话认证、项目级协作权限（`space_members`）、WebSocket 广播、MCP v2 服务端、SQLite & PostgreSQL（Drizzle）双后端持久化、本地/Supabase/GCS 防 SSRF 媒体存储与 SQLite 内置备份引擎 |
| `apps/web` | `@merak/web` | React 19 工作台壳层、5 类资产编辑器（BlockNote、Excalidraw、React Flow、CodeMirror 6、Folder 视图）、项目 Share 协作弹窗、全局搜索面板、媒体库、管理员/MCP 面板与移动端视图 |
| `packages/shared` | `@merak/shared` | 共享 Zod Schema、API/WS/编辑器契约、Merak Markdown 解析器、LexoRank 排序算法与服务端图表防重叠排版引擎 |
| `packages/ui` | `@merak/ui` | StyleX 设计 Token（`tokens.stylex.ts`）、`@ui-sdk/react` 组件原语与浏览器 Agent Bridge（`window.__MERAK_AGENT__`），以及沙箱 HTML Artifact 运行时（`/ui-sdk/*`） |
| `skills/merak` | — | 面向 MCP v2 的 Agent 协作手册（[`SKILL.md`](./skills/merak/SKILL.md)） |
| `supabase/` | — | Supabase CLI 配置与 PostgreSQL 初始化迁移脚本（[`0001_init.sql`](./supabase/migrations/0001_init.sql)） |
| `docs/` | — | 生产部署指南（[Mac Mini](./docs/deploy-mac-mini.md)、[Supabase](./docs/deploy-supabase.md)、[Firebase](./docs/deploy-firebase.md)） |

### 核心技术栈

- **前端**：React 19、Vite 8、React Router 8、TanStack Query、Zustand、StyleX、Vercel Labs UI SDK（`@ui-sdk/react`）
- **编辑器**：BlockNote（`@blocknote/*` + 多栏扩展）、Excalidraw、React Flow（`@xyflow/react`）、CodeMirror 6、KaTeX、Shiki
- **后端**：Node.js 24、Hono、`@hono/node-ws`、Better Auth、Drizzle ORM、`better-sqlite3`、`pg`、`@modelcontextprotocol/sdk`、Zod

---

## 环境变量配置

参考 [`.env.example`](./.env.example) 创建 `.env`（云部署可参考 [`.env.supabase.example`](./.env.supabase.example) 或 [`.env.firebase.example`](./.env.firebase.example)），或在 Docker / `launchd` / `systemd` 中注入：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | `development` | 运行环境（`development` \| `production`）。生产环境会强制校验 `BETTER_AUTH_SECRET` |
| `HOST` | `0.0.0.0` | 监听地址（同机反代/隧道场景建议设为 `127.0.0.1`） |
| `PORT` | `3000` | HTTP / WebSocket / MCP 统一端口 |
| `BETTER_AUTH_SECRET` | 仅开发环境内置默认值（**生产必填**） | 至少 32 字符随机密钥（`openssl rand -base64 32`），生产环境缺失或过短将拒绝启动 |
| `PUBLIC_BASE_URL` | — | 对外 HTTPS 域名（如 `https://merak.example.com`），用于生成上传票据地址、安全 Cookie 与 CORS |
| `PUBLIC_WS_URL` | — | 可选，显式指定 WebSocket 连接地址（适用于 Firebase Hosting + Cloud Run 分离部署） |
| `BETTER_AUTH_URL` | `PUBLIC_BASE_URL` 或 `http://localhost:3000` | 认证服务基准 Origin |
| `WEB_ORIGIN` | `PUBLIC_BASE_URL` 或 `http://localhost:5173` | 前端工作台主 Origin |
| `CORS_ORIGINS` | — | 可选，逗号分隔的额外允许跨域 Origin |
| `TRUST_PROXY` | 生产 `true` / 开发 `false` | 部署在 Caddy、Nginx、Cloud Run 或 Cloudflare Tunnel 后方时信任 `X-Forwarded-*` 请求头 |
| `DB_PROVIDER` | 自动探测（`sqlite` \| `postgres`） | 数据库引擎；配置了 `DATABASE_URL` 或 `CLOUD_SQL_CONNECTION_NAME` 时自动切换为 `postgres` |
| `DATABASE_URL` | — | PostgreSQL 连接串（`DB_PROVIDER=postgres` 且未使用 Cloud SQL Socket 时必填） |
| `DATABASE_SSL` / `DATABASE_AUTO_MIGRATE` | `auto` / `true` | PostgreSQL TLS 模式（`auto` \| `disable` \| `require` \| `no-verify`）与启动时自动幂等建表开关 |
| `CLOUD_SQL_CONNECTION_NAME` | — | 可选，Cloud SQL Unix Socket 连接名（`<project>:<region>:<instance>`） |
| `STORAGE_PROVIDER` | 自动探测（`local` \| `supabase` \| `gcs`） | 媒体存储后端；配置了 `GCS_BUCKET` / `FIREBASE_STORAGE_BUCKET` 或 Supabase 存储密钥时自动切换 |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_STORAGE_BUCKET` | — / — / `merak-media` | Supabase Storage 配置（也兼容 `SUPABASE_SECRET_KEY`） |
| `GCS_BUCKET` / `FIREBASE_STORAGE_BUCKET` | — | Google Cloud Storage / Cloud Storage for Firebase Bucket 名称（GCP/Firebase 运行时默认走 ADC） |
| `FIREBASE_HOSTING_COOKIE` | `false` | 设为 `true` 时使用 Firebase Hosting 透传的 `__session` Cookie 名称 |
| `DATA_DIR` | `./data` | 本地模式 `merak.db`、`media/` 与 `backups/` 的根持久化目录 |
| `DB_PATH` / `MEDIA_DIR` | `<DATA_DIR>/merak.db` 与 `media` | 可选，单独指定 SQLite 数据库文件与本地媒体存储目录 |
| `BACKUP_DIR` | `<DATA_DIR>/backups` | 备份存放目录（推荐挂载至外接 SSD 或 NAS） |
| `BACKUP_ENABLED` | `true`（仅 `sqlite` 模式） | 是否开启定时在线热备（`DB_PROVIDER=postgres` 时自动关闭并交由云端托管） |
| `BACKUP_INTERVAL_HOURS` | `6` | 自动备份间隔（`0.25` ~ `720` 小时） |
| `BACKUP_RETENTION_COUNT` | `30` | 保留的校验快照份数（`1` ~ `365`） |
| `DEFAULT_REGISTRATION_MODE` | `open`（`.env.example` 为 `invite_only`） | 首次启动注册策略（`open` \| `invite_only` \| `closed`），后续可在后台随时修改 |
| `ADMIN_EMAILS` | — | 可选，逗号分隔的邮箱列表，自动授予实例管理员权限 |
| `SERVE_STATIC` / `STATIC_DIR` | 自动探测（`apps/web/dist`） | 是否由 `@merak/server` 直接托管构建后的前端静态资源 |
| `MAX_JSON_BODY_BYTES` | `8388608`（8 MiB） | JSON API 请求体大小上限 |
| `MAX_MEDIA_BODY_BYTES` | `27262976`（26 MiB） | 单次媒体上传大小上限 |

---

## 内置自动备份与灾备恢复

Merak 内置面向单机 SQLite 生产环境的零依赖备份引擎（当使用 Supabase / Cloud SQL 等托管 PostgreSQL 时，备份由云数据库服务托管，管理后台将自动显示 Managed 状态）：

- **SQLite 在线热备**：基于 SQLite 原生 `sqlite.backup()` API，在 WAL 并发写入状态下安全生成一致性快照，随后立刻执行 `PRAGMA integrity_check`、计算 `SHA-256` 并写入 `manifest.json`。
- **增量媒体归档**：将 `MEDIA_DIR` 增量同步至 `<BACKUP_DIR>/media`，仅复制新增的内容寻址文件，即使原文件日后被删除仍可按历史快照找回。
- **后台界面与 CLI 双通道**：管理员可在 **Workspace → Admin & Backups** 中一键触发 **Backup Now**、查看完整性校验状态或下载 `.db` 快照；也可通过 CLI 操作（需先执行 `pnpm build`）：

```bash
# 立即执行一次在线热备
pnpm backup

# 查看已有快照及完整性校验状态
pnpm backup:list

# 从指定快照恢复（执行前请先停止 Merak 服务！）
pnpm backup:restore -- <snapshot-id>
```

> `backup:restore` 在覆盖当前数据库前会自动先生成一份 `pre-restore` 安全备份，并在恢复完成后再次执行 `PRAGMA integrity_check`。

---

## 安全与生产加固

- **HTML Artifact 严格沙箱**：运行在 `<iframe sandbox="allow-scripts">`（禁用 `allow-same-origin`），彻底隔离主站 Cookie、Storage 与已认证 `/api/*` 请求。
- **SSRF 防护**：媒体外链抓取（`upload_media(sourceUrl)`）强制校验协议并拦截内网/回环网段。
- **分级限流与安全响应头**：针对登录注册、上传票据、MCP 与普通 API 分别施加独立限流策略，自动下发 `X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy` 及 HTTPS 下的 `HSTS`。
- **优雅停机**：捕获 `SIGINT` / `SIGTERM` 后自动停止备份调度器、排空连接、执行 `wal_checkpoint(TRUNCATE)` 并安全关闭 SQLite。

---

## 常用开发命令

```bash
pnpm dev:server       # 启动后端热重载开发模式 (tsx watch)
pnpm dev:web          # 启动前端 Vite 开发服务器
pnpm build            # 全量构建所有 workspace 包 (shared, ui, server, web)
pnpm typecheck        # 全量 TypeScript 类型检查
pnpm start            # 启动编译后的生产单进程服务 (apps/server/dist/index.js)
pnpm db:push          # 同步 SQLite Drizzle Schema (drizzle-kit)
pnpm db:push:pg       # 同步 PostgreSQL Drizzle Schema (需配置 DATABASE_URL)
```

---

## 相关文档

- [Mac Mini 公网生产部署指南（Cloudflare Tunnel / Caddy / `launchd`）](./docs/deploy-mac-mini.md)
- [Supabase 云端部署指南（PostgreSQL + Supabase Storage）](./docs/deploy-supabase.md)
- [Firebase 云端部署指南（App Hosting / Hosting + Cloud Run + GCS）](./docs/deploy-firebase.md)
- [Merak Agent Playbook (`SKILL.md`)](./skills/merak/SKILL.md)
- [`@merak/ui` — Merak Agent UI SDK 说明](./packages/ui/README.md)
- [Issues](https://github.com/Mieluoxxx/Merak/issues) · [Releases](https://github.com/Mieluoxxx/Merak/releases)
