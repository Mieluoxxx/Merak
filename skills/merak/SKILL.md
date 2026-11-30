---
name: merak
description: Playbook for AI agents interacting with a Merak collaborative workspace via MCP v2 (/mcp). Covers progressive token-saving reads, batch tree creation, surgical Markdown/HTML/Excalidraw/Canvas editing, zero-token media uploads, block comment workflows, and revision recovery.
---

# Merak Agent Playbook (MCP v2)

Use this playbook whenever you read, author, organize, or publish assets in a **Merak** workspace over its Streamable HTTP MCP endpoint (`/mcp`).

---

## 1. Low-Token Discovery & Progressive Reading

1. Call `get_workspace` (defaults to `format: "compact"`, returning `compactSpaces` or `compactTree`) to list accessible spaces (`visibility: "shared"` vs `"private"`). Pass `spaceId` (and optional `rootNodeId` / `maxDepth`) to inspect the node tree with versions, `[locked]` state, and open comment counts; pass `format: "json"` when structured `spaces` / `tree` / `openCommentCounts` arrays are needed in `structuredContent`.
2. Call `search_workspace` (supports Chinese & English substrings across titles, structured `properties`, and content, with `types` and `spaceId` filters) to locate pages directly. Results include `nodeId`, `path`, `version`, `updatedAt`, and `snippet`.
3. Read incrementally with `read_node`:
   - `mode: "meta"` — version, sizes, and metadata only.
   - `mode: "outline"` — Markdown headings/directives with line numbers, denoised Excalidraw element index, Canvas summary, or HTML anchors.
   - `mode: "slice"` — read only `sectionHeading`, `startLine..endLine` (line-numbered), or `elementIds`.
   - `mode: "full"` — only when full content is genuinely required (auto-selected for <= 4 KB nodes).
   - Pass `includeComments: true` to fetch open block comments in the same call.
4. Respect token scopes: `read` tokens do not expose mutation tools, and tokens may restrict `spaceIds` or `toolGroups`.

---

## 2. Space Organization: Shared vs Private

| Visibility | Purpose | Typical Contents |
| --- | --- | --- |
| `shared` | Team-wide durable docs & collaborative projects | Architecture Decision Records (ADRs), API contracts, runbooks, shared specs, team boards |
| `private` | Personal drafts, scratchpads, individual work | Private notes, early prototypes, experiments before moving into a `shared` space |

Use `manage_space` to create, update, or delete spaces when needed.

---

## 3. Single-Turn Batch Scaffolding (`create_nodes`)

When creating a doc together with supporting diagrams, HTML prototypes, or sub-pages, use `create_nodes` in **one call**:

- Assign temporary `ref` names (e.g. `ref: "spec"`, `ref: "arch"`) and link hierarchy with `parentRef`.
- Reference sibling/child nodes before knowing their real IDs using `"$arch"` in `::embed{node="$arch"}`, `::child{node="$arch"}`, or JSON Canvas `nodeId: "$arch"`.
- Pass `excalidrawGraph` or `canvasGraph` directly inside items to let the server compute non-overlapping layouts on creation.
- Store note metadata (tags, status, category, date, url, checkbox) in structured `properties` via `create_nodes` or `manage_node(action: "set_properties")` — never leave Obsidian YAML frontmatter (`--- ... ---`) inside Markdown bodies.
- Pass `idempotencyKey` when retrying uncertain requests to prevent duplicate nodes.

---

## 4. Surgical Markdown Editing (`edit_doc`)

Prefer `edit_doc` with an atomic `edits[]` batch and `expectedVersion`:

