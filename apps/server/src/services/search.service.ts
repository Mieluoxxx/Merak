import {
  extractCanvasText,
  extractExcalidrawText,
  nodePropertiesSchema,
  type NodeProperties,
  type NodeType,
  type SearchResultDto,
} from "@merak/shared";
import type Database from "better-sqlite3";
import type pg from "pg";
import { requireSpaceAccess } from "../auth/middleware.js";
import type { AuthContext, SearchService } from "./types.js";

function stripHtmlText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function extractPropertiesText(properties?: NodeProperties): string {
  if (!properties) return "";
  const parts: string[] = [];
  for (const [key, prop] of Object.entries(properties)) {
    if (prop.type === "checkbox") {
      if (prop.value) parts.push(key);
      continue;
    }
    if (prop.type === "multi_select") {
      if (prop.value.length > 0) {
        parts.push(key, ...prop.value);
      }
      continue;
    }
    if (typeof prop.value === "string" && prop.value.trim()) {
      parts.push(key, prop.value.trim());
    }
  }
  return parts.join(" ");
}

function parsePropertiesJson(raw?: string | null): NodeProperties | undefined {
  if (!raw || raw === "{}") return undefined;
  try {
    const parsed = nodePropertiesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function extractBodyText(type: string, content: string): string {
  switch (type) {
    case "excalidraw":
      return extractExcalidrawText(content);
    case "canvas":
      return extractCanvasText(content);
    case "html":
      return stripHtmlText(content);
    default:
      return content;
  }
}

function buildIndexedBody(type: string, content: string, properties?: NodeProperties): string {
  const body = extractBodyText(type, content);
  const propsText = extractPropertiesText(properties);
  if (!propsText) return body;
  return body ? `${body}\n${propsText}` : propsText;
}

function tokenizeSearchQuery(rawQuery: string): string[] {
  return rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, "").trim())
    .filter((t) => t.length > 0);
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

function escapeRegex(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildHighlightedSnippet(body: string, tokens: string[]): string {
  const compact = body.replace(/\s+/g, " ").trim();
  if (!compact) return "";

  const lower = compact.toLowerCase();
  let firstMatchIdx = -1;
  for (const token of tokens) {
    const idx = lower.indexOf(token.toLowerCase());
    if (idx !== -1 && (firstMatchIdx === -1 || idx < firstMatchIdx)) {
      firstMatchIdx = idx;
    }
  }

  let start = 0;
  let end = Math.min(compact.length, 160);
  if (firstMatchIdx !== -1) {
    start = Math.max(0, firstMatchIdx - 48);
    end = Math.min(compact.length, start + 160);
  }

  let excerpt = compact.slice(start, end);
  if (start > 0) excerpt = `...${excerpt}`;
  if (end < compact.length) excerpt = `${excerpt}...`;

  const uniqueTokens = [...new Set(tokens.map((t) => t.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  if (uniqueTokens.length === 0) return excerpt;

  const pattern = new RegExp(`(${uniqueTokens.map(escapeRegex).join("|")})`, "gi");
  return excerpt.replace(pattern, "<mark>$1</mark>");
}

function buildNodePathsFromRows(
  rows: Array<{ id: string; parentId: string | null; title: string }>,
): Map<string, string> {
  const pathMap = new Map<string, string>();
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    const parts: string[] = [];
    const seen = new Set<string>([r.id]);
    let cursor = r.parentId;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const parent = byId.get(cursor);
      if (!parent) break;
      parts.unshift(parent.title);
      cursor = parent.parentId;
    }
    if (parts.length > 0) {
      pathMap.set(r.id, parts.join(" / "));
    }
  }
  return pathMap;
}

interface SearchRow {
  nodeId: string;
  spaceId: string;
  type: NodeType;
  title: string;
  snippet: string | null;
  rank: number;
  version: number;
  updatedAt: string;
}

function createSqliteSearchService(
  sqlite: InstanceType<typeof Database>,
): SearchService {
  const existingFts = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'nodes_fts'")
    .get() as { sql?: string } | undefined;

  const needsRebuild =
    !existingFts?.sql ||
    !existingFts.sql.toLowerCase().includes("trigram") ||
    existingFts.sql.toLowerCase().includes("org_id");

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS nodes_fts_map (
      node_id TEXT PRIMARY KEY,
      fts_rowid INTEGER NOT NULL UNIQUE
    );
  `);

  if (needsRebuild) {
    sqlite.exec(`
      DROP TABLE IF EXISTS nodes_fts;
      DELETE FROM nodes_fts_map;
      CREATE VIRTUAL TABLE nodes_fts USING fts5(
        node_id UNINDEXED,
        space_id UNINDEXED,
        type UNINDEXED,
        title,
        body,
        tokenize = 'trigram'
      );
    `);

    const hasNodesTable = sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'nodes'")
      .get();

    if (hasNodesTable) {
      const existingNodes = sqlite
        .prepare(
          `SELECT n.id, n.space_id AS spaceId, n.type, n.title, n.content, n.properties_json AS propertiesJson
           FROM nodes n
           WHERE n.deleted_at IS NULL`,
        )
        .all() as Array<{
        id: string;
        spaceId: string;
        type: string;
        title: string;
        content: string;
        propertiesJson?: string;
      }>;

      const backfillStmt = sqlite.prepare(
        "INSERT INTO nodes_fts (node_id, space_id, type, title, body) VALUES (?, ?, ?, ?, ?)",
      );
      const backfillMapStmt = sqlite.prepare(
        "INSERT OR REPLACE INTO nodes_fts_map (node_id, fts_rowid) VALUES (?, ?)",
      );
      const backfillTx = sqlite.transaction(() => {
        for (const n of existingNodes) {
          const props = parsePropertiesJson(n.propertiesJson);
          const info = backfillStmt.run(
            n.id,
            n.spaceId,
            n.type,
            n.title,
            buildIndexedBody(n.type, n.content, props),
          );
          backfillMapStmt.run(n.id, Number(info.lastInsertRowid));
        }
      });
      backfillTx();
    }
  } else {
    // Backfill rowid map once for databases created before nodes_fts_map existed so deletes use O(log N) rowid lookup.
    const mapRow = sqlite.prepare("SELECT 1 FROM nodes_fts_map LIMIT 1").get();
    if (!mapRow) {
      const ftsRow = sqlite.prepare("SELECT 1 FROM nodes_fts LIMIT 1").get();
      if (ftsRow) {
        const syncMapTx = sqlite.transaction(() => {
          sqlite
            .prepare(
              "INSERT OR REPLACE INTO nodes_fts_map (node_id, fts_rowid) SELECT node_id, rowid FROM nodes_fts",
            )
            .run();
        });
        syncMapTx();
      }
    }
  }

  const selectMapStmt = sqlite.prepare("SELECT fts_rowid AS ftsRowid FROM nodes_fts_map WHERE node_id = ?");
  const deleteByRowidStmt = sqlite.prepare("DELETE FROM nodes_fts WHERE rowid = ?");
  const deleteMapStmt = sqlite.prepare("DELETE FROM nodes_fts_map WHERE node_id = ?");
  const insertStmt = sqlite.prepare(
    "INSERT INTO nodes_fts (node_id, space_id, type, title, body) VALUES (?, ?, ?, ?, ?)",
  );
  const upsertMapStmt = sqlite.prepare(
    "INSERT OR REPLACE INTO nodes_fts_map (node_id, fts_rowid) VALUES (?, ?)",
  );

  type SearchIndexNode = Parameters<SearchService["indexNode"]>[0];
  const pendingIndexNodes = new Map<string, SearchIndexNode>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const FTS_BATCH_DEBOUNCE_MS = 1500;

  function upsertOneInTx(node: SearchIndexNode): void {
    const body = buildIndexedBody(node.type, node.content, node.properties);
    const existing = selectMapStmt.get(node.id) as { ftsRowid: number } | undefined;
    if (existing) {
      deleteByRowidStmt.run(existing.ftsRowid);
    }
    const info = insertStmt.run(
      node.id,
      node.spaceId,
      node.type,
      node.title,
      body,
    );
    upsertMapStmt.run(node.id, Number(info.lastInsertRowid));
  }

  const indexSingleTx = sqlite.transaction((node: SearchIndexNode) => {
    upsertOneInTx(node);
  });

  const indexBatchTx = sqlite.transaction((nodes: SearchIndexNode[]) => {
    for (const node of nodes) {
      upsertOneInTx(node);
    }
  });

  const removeSingleTx = sqlite.transaction((nodeId: string) => {
    const existing = selectMapStmt.get(nodeId) as { ftsRowid: number } | undefined;
    if (existing) {
      deleteByRowidStmt.run(existing.ftsRowid);
      deleteMapStmt.run(nodeId);
    }
  });

  function flushPendingSync(): void {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingIndexNodes.size === 0) return;
    const batch = Array.from(pendingIndexNodes.values());
    pendingIndexNodes.clear();
    indexBatchTx(batch);
  }

  function buildNodePaths(spaceIds: string[]): Map<string, string> {
    if (spaceIds.length === 0) return new Map();
    const placeholders = spaceIds.map(() => "?").join(", ");
    const rows = sqlite
      .prepare(
        `SELECT id, parent_id AS parentId, title FROM nodes WHERE space_id IN (${placeholders}) AND deleted_at IS NULL`,
      )
      .all(...spaceIds) as Array<{ id: string; parentId: string | null; title: string }>;
    return buildNodePathsFromRows(rows);
  }

  return {
    indexNode(node): void {
      pendingIndexNodes.delete(node.id);
      indexSingleTx(node);
    },

    scheduleIndexNode(node): void {
      pendingIndexNodes.set(node.id, node);
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          try {
            flushPendingSync();
          } catch (err) {
            console.error("[merak:search] deferred FTS index flush failed:", err);
          }
        }, FTS_BATCH_DEBOUNCE_MS);
        flushTimer.unref?.();
      }
    },

    flushPending(): void {
      flushPendingSync();
    },

    removeNode(nodeId): void {
      pendingIndexNodes.delete(nodeId);
      removeSingleTx(nodeId);
    },

    async search(
      ctx: AuthContext,
      query: string,
      opts?: { spaceId?: string; types?: NodeType[]; limit?: number },
    ): Promise<SearchResultDto[]> {
      flushPendingSync();
      const tokens = tokenizeSearchQuery(query);
      if (tokens.length === 0) {
        return [];
      }

      if (opts?.spaceId) {
        requireSpaceAccess(ctx, opts.spaceId);
      }

      const limit = Math.min(Math.max(Math.trunc(opts?.limit ?? 20), 1), 100);
      const baseConditions: string[] = [
        "f.space_id IN (SELECT space_id FROM space_members WHERE user_id = ?)",
      ];
      const baseParams: Array<string | number> = [ctx.userId];

      if (opts?.spaceId) {
        baseConditions.push("f.space_id = ?");
        baseParams.push(opts.spaceId);
      } else if (
        ctx.authType === "mcp-token" &&
        ctx.tokenScopes &&
        ctx.tokenScopes.spaceIds !== "*"
      ) {
        const allowed = ctx.tokenScopes.spaceIds;
        if (allowed.length === 0) {
          return [];
        }
        const placeholders = allowed.map(() => "?").join(", ");
        baseConditions.push(`f.space_id IN (${placeholders})`);
        baseParams.push(...allowed);
      }

      if (opts?.types && opts.types.length > 0) {
        const typePlaceholders = opts.types.map(() => "?").join(", ");
        baseConditions.push(`f.type IN (${typePlaceholders})`);
        baseParams.push(...opts.types);
      }

      const canUseTrigramFts = tokens.every((t) => [...t].length >= 3);
      let rows: SearchRow[] | null = null;

      if (canUseTrigramFts) {
        try {
          const ftsQuery = tokens.map((token) => `"${token}"`).join(" ");
          const sql = `
            SELECT
              f.node_id AS nodeId,
              f.space_id AS spaceId,
              f.type,
              f.title,
              snippet(nodes_fts, 4, '<mark>', '</mark>', '...', 24) AS snippet,
              bm25(nodes_fts, 0.0, 0.0, 0.0, 2.0, 1.0) AS rank,
              n.version AS version,
              n.updated_at AS updatedAt
            FROM nodes_fts f
            INNER JOIN nodes n ON n.id = f.node_id AND n.deleted_at IS NULL
            WHERE nodes_fts MATCH ? AND ${baseConditions.join(" AND ")}
            ORDER BY rank ASC
            LIMIT ?
          `;
          rows = sqlite.prepare(sql).all(ftsQuery, ...baseParams, limit) as SearchRow[];
        } catch {
          rows = null;
        }
      }

      if (rows === null) {
        const likeConditions: string[] = [];
        const likeParams: Array<string | number> = [];
        for (const token of tokens) {
          const pattern = `%${escapeLikePattern(token.toLowerCase())}%`;
          likeConditions.push(
            "(LOWER(f.title) LIKE ? ESCAPE '\\' OR LOWER(f.body) LIKE ? ESCAPE '\\')",
          );
          likeParams.push(pattern, pattern);
        }

        const sql = `
          SELECT
            f.node_id AS nodeId,
            f.space_id AS spaceId,
            f.type,
            f.title,
            substr(f.body, 1, 140) AS snippet,
            CASE WHEN LOWER(f.title) LIKE ? ESCAPE '\\' THEN -2.0 ELSE -1.0 END AS rank,
            n.version AS version,
            n.updated_at AS updatedAt
          FROM nodes_fts f
          INNER JOIN nodes n ON n.id = f.node_id AND n.deleted_at IS NULL
          WHERE ${likeConditions.join(" AND ")} AND ${baseConditions.join(" AND ")}
          ORDER BY rank ASC, n.updated_at DESC
          LIMIT ?
        `;
        const firstPattern = `%${escapeLikePattern(tokens[0]!.toLowerCase())}%`;
        rows = sqlite
          .prepare(sql)
          .all(firstPattern, ...likeParams, ...baseParams, limit) as SearchRow[];
      }

      const spaceIds = [...new Set(rows.map((r) => r.spaceId))];
      const pathMap = buildNodePaths(spaceIds);

      return rows.map((row) => {
        const path = pathMap.get(row.nodeId);
        return {
          nodeId: row.nodeId,
          spaceId: row.spaceId,
          type: row.type,
          title: row.title,
          snippet: row.snippet ?? "",
          rank: row.rank,
          version: row.version,
          updatedAt: row.updatedAt,
          ...(path ? { path } : {}),
        };
      });
    },
  };
}

function createPostgresSearchService(pool: pg.Pool): SearchService {
  let backfillAttempted = false;

  async function ensureBackfilled(): Promise<void> {
    if (backfillAttempted) return;
    backfillAttempted = true;

    const existing = await pool.query<{ ok: number }>(
      "SELECT 1 AS ok FROM nodes_search LIMIT 1",
    );
    if ((existing.rowCount ?? 0) > 0) return;

    const activeNodes = await pool.query<{
      id: string;
      spaceId: string;
      type: string;
      title: string;
      content: string;
      propertiesJson: string | null;
    }>(
      `SELECT n.id, n.space_id AS "spaceId", n.type, n.title, n.content, n.properties_json AS "propertiesJson"
       FROM nodes n
       WHERE n.deleted_at IS NULL`,
    );

    if (activeNodes.rows.length === 0) return;

    for (const n of activeNodes.rows) {
      const props = parsePropertiesJson(n.propertiesJson);
      const body = buildIndexedBody(n.type, n.content, props);
      await pool.query(
        `INSERT INTO nodes_search (node_id, space_id, type, title, body)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (node_id) DO UPDATE SET
           space_id = EXCLUDED.space_id,
           type = EXCLUDED.type,
           title = EXCLUDED.title,
           body = EXCLUDED.body`,
        [n.id, n.spaceId, n.type, n.title, body],
      );
    }
  }

  async function buildNodePaths(spaceIds: string[]): Promise<Map<string, string>> {
    if (spaceIds.length === 0) return new Map();
    const res = await pool.query<{ id: string; parentId: string | null; title: string }>(
      `SELECT id, parent_id AS "parentId", title
       FROM nodes
       WHERE space_id = ANY($1::text[]) AND deleted_at IS NULL`,
      [spaceIds],
    );
    return buildNodePathsFromRows(res.rows);
  }

  type PgSearchIndexNode = Parameters<SearchService["indexNode"]>[0];
  const pendingPgNodes = new Map<string, PgSearchIndexNode>();
  let pgFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let pgFlushInFlight: Promise<void> | null = null;
  const PG_BATCH_DEBOUNCE_MS = 1500;

  async function flushPgPending(): Promise<void> {
    if (pgFlushTimer) {
      clearTimeout(pgFlushTimer);
      pgFlushTimer = null;
    }
    if (pgFlushInFlight) {
      await pgFlushInFlight;
    }
    if (pendingPgNodes.size === 0) return;

    const batch = Array.from(pendingPgNodes.values());
    pendingPgNodes.clear();

    const ids: string[] = [];
    const spaceIds: string[] = [];
    const types: string[] = [];
    const titles: string[] = [];
    const bodies: string[] = [];
    for (const node of batch) {
      ids.push(node.id);
      spaceIds.push(node.spaceId);
      types.push(node.type);
      titles.push(node.title);
      bodies.push(buildIndexedBody(node.type, node.content, node.properties));
    }

    const run = pool
      .query(
        `INSERT INTO nodes_search (node_id, space_id, type, title, body)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
         ON CONFLICT (node_id) DO UPDATE SET
           space_id = EXCLUDED.space_id,
           type = EXCLUDED.type,
           title = EXCLUDED.title,
           body = EXCLUDED.body`,
        [ids, spaceIds, types, titles, bodies],
      )
      .then(() => undefined);

    pgFlushInFlight = run;
    try {
      await run;
    } finally {
      if (pgFlushInFlight === run) {
        pgFlushInFlight = null;
      }
    }
  }

  return {
    ensureReady: ensureBackfilled,

    async indexNode(node): Promise<void> {
      pendingPgNodes.delete(node.id);
      const body = buildIndexedBody(node.type, node.content, node.properties);
      await pool.query(
        `INSERT INTO nodes_search (node_id, space_id, type, title, body)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (node_id) DO UPDATE SET
           space_id = EXCLUDED.space_id,
           type = EXCLUDED.type,
           title = EXCLUDED.title,
           body = EXCLUDED.body`,
        [node.id, node.spaceId, node.type, node.title, body],
      );
    },

    scheduleIndexNode(node): void {
      pendingPgNodes.set(node.id, node);
      if (!pgFlushTimer) {
        pgFlushTimer = setTimeout(() => {
          pgFlushTimer = null;
          void flushPgPending().catch((err) => {
            console.error("[merak:search] deferred PG search index flush failed:", err);
          });
        }, PG_BATCH_DEBOUNCE_MS);
        pgFlushTimer.unref?.();
      }
    },

    async flushPending(): Promise<void> {
      await flushPgPending();
    },

    async removeNode(nodeId): Promise<void> {
      pendingPgNodes.delete(nodeId);
      await pool.query("DELETE FROM nodes_search WHERE node_id = $1", [nodeId]);
    },

    async search(
      ctx: AuthContext,
      query: string,
      opts?: { spaceId?: string; types?: NodeType[]; limit?: number },
    ): Promise<SearchResultDto[]> {
      await ensureBackfilled();
      await flushPgPending();

      const tokens = tokenizeSearchQuery(query);
      if (tokens.length === 0) {
        return [];
      }

      if (opts?.spaceId) {
        requireSpaceAccess(ctx, opts.spaceId);
      }

      const limit = Math.min(Math.max(Math.trunc(opts?.limit ?? 20), 1), 100);
      const params: Array<string | number | string[]> = [];
      const addParam = (val: string | number | string[]) => {
        params.push(val);
        return `$${params.length}`;
      };

      const userParam = addParam(ctx.userId);
      const conditions: string[] = [
        `f.space_id IN (SELECT space_id FROM space_members WHERE user_id = ${userParam})`,
      ];

      if (opts?.spaceId) {
        const spaceParam = addParam(opts.spaceId);
        conditions.push(`f.space_id = ${spaceParam}`);
      } else if (
        ctx.authType === "mcp-token" &&
        ctx.tokenScopes &&
        ctx.tokenScopes.spaceIds !== "*"
      ) {
        const allowed = ctx.tokenScopes.spaceIds;
        if (allowed.length === 0) {
          return [];
        }
        const allowedParam = addParam(allowed);
        conditions.push(`f.space_id = ANY(${allowedParam}::text[])`);
      }

      if (opts?.types && opts.types.length > 0) {
        const typesParam = addParam(opts.types);
        conditions.push(`f.type = ANY(${typesParam}::text[])`);
      }

      let firstPatternParam = "";
      for (let i = 0; i < tokens.length; i++) {
        const pattern = `%${escapeLikePattern(tokens[i]!)}%`;
        const patParam = addParam(pattern);
        if (i === 0) firstPatternParam = patParam;
        conditions.push(
          `(f.title ILIKE ${patParam} ESCAPE '\\' OR f.body ILIKE ${patParam} ESCAPE '\\')`,
        );
      }

      const limitParam = addParam(limit);
      const sql = `
        SELECT
          f.node_id AS "nodeId",
          f.space_id AS "spaceId",
          f.type,
          f.title,
          f.body,
          CASE WHEN f.title ILIKE ${firstPatternParam} ESCAPE '\\' THEN -2.0 ELSE -1.0 END AS rank,
          n.version AS version,
          n.updated_at AS "updatedAt"
        FROM nodes_search f
        INNER JOIN nodes n ON n.id = f.node_id AND n.deleted_at IS NULL
        WHERE ${conditions.join(" AND ")}
        ORDER BY rank ASC, n.updated_at DESC
        LIMIT ${limitParam}
      `;

      const res = await pool.query<{
        nodeId: string;
        spaceId: string;
        type: NodeType;
        title: string;
        body: string;
        rank: number;
        version: number;
        updatedAt: string;
      }>(sql, params);

      const spaceIds = [...new Set(res.rows.map((r) => r.spaceId))];
      const pathMap = await buildNodePaths(spaceIds);

      return res.rows.map((row) => {
        const nodePath = pathMap.get(row.nodeId);
        return {
          nodeId: row.nodeId,
          spaceId: row.spaceId,
          type: row.type,
          title: row.title,
          snippet: buildHighlightedSnippet(row.body ?? "", tokens),
          rank: Number(row.rank),
          version: row.version,
          updatedAt: row.updatedAt,
          ...(nodePath ? { path: nodePath } : {}),
        };
      });
    },
  };
}

export interface SearchServiceDeps {
  sqlite?: InstanceType<typeof Database> | null;
  pgPool?: pg.Pool | null;
}

export function createSearchService(
  depsOrSqlite: InstanceType<typeof Database> | SearchServiceDeps,
): SearchService {
  if ("prepare" in depsOrSqlite) {
    return createSqliteSearchService(depsOrSqlite);
  }
  if (depsOrSqlite.pgPool) {
    return createPostgresSearchService(depsOrSqlite.pgPool);
  }
  if (depsOrSqlite.sqlite) {
    return createSqliteSearchService(depsOrSqlite.sqlite);
  }
  throw new Error("createSearchService requires either sqlite or pgPool");
}
