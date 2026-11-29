import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { env } from "../env.js";
import { encodeRevisionBlob } from "../services/revision-store.js";
import * as schema from "./schema.js";

fs.mkdirSync(env.DATA_DIR, { recursive: true });
fs.mkdirSync(env.MEDIA_DIR, { recursive: true });
fs.mkdirSync(path.dirname(env.DB_PATH), { recursive: true });

export const sqlite: InstanceType<typeof Database> = new Database(env.DB_PATH);
sqlite.pragma("busy_timeout = 5000");
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

export const db = drizzle(sqlite, { schema });

export function ensureDatabaseReady(): void {
  const existingFts = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'nodes_fts'")
    .get() as { sql?: string } | undefined;

  if (existingFts?.sql && !existingFts.sql.toLowerCase().includes("trigram")) {
    sqlite.exec("DROP TABLE IF EXISTS nodes_fts;");
  }

  sqlite.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
      node_id UNINDEXED,
      space_id UNINDEXED,
      org_id UNINDEXED,
      type UNINDEXED,
      title,
      body,
      tokenize = 'trigram'
    );

    CREATE TABLE IF NOT EXISTS revision_blobs (
      sha256 TEXT PRIMARY KEY,
      encoding TEXT NOT NULL DEFAULT 'utf8' CHECK (encoding IN ('utf8', 'gzip')),
      raw_bytes INTEGER NOT NULL,
      stored_bytes INTEGER NOT NULL,
      data BLOB NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS node_revisions (
      id TEXT PRIMARY KEY,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      title TEXT NOT NULL,
      content_sha256 TEXT NOT NULL REFERENCES revision_blobs(sha256),
      content_bytes INTEGER NOT NULL DEFAULT 0,
      actor_type TEXT NOT NULL DEFAULT 'human' CHECK (actor_type IN ('human', 'agent')),
      actor_id TEXT NOT NULL,
      token_id TEXT,
      token_name TEXT,
      summary TEXT,
      edit_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS node_revisions_node_ver_idx
      ON node_revisions(node_id, version);

    CREATE TABLE IF NOT EXISTS comment_threads (
      id TEXT PRIMARY KEY,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      block_index INTEGER NOT NULL,
      block_type TEXT NOT NULL,
      quote TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      resolved_by TEXT REFERENCES user(id) ON DELETE SET NULL,
      resolved_at TEXT,
      created_by TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS comment_threads_node_idx
      ON comment_threads(node_id, status, block_index);

    CREATE TABLE IF NOT EXISTS comment_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      author_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS comment_messages_thread_idx
      ON comment_messages(thread_id, created_at);
  `);

  const hasNodesTable = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'nodes'")
    .get();
  if (hasNodesTable) {
    const existingColumns = new Set(
      (sqlite.prepare("PRAGMA table_info(nodes)").all() as Array<{ name: string }>).map(
        (col) => col.name,
      ),
    );
    const missingColumns: Array<[string, string]> = [
      ["is_locked", "ALTER TABLE nodes ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 0"],
      ["appearance_json", "ALTER TABLE nodes ADD COLUMN appearance_json TEXT NOT NULL DEFAULT '{}'"],
      ["properties_json", "ALTER TABLE nodes ADD COLUMN properties_json TEXT NOT NULL DEFAULT '{}'"],
      ["updated_actor_type", "ALTER TABLE nodes ADD COLUMN updated_actor_type TEXT NOT NULL DEFAULT 'human'"],
      ["updated_token_name", "ALTER TABLE nodes ADD COLUMN updated_token_name TEXT"],
    ];
    for (const [name, ddl] of missingColumns) {
      if (!existingColumns.has(name)) {
        sqlite.exec(ddl);
      }
    }
  }

  const revColumns = new Set(
    (sqlite.prepare("PRAGMA table_info(node_revisions)").all() as Array<{ name: string }>).map(
      (col) => col.name,
    ),
  );
  if (revColumns.has("content") && !revColumns.has("content_sha256")) {
    const migrateCas = sqlite.transaction(() => {
      const legacyRows = sqlite
        .prepare(
          `SELECT id, node_id, version, title, content, actor_type, actor_id, token_id, token_name, summary, created_at
           FROM node_revisions`,
        )
        .all() as Array<{
        id: string;
        node_id: string;
        version: number;
        title: string;
        content: string | null;
        actor_type: string;
        actor_id: string;
        token_id: string | null;
        token_name: string | null;
        summary: string | null;
        created_at: string;
      }>;

      sqlite.exec(`
        DROP TABLE IF EXISTS node_revisions_cas;
        CREATE TABLE node_revisions_cas (
          id TEXT PRIMARY KEY,
          node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          version INTEGER NOT NULL,
          title TEXT NOT NULL,
          content_sha256 TEXT NOT NULL REFERENCES revision_blobs(sha256),
          content_bytes INTEGER NOT NULL DEFAULT 0,
          actor_type TEXT NOT NULL DEFAULT 'human' CHECK (actor_type IN ('human', 'agent')),
          actor_id TEXT NOT NULL,
          token_id TEXT,
          token_name TEXT,
          summary TEXT,
          edit_count INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);

      const insertBlob = sqlite.prepare(
        `INSERT OR IGNORE INTO revision_blobs (sha256, encoding, raw_bytes, stored_bytes, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const insertRev = sqlite.prepare(
        `INSERT INTO node_revisions_cas (
          id, node_id, version, title, content_sha256, content_bytes,
          actor_type, actor_id, token_id, token_name, summary, edit_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      );

      for (const row of legacyRows) {
        const blob = encodeRevisionBlob(row.content ?? "");
        insertBlob.run(
          blob.sha256,
          blob.encoding,
          blob.rawBytes,
          blob.storedBytes,
          blob.data,
          row.created_at,
        );
        insertRev.run(
          row.id,
          row.node_id,
          row.version,
          row.title,
          blob.sha256,
          blob.rawBytes,
          row.actor_type === "agent" ? "agent" : "human",
          row.actor_id,
          row.token_id,
          row.token_name,
          row.summary,
          row.created_at,
          row.created_at,
        );
      }

      sqlite.exec(`
        DROP TABLE node_revisions;
        ALTER TABLE node_revisions_cas RENAME TO node_revisions;
        CREATE UNIQUE INDEX IF NOT EXISTS node_revisions_node_ver_idx
          ON node_revisions(node_id, version);
      `);
    });
    migrateCas();
  }
}
