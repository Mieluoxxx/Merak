import {
  extractCanvasText,
  extractExcalidrawText,
  nodePropertiesSchema,
  type NodeProperties,
  type NodeType,
  type SearchResultDto,
} from "@merak/shared";
import type Database from "better-sqlite3";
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

function buildIndexedBody(type: string, content: string, properties?: NodeProperties): string {
  const body = extractBodyText(type, content);
  const propsText = extractPropertiesText(properties);
  if (!propsText) return body;
  return body ? `${body}\n${propsText}` : propsText;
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

export function createSearchService(
  sqlite: InstanceType<typeof Database>,
): SearchService {
  const existingFts = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'nodes_fts'")
    .get() as { sql?: string } | undefined;

  const needsRebuild = !existingFts?.sql || !existingFts.sql.toLowerCase().includes("trigram");
  if (needsRebuild) {
    sqlite.exec(`
      DROP TABLE IF EXISTS nodes_fts;
      CREATE VIRTUAL TABLE nodes_fts USING fts5(
        node_id UNINDEXED,
        space_id UNINDEXED,
        org_id UNINDEXED,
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
          `SELECT n.id, n.space_id AS spaceId, s.org_id AS orgId, n.type, n.title, n.content, n.properties_json AS propertiesJson
           FROM nodes n
           INNER JOIN spaces s ON n.space_id = s.id
           WHERE n.deleted_at IS NULL`,
        )
        .all() as Array<{
        id: string;
        spaceId: string;
        orgId: string;
        type: string;
        title: string;
        content: string;
        propertiesJson?: string;
      }>;

      const backfillStmt = sqlite.prepare(
        "INSERT INTO nodes_fts (node_id, space_id, org_id, type, title, body) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const backfillTx = sqlite.transaction(() => {
        for (const n of existingNodes) {
          const props = parsePropertiesJson(n.propertiesJson);
          backfillStmt.run(
            n.id,
            n.spaceId,
            n.orgId,
            n.type,
            n.title,
            buildIndexedBody(n.type, n.content, props),
          );
        }
      });
      backfillTx();
    }
  }

  const deleteStmt = sqlite.prepare("DELETE FROM nodes_fts WHERE node_id = ?");
  const insertStmt = sqlite.prepare(
    "INSERT INTO nodes_fts (node_id, space_id, org_id, type, title, body) VALUES (?, ?, ?, ?, ?, ?)",
  );

  function buildNodePaths(spaceIds: string[]): Map<string, string> {
    const pathMap = new Map<string, string>();
    if (spaceIds.length === 0) return pathMap;

    const placeholders = spaceIds.map(() => "?").join(", ");
    const rows = sqlite
      .prepare(
        `SELECT id, parent_id AS parentId, title FROM nodes WHERE space_id IN (${placeholders}) AND deleted_at IS NULL`,
      )
      .all(...spaceIds) as Array<{ id: string; parentId: string | null; title: string }>;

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

  return {
    indexNode(node): void {
      const body = buildIndexedBody(node.type, node.content, node.properties);
      deleteStmt.run(node.id);
      insertStmt.run(
        node.id,
        node.spaceId,
        node.orgId,
        node.type,
        node.title,
        body,
      );
    },

    removeNode(nodeId): void {
      deleteStmt.run(nodeId);
    },

    async search(
      ctx: AuthContext,
      query: string,
      opts?: { spaceId?: string; types?: NodeType[]; limit?: number },
    ): Promise<SearchResultDto[]> {
      const tokens = tokenizeSearchQuery(query);
      if (tokens.length === 0) {
        return [];
      }

      if (opts?.spaceId) {
        requireSpaceAccess(ctx, opts.spaceId);
      }

      const limit = Math.min(Math.max(Math.trunc(opts?.limit ?? 20), 1), 100);
      const baseConditions: string[] = [
        "f.org_id = ?",
        "f.space_id IN (SELECT id FROM spaces WHERE org_id = ? AND (visibility = 'shared' OR owner_user_id = ?))",
      ];
      const baseParams: Array<string | number> = [ctx.orgId, ctx.orgId, ctx.userId];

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
              snippet(nodes_fts, 5, '<mark>', '</mark>', '...', 24) AS snippet,
              bm25(nodes_fts, 0.0, 0.0, 0.0, 0.0, 2.0, 1.0) AS rank,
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
