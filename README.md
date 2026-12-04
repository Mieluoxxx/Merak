<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/logo.png" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/logo-transparent.png" />
  <img alt="Merak" src="./assets/logo.png" width="120" />
</picture>

# Merak

**A self-hosted living workspace where humans and AI agents co-create documents, whiteboards, spatial canvases, and interactive HTML artifacts.**

[English](./README.md) · [简体中文](./README.zh-CN.md)

[![Release](https://img.shields.io/github/v/release/Mieluoxxx/Merak?style=flat-square&color=2383e2)](https://github.com/Mieluoxxx/Merak/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Mieluoxxx/Merak/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/Mieluoxxx/Merak/actions/workflows/ci.yml)
[![Docker](https://img.shields.io/badge/ghcr.io-Mieluoxxx%2FMerak-2383e2?style=flat-square&logo=docker&logoColor=white)](https://github.com/Mieluoxxx/Merak/pkgs/container/merak)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-448361?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![MCP v2](https://img.shields.io/badge/MCP-Streamable%20HTTP%20v2-191919?style=flat-square)](https://modelcontextprotocol.io/)

[Features](#five-native-asset-types) · [AI Agent Collaboration](#built-for-ai-agents-mcp-v2) · [Quick Start](#quick-start) · [Connect MCP Clients](#connect-ai-agents-mcp) · [Architecture](#architecture) · [Configuration](#configuration) · [Backups](#automated-backups--recovery)

</div>

---

## Why Merak?

Most knowledge tools bolt an AI chat sidebar onto documents built strictly for humans. **Merak** is engineered from the ground up as a **human–agent collaborative workspace**:

- **Five native asset types in one tree**: Author rich Markdown docs, Excalidraw diagrams, JSON Canvas boards, sandboxed interactive HTML Artifacts, and nested folders — all cross-linkable and embeddable inside one another.
- **Agents as first-class collaborators**: Connect Claude Code, Codex, Cursor, VS Code, or any MCP client over Streamable HTTP (`/mcp`) with **18 structured tools**, progressive token-saving reads, zero-token batch image uploads, and server-side diagram auto-layout.
- **Built-in human guardrails**: Stay in control with per-token permission/space/tool-group scopes, one-click **Page Locking** (`NODE_LOCKED`), optimistic concurrency checks (`CAS`), block-level comment threads, and full revision history with instant rollback.
- **Single-process self-hosting, cloud-ready when needed**: Compiles into one lightweight Node.js server (HTTP API + WebSocket + MCP + static React SPA) backed by embedded **SQLite (WAL + FTS5 trigram)** and an automated, integrity-verified backup engine by default — with zero external dependencies. When you need managed scaling, switch seamlessly to **PostgreSQL (`pg_trgm`)** plus **Supabase Storage** or **Cloud Storage for Firebase (GCS)**.

---

## Five Native Asset Types

Every space in Merak organizes work as a LexoRank-ordered hierarchy of five native node types:

| Type | Editor / Engine | Designed For | Highlights |
| --- | --- | --- | --- |
| **Document** (`doc`) | BlockNote + Custom Extensions | Specs, ADRs, runbooks, research notes | Multi-column layouts (`:::columns`), inline embeds (`::embed`), child page cards (`::child`), KaTeX equations (`$$`), Shiki syntax-highlighted code blocks, floating TOC, drag/paste image upload, structured properties, and block comments |
| **Whiteboard** (`excalidraw`) | Excalidraw | Architecture diagrams, system flows, sketches | Hand-drawn feel in the browser; server-side `layout_graph` auto-layout (CJK/ASCII-aware, non-overlapping) and incremental `patch` ops for agents |
| **Spatial Canvas** (`canvas`) | React Flow (`@xyflow/react`) | Mind maps, project boards, research walls | JSON Canvas nodes (`text`, `group`, `link`, `file`), auto-scaled media cards, live links to workspace nodes, and agent graph layout/patching |
| **HTML Artifact** (`html`) | CodeMirror 6 + Sandboxed Iframe | Interactive dashboards, calculators, prototypes | Split code/preview editor rendered in `<iframe sandbox="allow-scripts">` (no `allow-same-origin`), automatically wired with Merak's `/ui-sdk/*` tokens, theme sync, and `postMessage` bridge — zero external CDNs |
| **Folder** (`folder`) | Directory Hub View | Grouping projects, specs, and sub-assets | Quick-create toolbar for any asset type, metadata overview, and drag-and-drop hierarchy reorganization |

### Workspace & Collaboration Highlights

- **Project-Level Collaboration (`Shared` & `Private` Spaces)**: Every project (space) manages its own collaborator roster (`space_members`) with `owner`, `editor`, and `viewer` roles. Invite teammates per project from the top-right **Share** dialog (inviting someone to a `private` project automatically promotes it to `shared`), with permissions enforced uniformly across Web UI, WebSocket rooms, media access, and MCP tokens.
- **Real-Time Sync & Concurrency Safety**: Live WebSocket broadcasts (`/ws`) push human and agent updates immediately, with actor attribution (`human` vs `agent` + token name), CAS version checking, and stale-conflict banners.
- **Structured Page Properties**: Typed metadata (`text`, `select`, `multi_select`, `date`, `url`, `checkbox`) rendered cleanly at the top of pages and indexed by full-text search — no raw YAML frontmatter clutter.
- **Fast CJK & English Full-Text Search**: Powered by SQLite **FTS5 trigram** (or PostgreSQL **`pg_trgm` GIN** in cloud deployments) across titles, structured properties, and content, accessible anytime via the Command Palette.
- **Revision History & Trash Recovery**: Automatic versioned snapshots with diff inspection and one-click restore, plus soft-delete trash recovery for nodes.
- **Media Gallery**: Centralized asset management with automatic width/height detection, content-addressed storage (local disk, Supabase Storage, or GCS), SSRF-guarded URL imports, and orphan media auditing.
- **Desktop-Grade & Mobile-Ready UX**: Single-focus sidebar navigation, desktop-style non-selectable UI chrome, adaptive `@container`-driven editors, dedicated mobile views with a swipeable navigation drawer, and automatic Light / Dark themes.
- **Self-Hosted Instance Admin**: Manage registration modes (`open`, `invite_only`, `closed`), single/multi-use invite codes (`MRK-XXXX-XXXX`), and verified backups directly from **Workspace → Admin & Backups**.

---

## Built for AI Agents (MCP v2)

Merak exposes a spec-compliant **Streamable HTTP MCP server** at `/mcp` (`merak-mcp` v0.2.0). Every tool declares a strict Zod `outputSchema` and returns aligned `structuredContent`.

```mermaid
sequenceDiagram
    participant H as Human (Web Workbench)
    participant M as Merak Server (/api, /ws, /mcp)
    participant A as AI Agent (Claude Code / Codex / Cursor)

    A->>M: get_workspace / search_workspace (compact discovery)
    A->>M: read_node(mode: "outline" → "slice")
    A->>M: create_upload_ticket(files[])
    M-->>A: Single-use 5-min upload URLs
    A->>M: curl -F "file=@diagram.png" (zero LLM token overhead)
    A->>M: create_nodes / edit_doc / edit_excalidraw (expectedVersion)
    M-->>H: WebSocket live update + actor badge
    H->>M: Add block comment or lock page
    A->>M: manage_comments(list → edit_doc → reply & resolve)
```

### Agent-First Capabilities

- **Progressive Token-Saving Reads**: Start with compact workspace trees and read large documents via `meta`, `outline`, or exact line-numbered `slice` before fetching full bodies.
- **Single-Turn Batch Scaffolding**: `create_nodes` creates entire page/diagram/prototype subtrees in one call using temporary `ref`/`parentRef` handles, `"$ref"` embed links, server-laid-out graphs, and `idempotencyKey`.
- **Zero-Token Media Uploads**: `create_upload_ticket` issues short-lived batch upload URLs so local CLI agents upload images directly with `curl` and receive ready-to-embed Markdown (`width`/`height` auto-detected) without base64 token bloat.
- **Fine-Grained Scoped Tokens**: Restrict each Bearer token by permission (`read` vs `write`), allowed `spaceIds`, exposed `toolGroups` (`workspace`, `docs`, `html`, `diagrams`, `media`, `comments`), and optional expiration. Read-only tokens physically omit mutation tools from `tools/list`.
- **Ships with an Agent Skill**: Includes [`skills/merak/SKILL.md`](./skills/merak/SKILL.md) so coding agents follow Merak's progressive reading, directive formatting, diagram layout, and comment resolution workflows automatically.

<details>
<summary><strong>Full MCP v2 Reference — 18 Tools & 3 Resources</strong></summary>

#### MCP Tools

| Tool Group | Tool | Permission | Purpose |
| --- | --- | --- | --- |
| `workspace` | `get_workspace` | `read` / `write` | List spaces or inspect a space's node tree (`compact` or `json`) with versions, `[locked]` flags, and open comment counts |
| `workspace` | `search_workspace` | `read` / `write` | Full-text CJK & English search across titles, structured properties, and content with space/type filters |
| `workspace` | `manage_space` | `write` | Create, update, or delete accessible `shared` and `private` project spaces (deletion requires `confirmName`) |
| `workspace` | `get_authoring_guide` | `read` / `write` | Fetch up-to-date syntax & authoring rules for Markdown directives, HTML UI SDK, Excalidraw, and Canvas |
| `workspace` | `read_node` | `read` / `write` | Progressive node reads (`meta`, `outline`, `slice`, `full`) with optional open comment threads |
| `workspace` | `create_nodes` | `write` | Batch-create hierarchical nodes with `ref`/`parentRef`, `"$ref"` links, properties, auto-laid-out graphs, and `idempotencyKey` |
| `workspace` | `manage_node` | `write` | Rename, move/reorder (LexoRank), merge/delete structured `properties`, soft-delete, restore, or list trash |
| `workspace` | `node_revisions` | `read` (`list`/`diff`), `write` (`restore`) | Inspect version history, diff revisions, and roll back to earlier snapshots |
| `docs` | `edit_doc` | `write` | Atomic surgical Markdown edits (`replace_section`, `insert_section`, `replace_lines`, `replace_text`, `insert_block`) with CAS `expectedVersion` |
| `html` | `publish_html_artifact` | `write` | Publish or rewrite a sandboxed interactive HTML Artifact wired to `/ui-sdk/*` |
| `html` | `patch_html_artifact` | `write` | Apply targeted `replace_text` / `replace_lines` patches to an HTML Artifact |
| `diagrams` | `edit_excalidraw` | `write` | Server-computed non-overlapping graph layout (`layout_graph`) or incremental `patch` (`add`/`update`/`move`/`delete`/`connect`) |
| `diagrams` | `edit_canvas` | `write` | Auto-arranged JSON Canvas (`layout_graph`) or surgical `patch` (`add_node`/`update_node`/`delete_node`/`add_edge`/`update_edge`/`delete_edge`) |
| `media` | `list_media` | `read` / `write` | List uploaded media assets or audit unused orphan files (`onlyOrphans: true`) |
| `media` | `upload_media` | `write` | Import public HTTP(S) images (`sourceUrl`, SSRF-guarded) or upload `base64Data` |
| `media` | `create_upload_ticket` | `write` | Issue single-use 5-minute batch upload URLs for zero-token `curl -F` uploads |
| `media` | `delete_media` | `write` | Permanently delete a media asset |
| `comments` | `manage_comments` | `read` (`list`), `write` (`create`/`reply`/`resolve`/`reopen`/`delete`) | Collaborate through block-level comment threads on Markdown documents |

#### MCP Resources

| URI | MIME Type | Description |
| --- | --- | --- |
| `merak://ui-sdk/manifest` | `application/json` | Machine-readable manifest of `@merak/ui` primitives, `.mk-*` artifact classes, and runtime endpoints |
| `merak://ui-sdk/merak-ui.css` | `text/css` | Reference stylesheet defining `var(--mk-*)` design tokens and `.mk-*` utilities |
| `merak://guide/authoring` | `application/json` | Complete authoring reference for Merak Markdown, HTML Artifacts, Excalidraw, and Canvas |

</details>

---

## Quick Start

### Option 1: Docker Compose (Recommended)

```bash
git clone https://github.com/Mieluoxxx/Merak.git
cd Merak
cp .env.example .env
```

Generate a strong authentication secret and update `.env` (set `BETTER_AUTH_SECRET`, plus `PUBLIC_BASE_URL`, `BETTER_AUTH_URL`, and `WEB_ORIGIN` to your domain or `http://localhost:3000`):

```bash
openssl rand -base64 32
```

Start Merak (persists SQLite, media, and backups in `./data`):

```bash
docker compose up -d --build
```

> **Prebuilt Container Image**: Tagged releases also publish directly to GitHub Container Registry at `ghcr.io/mieluoxxx/merak:latest` (bound to port `3000` with built-in `/api/health` healthcheck).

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

### Option 2: Local Development

**Prerequisites**: Node.js `24+` and pnpm `12` (corepack or `npm i -g pnpm@12.0.0`).

```bash
git clone https://github.com/Mieluoxxx/Merak.git
cd Merak
pnpm install --frozen-lockfile
```

Run the backend and frontend in two terminals:

```bash
# Terminal 1 — API, WebSocket, and MCP server on http://localhost:3000
pnpm dev:server

# Terminal 2 — Vite React workbench on http://localhost:5173
pnpm dev:web
```

Vite automatically proxies `/api`, `/ws`, `/mcp`, and `/ui-sdk` to `http://localhost:3000` (override with `MERAK_API_URL`).

### Option 3: Single-Host / Mac Mini Production Deployment

For bare-metal Node.js deployment behind **Cloudflare Tunnel** or **Caddy** with macOS `launchd` supervision, follow the step-by-step guide in [`docs/deploy-mac-mini.md`](./docs/deploy-mac-mini.md).

### Option 4: Managed Cloud Deployment (Supabase / Firebase)

When deploying on stateless containers or managed infrastructure, Merak supports swapping SQLite + local disk for **PostgreSQL + cloud object storage**:

- **Supabase (PostgreSQL + Supabase Storage)**: Configure `DB_PROVIDER=postgres` and `STORAGE_PROVIDER=supabase` using [`.env.supabase.example`](./.env.supabase.example) and [`supabase/migrations/0001_init.sql`](./supabase/migrations/0001_init.sql). See [`docs/deploy-supabase.md`](./docs/deploy-supabase.md).
- **Firebase (App Hosting or Hosting + Cloud Run)**: Pair Cloud SQL / external PostgreSQL with Cloud Storage for Firebase (`STORAGE_PROVIDER=gcs`) using [`apphosting.yaml`](./apphosting.yaml), [`firebase.json`](./firebase.json), and [`.env.firebase.example`](./.env.firebase.example). See [`docs/deploy-firebase.md`](./docs/deploy-firebase.md).

### First-Time Bootstrap

1. Open your Merak URL (e.g. `http://localhost:3000` or `http://localhost:5173`) and register your first account.
2. The **first registered user** automatically becomes the instance administrator (`isAdmin = true`), even if `DEFAULT_REGISTRATION_MODE` is `invite_only` or `closed`.
3. Configure registration rules (`Open`, `Invite Only`, `Closed`), generate invite codes, and inspect automated backups under **Workspace → Admin & Backups**.
4. Invite collaborators to individual projects anytime via the top-right **Share** button (`owner`, `editor`, or `viewer`).

---

## Connect AI Agents (MCP)

1. Open **Workspace → MCP Tokens** in Merak and create a scoped token (`read` or `write`, space filter, optional tool groups & expiration).
2. Merak includes an interactive setup guide with copyable snippets right inside the UI, or configure your client directly below (replace `<YOUR_MERAK_URL>` and `<YOUR_TOKEN>`):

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

> **Tip**: Install or reference [`skills/merak/SKILL.md`](./skills/merak/SKILL.md) in your agent environment so your agent automatically applies progressive reads, batch scaffolding, zero-token upload tickets, and block-comment workflows.

---

## Architecture

Merak builds into a single cohesive TypeScript monorepo that deploys as one self-contained Node.js process:

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        Web["Web Workbench (React 19 + StyleX + @merak/ui)"]
        Agent["AI Agents (Claude Code / Codex / Cursor / VS Code)"]
    end

    subgraph Server["Single Node.js Process (@merak/server / Hono)"]
        REST["REST API & Better Auth (/api/*)"]
        WS["WebSocket Broadcaster (/ws)"]
        MCP["MCP v2 Server (/mcp)"]
        SDK["Static SPA & Artifact UI SDK (/ui-sdk/*)"]
        Backup["Verified Backup Scheduler"]
    end

    subgraph Storage["Persistence (Local Default or Cloud Managed)"]
        DB["SQLite WAL + FTS5 (default) / PostgreSQL + pg_trgm"]
        Media["Local Media (media/) / Supabase Storage / GCS"]
        Snap["Verified SQLite Snapshots (backups/) / Managed DB Backups"]
    end

    Web <--> REST
    Web <--> WS
    Web --> SDK
    Agent <--> MCP
    REST --> DB
    REST --> Media
    MCP --> DB
    MCP --> Media
    MCP -.->|"Broadcast Mutations"| WS
    REST -.->|"Broadcast Mutations"| WS
    Backup --> DB
    Backup --> Media
    Backup --> Snap
```

### Monorepo Structure

| Path | Package | Responsibility |
| --- | --- | --- |
| `apps/server` | `@merak/server` | Hono HTTP API, Better Auth sessions, project-level collaboration (`space_members`), WebSocket broadcaster, MCP v2 server, SQLite & PostgreSQL (Drizzle) persistence, local/Supabase/GCS SSRF-guarded media storage, and built-in SQLite backup engine |
| `apps/web` | `@merak/web` | React 19 workbench shell, 5 asset editors (BlockNote, Excalidraw, React Flow, CodeMirror 6, Folder view), per-project Share dialog, Command Palette, Media Gallery, Admin/MCP panels, and responsive mobile views |
| `packages/shared` | `@merak/shared` | Shared Zod schemas, API/WebSocket/editor contracts, Merak Markdown parser, LexoRank ordering, and server-side graph auto-layout engine |
| `packages/ui` | `@merak/ui` | Design tokens (`tokens.stylex.ts`), `@ui-sdk/react` primitives + Agent Bridge (`window.__MERAK_AGENT__`), and sandboxed HTML Artifact CSS/JS runtime (`/ui-sdk/*`) |
| `skills/merak` | — | Agent playbook ([`SKILL.md`](./skills/merak/SKILL.md)) for MCP v2 workflows |
| `supabase/` | — | Supabase CLI config and PostgreSQL schema migration ([`0001_init.sql`](./supabase/migrations/0001_init.sql)) |
| `docs/` | — | Production deployment guides ([Mac Mini](./docs/deploy-mac-mini.md), [Supabase](./docs/deploy-supabase.md), [Firebase](./docs/deploy-firebase.md)) |

### Tech Stack

- **Frontend**: React 19, Vite 8, React Router 8, TanStack Query, Zustand, StyleX, Vercel Labs UI SDK (`@ui-sdk/react`)
- **Editors**: BlockNote (`@blocknote/*` + multi-column), Excalidraw, React Flow (`@xyflow/react`), CodeMirror 6, KaTeX, Shiki
- **Backend**: Node.js 24, Hono, `@hono/node-ws`, Better Auth, Drizzle ORM, `better-sqlite3`, `pg`, `@modelcontextprotocol/sdk`, Zod

---

## Configuration

Copy [`.env.example`](./.env.example) to `.env` (or [`.env.supabase.example`](./.env.supabase.example) / [`.env.firebase.example`](./.env.firebase.example) for cloud deployments) or pass environment variables via Docker / `launchd` / `systemd`.

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | Runtime mode (`development` \| `production`). Production enforces strong `BETTER_AUTH_SECRET` |
| `HOST` | `0.0.0.0` | Listen address (`127.0.0.1` recommended behind a local reverse proxy) |
| `PORT` | `3000` | HTTP / WebSocket / MCP server port |
| `BETTER_AUTH_SECRET` | Dev fallback (**required** in prod) | Min 32-char random secret (`openssl rand -base64 32`). Server refuses to start in production without it |
| `PUBLIC_BASE_URL` | — | External HTTPS origin (e.g. `https://merak.example.com`), used for MCP upload URLs, secure cookies, and CORS |
| `PUBLIC_WS_URL` | — | Optional explicit WebSocket URL override (useful for split Firebase Hosting + Cloud Run deployments) |
| `BETTER_AUTH_URL` | `PUBLIC_BASE_URL` or `http://localhost:3000` | Auth callback origin |
| `WEB_ORIGIN` | `PUBLIC_BASE_URL` or `http://localhost:5173` | Primary allowed web UI origin |
| `CORS_ORIGINS` | — | Optional comma-separated extra allowed CORS origins |
| `TRUST_PROXY` | `true` in prod / `false` in dev | Trust `X-Forwarded-*` headers when behind Caddy, Nginx, Cloud Run, or Cloudflare Tunnel |
| `DB_PROVIDER` | Auto (`sqlite` \| `postgres`) | Database engine. Automatically switches to `postgres` when `DATABASE_URL` or `CLOUD_SQL_CONNECTION_NAME` is set |
| `DATABASE_URL` | — | PostgreSQL connection string (required when `DB_PROVIDER=postgres` unless using `CLOUD_SQL_CONNECTION_NAME`) |
| `DATABASE_SSL` / `DATABASE_AUTO_MIGRATE` | `auto` / `true` | PostgreSQL TLS mode (`auto` \| `disable` \| `require` \| `no-verify`) and idempotent startup schema migration |
| `CLOUD_SQL_CONNECTION_NAME` | — | Optional Cloud SQL Unix socket connection (`<project>:<region>:<instance>`) for Cloud Run / App Hosting |
| `STORAGE_PROVIDER` | Auto (`local` \| `supabase` \| `gcs`) | Media storage backend. Auto-detected from `GCS_BUCKET` / `FIREBASE_STORAGE_BUCKET` or `SUPABASE_URL` + key |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_STORAGE_BUCKET` | — / — / `merak-media` | Supabase Storage configuration (`SUPABASE_SECRET_KEY` also accepted) |
| `GCS_BUCKET` / `FIREBASE_STORAGE_BUCKET` | — | Google Cloud Storage / Cloud Storage for Firebase bucket name (uses ADC on GCP/Firebase) |
| `FIREBASE_HOSTING_COOKIE` | `false` | When `true`, uses Firebase Hosting's forwarded `__session` cookie name for split Hosting + Cloud Run setups |
| `DATA_DIR` | `./data` | Root directory for `merak.db`, `media/`, and `backups/` (local SQLite/storage mode) |
| `DB_PATH` / `MEDIA_DIR` | `<DATA_DIR>/merak.db` & `media` | Optional explicit path overrides for SQLite DB and local media storage |
| `BACKUP_DIR` | `<DATA_DIR>/backups` | Backup destination (can point to an external SSD or NAS mount) |
| `BACKUP_ENABLED` | `true` (`sqlite` only) | Enable scheduled online backups (automatically disabled when `DB_PROVIDER=postgres`) |
| `BACKUP_INTERVAL_HOURS` | `6` | Automatic backup cadence (`0.25` to `720` hours) |
| `BACKUP_RETENTION_COUNT` | `30` | Number of verified snapshots to retain (`1` to `365`) |
| `DEFAULT_REGISTRATION_MODE` | `open` (`invite_only` in `.env.example`) | Initial sign-up policy (`open` \| `invite_only` \| `closed`); toggleable anytime in Admin UI |
| `ADMIN_EMAILS` | — | Optional comma-separated emails always granted instance administrator privileges |
| `SERVE_STATIC` / `STATIC_DIR` | Auto-detected (`apps/web/dist`) | Serve compiled React SPA directly from `@merak/server` |
| `MAX_JSON_BODY_BYTES` | `8388608` (8 MiB) | Max JSON API request payload |
| `MAX_MEDIA_BODY_BYTES` | `27262976` (26 MiB) | Max media upload payload |

---

## Automated Backups & Recovery

Merak ships with a zero-dependency backup engine designed for safe single-host SQLite deployments (when running on managed PostgreSQL such as Supabase or Cloud SQL, database backups are delegated to your provider and shown as managed in Admin UI):

- **Online SQLite Snapshots**: Uses SQLite's online backup API (`sqlite.backup()`) safe under active WAL writes, immediately verifies every snapshot with `PRAGMA integrity_check`, computes `SHA-256`, and records `manifest.json`.
- **Incremental Media Archive**: Mirrors `MEDIA_DIR` into `<BACKUP_DIR>/media` by copying only new content-addressed files so historical attachments remain recoverable.
- **Admin UI & CLI**: Trigger **Backup Now**, check integrity status, and download `.db` snapshots from **Workspace → Admin & Backups**, or use the built-in CLI (after `pnpm build`):

```bash
# Run an immediate hot backup
pnpm backup

# List available snapshots and integrity status
pnpm backup:list

# Restore a snapshot (stop the running Merak server first)
pnpm backup:restore -- <snapshot-id>
```

> `backup:restore` automatically captures a `pre-restore` safety snapshot of your current database before replacing it and verifies the restored database with `PRAGMA integrity_check`.

---

## Security & Production Hardening

- **Sandboxed Artifacts**: HTML Artifacts execute inside `<iframe sandbox="allow-scripts">` without `allow-same-origin` — preventing access to cookies, storage, or authenticated `/api/*` endpoints.
- **SSRF Protection**: Media URL imports (`upload_media(sourceUrl)`) validate protocols and block private/loopback network ranges.
- **Per-Route Rate Limiting & Security Headers**: Dedicated rate limits on auth, upload tickets, MCP, and API routes, plus `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and automatic `HSTS` over HTTPS.
- **Graceful Shutdown**: Handles `SIGINT` / `SIGTERM` by stopping the backup scheduler, draining active connections, checkpointing SQLite WAL (`TRUNCATE`), and closing the database cleanly.

---

## Development Scripts

```bash
pnpm dev:server       # Start @merak/server with hot reload (tsx watch)
pnpm dev:web          # Start @merak/web Vite dev server
pnpm build            # Build all workspace packages (shared, ui, server, web)
pnpm typecheck        # Type-check all workspace packages
pnpm start            # Start compiled production server (apps/server/dist/index.js)
pnpm db:push          # Push SQLite Drizzle schema changes (drizzle-kit)
pnpm db:push:pg       # Push PostgreSQL Drizzle schema changes (requires DATABASE_URL)
```

---

## Further Reading

- [Deploying Merak on Mac Mini (Cloudflare Tunnel, Caddy, `launchd`)](./docs/deploy-mac-mini.md)
- [Deploying Merak with Supabase (PostgreSQL + Supabase Storage)](./docs/deploy-supabase.md)
- [Deploying Merak on Firebase (App Hosting / Hosting + Cloud Run + GCS)](./docs/deploy-firebase.md)
- [Merak Agent Playbook (`SKILL.md`)](./skills/merak/SKILL.md)
- [`@merak/ui` — Merak Agent UI SDK](./packages/ui/README.md)
- [Issues](https://github.com/Mieluoxxx/Merak/issues) · [Releases](https://github.com/Mieluoxxx/Merak/releases)