- `replace_section` / `insert_section`: edit or insert by heading title without touching unrelated lines.
- `replace_lines`: exact line-range replacement paired with `read_node(mode: "slice")` line numbers.
- `replace_text`: targeted find-and-replace (`replaceAll` optional).
- `insert_block`: inserts server-formatted Merak blocks cleanly without hand-escaping syntax:
  - `columns`: `{ blockType: "columns", columns: [{ width: 1, markdown }, { width: 2, markdown }] }` → `:::columns / ::col`
  - `image`: `{ blockType: "image", mediaId, caption, width, align }` → `![caption](/api/media/<id>){width=... align=...}`
  - `embed`: `{ blockType: "embed", targetNodeId, height }` → `::embed{node="..." height="..."}`
  - `child`: `{ blockType: "child", targetNodeId }` → `::child{node="..." type="..." title="..."}`
  - `equation`: `{ blockType: "equation", latex }` → `$$\n...\n$$`

---

## 5. Diagrams & Boards (`edit_excalidraw` & `edit_canvas`)

- **New or redesigned diagrams**: ALWAYS prefer `mode: "layout_graph"` (`direction: "LR" | "TB"`, `groups`, `nodes`, `edges`). The server calculates non-overlapping 20px-grid coordinates, CJK/ASCII-aware label boxes, group frames, and edge arrow bindings automatically.
- **Incremental updates**: use `mode: "patch"` (`add`, `update`, `move`, `delete`, `connect` for Excalidraw; `add_node`, `update_node`, `delete_node`, `add_edge`, `update_edge`, `delete_edge` for Canvas).
- **Canvas images**: when adding an image file node, pass `mediaId` and omit `width`/`height` so the server auto-scales from stored image dimensions.

---

## 6. HTML Artifacts (`publish_html_artifact` & `patch_html_artifact`)

- Call `get_authoring_guide(topic: "html_sdk")` (or read `merak://ui-sdk/manifest`) before authoring new HTML Artifacts.
- Use `publish_html_artifact` for new artifacts or full rewrites; use `patch_html_artifact` (`replace_text` / `replace_lines`) for incremental edits.
- Artifacts run inside `<iframe sandbox="allow-scripts">` (no `allow-same-origin`):
  - No `localStorage`, `sessionStorage`, `document.cookie`, or authenticated `fetch("/api/...")`.
  - No external CDN `<script>`/`<link>` tags; rely on `/ui-sdk/web.css`, `/ui-sdk/merak-ui.css`, `/ui-sdk/merak-artifact.js`, and self-contained ES2023 code.
  - Embed images via `/api/media/<id>`, never inline `data:image/...;base64,...`.

---

## 7. Zero-Token Media Uploads

1. **If you have shell/filesystem access**: call `create_upload_ticket` (supports batch `files: [...]` up to 30 with optional `ref` and `alt`) to get single-use 5-minute `uploadUrl`s and upload via `curl -sf -F "file=@..." "<uploadUrl>"`. The HTTP response returns `{ mediaId, url, markdown, width, height, ref }` directly ready to embed, avoiding LLM token overhead on `base64Data`.
2. **Otherwise**: call `upload_media` with `sourceUrl` (public `http(s)` only) or `base64Data`; it also returns `markdown` and auto-detected `width`/`height`.
3. Call `list_media(onlyOrphans: true)` to audit unused assets and `delete_media` when cleaning up.

---

## 8. Comments, Conflicts, Locks & Revision Recovery

- **Block comment workflow**: read `open` threads via `read_node(includeComments: true)` or `manage_comments(action: "list")`, apply edits with `edit_doc`, then reply and mark `action: "resolve"`.
- **Conflict & lock handling**: write errors return `VERSION_CONFLICT` with `currentVersion` and `PATCH_NOT_FOUND` with `closestMatches` line ranges—inspect the affected slice and retry cleanly. If an edit returns `NODE_LOCKED`, ask a workspace member to unlock the page in Merak instead of retrying.
- **Rollback**: use `node_revisions` (`list`, `diff`, `restore`) to inspect prior snapshots or revert a broken edit. Use `manage_node` (`delete` / `restore` / `list_trash`) for node-level lifecycle operations.
