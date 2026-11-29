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
    CREATE TABLE IF NOT EXISTS user (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      email_verified INTEGER NOT NULL DEFAULT 0,
      image TEXT,
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session (
      id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      active_organization_id TEXT
    );

    CREATE TABLE IF NOT EXISTS account (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      access_token TEXT,
      refresh_token TEXT,
      id_token TEXT,
      access_token_expires_at INTEGER,
      refresh_token_expires_at INTEGER,
      scope TEXT,
      password TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS verification (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      value TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organization (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      logo TEXT,
      created_at INTEGER NOT NULL,
      metadata TEXT
    );

    CREATE TABLE IF NOT EXISTS member (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      created_at INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS member_org_user_idx
      ON member(organization_id, user_id);

    CREATE TABLE IF NOT EXISTS invitation (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      role TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      inviter_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
      visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('shared', 'private')),
      owner_user_id TEXT REFERENCES user(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      icon TEXT,
      description TEXT,
      sort_order TEXT NOT NULL DEFAULT 'i',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS spaces_org_slug_idx
      ON spaces(org_id, slug);
    CREATE INDEX IF NOT EXISTS spaces_org_visibility_idx
      ON spaces(org_id, visibility, sort_order);

    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('doc', 'excalidraw', 'html', 'canvas', 'folder')),
      title TEXT NOT NULL,
      icon TEXT,
      sort_order TEXT NOT NULL DEFAULT 'i',
      content TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      is_locked INTEGER NOT NULL DEFAULT 0,
      appearance_json TEXT NOT NULL DEFAULT '{}',
      properties_json TEXT NOT NULL DEFAULT '{}',
      updated_actor_type TEXT NOT NULL DEFAULT 'human' CHECK (updated_actor_type IN ('human', 'agent')),
      updated_token_name TEXT,
      created_by TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );

    CREATE INDEX IF NOT EXISTS nodes_tree_idx
      ON nodes(space_id, parent_id, sort_order);
    CREATE INDEX IF NOT EXISTS nodes_deleted_idx
      ON nodes(space_id, deleted_at);

    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
      space_id TEXT REFERENCES spaces(id) ON DELETE SET NULL,
      sha256 TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      width INTEGER,
      height INTEGER,
      storage_key TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS media_org_sha_idx
      ON media(org_id, sha256);

    CREATE TABLE IF NOT EXISTS media_refs (
      media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      PRIMARY KEY (media_id, node_id)
    );

    CREATE TABLE IF NOT EXISTS mcp_tokens (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      last_used_at TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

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

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS invite_codes (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      note TEXT,
      grant_org_id TEXT REFERENCES organization(id) ON DELETE SET NULL,
      grant_role TEXT NOT NULL DEFAULT 'member' CHECK (grant_role IN ('member', 'admin')),
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_by TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS invite_codes_created_idx
      ON invite_codes(created_at);
  `);

  sqlite
    .prepare(
      `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('registration_mode', ?, ?)`,
    )
    .run(env.DEFAULT_REGISTRATION_MODE, new Date().toISOString());

  const hasUserTable = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user'")
    .get();
  if (hasUserTable) {
    const userColumns = new Set(
      (sqlite.prepare("PRAGMA table_info(user)").all() as Array<{ name: string }>).map(
        (col) => col.name,
      ),
    );
    if (!userColumns.has("is_admin")) {
      sqlite.exec("ALTER TABLE user ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
    }

    if (env.ADMIN_EMAILS.length > 0) {
      const placeholders = env.ADMIN_EMAILS.map(() => "?").join(", ");
      sqlite
        .prepare(`UPDATE user SET is_admin = 1 WHERE LOWER(email) IN (${placeholders})`)
        .run(...env.ADMIN_EMAILS);
    }

    const existingAdmin = sqlite
      .prepare("SELECT 1 FROM user WHERE is_admin = 1 LIMIT 1")
      .get();
    if (!existingAdmin) {
      const firstUser = sqlite
        .prepare("SELECT id FROM user ORDER BY created_at ASC LIMIT 1")
        .get() as { id: string } | undefined;
      if (firstUser) {
        sqlite.prepare("UPDATE user SET is_admin = 1 WHERE id = ?").run(firstUser.id);
      }
    }
  }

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
