import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env, type DbProvider } from "../env.js";
import { encodeRevisionBlob } from "../services/revision-store.js";
import * as pgSchema from "./schema.pg.js";
import * as sqliteSchema from "./schema.sqlite.js";

export type { DbProvider };
export type SqliteMerakDb = ReturnType<typeof drizzleSqlite<typeof sqliteSchema>>;
export type PgMerakDb = NodePgDatabase<typeof pgSchema>;
export type MerakDb = SqliteMerakDb;

export const dbDialect: DbProvider = env.DB_PROVIDER;

if (env.STORAGE_PROVIDER === "local") {
  fs.mkdirSync(env.MEDIA_DIR, { recursive: true });
}

function isLocalPgHost(host: string | undefined): boolean {
  if (!host) return false;
  const normalized = host.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized.startsWith("/")
  );
}

function buildPgPoolConfig(): pg.PoolConfig {
  const poolConfig: pg.PoolConfig = {
    max: env.DATABASE_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };

  let parsedHost: string | undefined;
  let parsedSslMode: string | undefined;
  let hasCertConfig = false;

  if (env.DATABASE_URL) {
    try {
      const url = new URL(env.DATABASE_URL);
      parsedHost = url.searchParams.get("host") || url.hostname || undefined;
      parsedSslMode = url.searchParams.get("sslmode")?.toLowerCase() ?? undefined;
      hasCertConfig =
        url.searchParams.has("sslrootcert") ||
        url.searchParams.has("sslcert") ||
        url.searchParams.has("sslkey");

      // Avoid pg-connection-string sslmode deprecation warnings when we resolve SSL explicitly.
      if (!hasCertConfig && parsedSslMode) {
        url.searchParams.delete("sslmode");
      }
      poolConfig.connectionString = url.toString();
    } catch {
      poolConfig.connectionString = env.DATABASE_URL;
    }
  }

  if (env.CLOUD_SQL_CONNECTION_NAME && (!parsedHost || parsedHost === "localhost")) {
    poolConfig.host = `/cloudsql/${env.CLOUD_SQL_CONNECTION_NAME}`;
    parsedHost = poolConfig.host;
  }

  const effectiveHost = poolConfig.host ?? parsedHost;
  const isUnixSocket = typeof effectiveHost === "string" && effectiveHost.startsWith("/");

  if (!hasCertConfig) {
    if (isUnixSocket || env.DATABASE_SSL === "disable" || parsedSslMode === "disable") {
      poolConfig.ssl = false;
    } else if (
      env.DATABASE_SSL === "require" ||
      parsedSslMode === "verify-full" ||
      parsedSslMode === "verify-ca"
    ) {
      poolConfig.ssl = { rejectUnauthorized: true };
    } else if (env.DATABASE_SSL === "no-verify" || parsedSslMode === "no-verify") {
      poolConfig.ssl = { rejectUnauthorized: false };
    } else if (parsedSslMode === "require" || parsedSslMode === "prefer") {
      poolConfig.ssl = { rejectUnauthorized: false };
    } else {
      poolConfig.ssl = isLocalPgHost(effectiveHost) ? false : { rejectUnauthorized: false };
    }
  }

  return poolConfig;
}

let sqliteInstance: InstanceType<typeof Database> | null = null;
let pgPoolInstance: pg.Pool | null = null;
let dbInstance: MerakDb;

if (dbDialect === "sqlite") {
  fs.mkdirSync(env.DATA_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(env.DB_PATH), { recursive: true });

  sqliteInstance = new Database(env.DB_PATH);
  sqliteInstance.pragma("busy_timeout = 5000");
  sqliteInstance.pragma("journal_mode = WAL");
  sqliteInstance.pragma("synchronous = NORMAL");
  sqliteInstance.pragma("foreign_keys = ON");
  sqliteInstance.pragma("cache_size = -65536");
  sqliteInstance.pragma("mmap_size = 268435456");
  sqliteInstance.pragma("temp_store = MEMORY");
  sqliteInstance.pragma("journal_size_limit = 67108864");

  dbInstance = drizzleSqlite(sqliteInstance, { schema: sqliteSchema });
} else {
  pgPoolInstance = new pg.Pool(buildPgPoolConfig());
  const pgDrizzle = drizzlePg(pgPoolInstance, { schema: pgSchema });
  dbInstance = pgDrizzle as unknown as MerakDb;
}

export const sqlite: InstanceType<typeof Database> | null = sqliteInstance;
export const pgPool: pg.Pool | null = pgPoolInstance;
export const db: MerakDb = dbInstance;

function ensureSqliteDatabaseReady(conn: InstanceType<typeof Database>): void {
  const existingFts = conn
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'nodes_fts'")
    .get() as { sql?: string } | undefined;

  if (
    existingFts?.sql &&
    (!existingFts.sql.toLowerCase().includes("trigram") ||
      existingFts.sql.toLowerCase().includes("org_id"))
  ) {
    conn.exec("DROP TABLE IF EXISTS nodes_fts;");
  }

  conn.exec(`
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
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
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

    CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY,
      visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('shared', 'private')),
      owner_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      icon TEXT,
      description TEXT,
      sort_order TEXT NOT NULL DEFAULT 'i',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS spaces_owner_slug_idx
      ON spaces(owner_user_id, slug);
    CREATE INDEX IF NOT EXISTS spaces_visibility_sort_idx
      ON spaces(visibility, sort_order);

    CREATE TABLE IF NOT EXISTS space_members (
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('owner', 'editor', 'viewer')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (space_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS space_members_user_idx
      ON space_members(user_id);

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
      collab_generation INTEGER NOT NULL DEFAULT 1,
      collab_projected_seq INTEGER NOT NULL DEFAULT 0,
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
    CREATE INDEX IF NOT EXISTS nodes_parent_active_idx
      ON nodes(parent_id, deleted_at);

    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY,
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

    CREATE INDEX IF NOT EXISTS media_space_sha_idx
      ON media(space_id, sha256);
    CREATE INDEX IF NOT EXISTS media_creator_sha_idx
      ON media(created_by, sha256);

    CREATE TABLE IF NOT EXISTS media_refs (
      media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      PRIMARY KEY (media_id, node_id)
    );

    CREATE INDEX IF NOT EXISTS media_refs_node_idx
      ON media_refs(node_id);

    CREATE TABLE IF NOT EXISTS mcp_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      last_used_at TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS mcp_tokens_user_idx
      ON mcp_tokens(user_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
      node_id UNINDEXED,
      space_id UNINDEXED,
      type UNINDEXED,
      title,
      body,
      tokenize = 'trigram'
    );

    CREATE TABLE IF NOT EXISTS revision_blobs (
      sha256 TEXT PRIMARY KEY,
      encoding TEXT NOT NULL DEFAULT 'utf8' CHECK (encoding IN ('utf8', 'gzip', 'zstd', 'zstd_delta')),
      raw_bytes INTEGER NOT NULL,
      stored_bytes INTEGER NOT NULL,
      delta_base_sha256 TEXT REFERENCES revision_blobs(sha256),
      delta_depth INTEGER NOT NULL DEFAULT 0,
      chain_stored_bytes INTEGER NOT NULL DEFAULT 0,
      data BLOB NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_touched_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (
        (encoding = 'zstd_delta' AND delta_base_sha256 IS NOT NULL AND delta_base_sha256 <> sha256 AND delta_depth > 0)
        OR
        (encoding <> 'zstd_delta' AND delta_base_sha256 IS NULL AND delta_depth = 0)
      )
    );

    CREATE INDEX IF NOT EXISTS revision_blobs_base_idx
      ON revision_blobs(delta_base_sha256)
      WHERE delta_base_sha256 IS NOT NULL;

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
      is_pinned INTEGER NOT NULL DEFAULT 0,
      pin_label TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS node_revisions_node_ver_idx
      ON node_revisions(node_id, version);
    CREATE INDEX IF NOT EXISTS node_revisions_sha_idx
      ON node_revisions(content_sha256);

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

    CREATE TABLE IF NOT EXISTS node_yjs_snapshots (
      node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
      collab_generation INTEGER NOT NULL DEFAULT 1,
      last_update_id INTEGER NOT NULL DEFAULT 0,
      state BLOB NOT NULL,
      state_vector BLOB NOT NULL,
      base_version INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS node_yjs_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      collab_generation INTEGER NOT NULL DEFAULT 1,
      update_data BLOB NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS invite_codes (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      note TEXT,
      grant_space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
      grant_role TEXT NOT NULL DEFAULT 'editor' CHECK (grant_role IN ('editor', 'viewer')),
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_by TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS invite_codes_created_idx
      ON invite_codes(created_at);
    CREATE INDEX IF NOT EXISTS invite_codes_space_idx
      ON invite_codes(grant_space_id);
  `);

  conn
    .prepare(
      `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('registration_mode', ?, ?)`,
    )
    .run(env.DEFAULT_REGISTRATION_MODE, new Date().toISOString());

  const hasUserTable = conn
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user'")
    .get();
  if (hasUserTable) {
    const userColumns = new Set(
      (conn.prepare("PRAGMA table_info(user)").all() as Array<{ name: string }>).map(
        (col) => col.name,
      ),
    );
    if (!userColumns.has("is_admin")) {
      conn.exec("ALTER TABLE user ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
    }

    if (env.ADMIN_EMAILS.length > 0) {
      const placeholders = env.ADMIN_EMAILS.map(() => "?").join(", ");
      conn
        .prepare(`UPDATE user SET is_admin = 1 WHERE LOWER(email) IN (${placeholders})`)
        .run(...env.ADMIN_EMAILS);
    }

    const existingAdmin = conn
      .prepare("SELECT 1 FROM user WHERE is_admin = 1 LIMIT 1")
      .get();
    if (!existingAdmin) {
      const firstUser = conn
        .prepare("SELECT id FROM user ORDER BY created_at ASC LIMIT 1")
        .get() as { id: string } | undefined;
      if (firstUser) {
        conn.prepare("UPDATE user SET is_admin = 1 WHERE id = ?").run(firstUser.id);
      }
    }
  }

  const hasNodesTable = conn
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'nodes'")
    .get();
  if (hasNodesTable) {
    const existingColumns = new Set(
      (conn.prepare("PRAGMA table_info(nodes)").all() as Array<{ name: string }>).map(
        (col) => col.name,
      ),
    );
    const missingColumns: Array<[string, string]> = [
      ["collab_generation", "ALTER TABLE nodes ADD COLUMN collab_generation INTEGER NOT NULL DEFAULT 1"],
      ["collab_projected_seq", "ALTER TABLE nodes ADD COLUMN collab_projected_seq INTEGER NOT NULL DEFAULT 0"],
      ["is_locked", "ALTER TABLE nodes ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 0"],
      ["appearance_json", "ALTER TABLE nodes ADD COLUMN appearance_json TEXT NOT NULL DEFAULT '{}'"],
      ["properties_json", "ALTER TABLE nodes ADD COLUMN properties_json TEXT NOT NULL DEFAULT '{}'"],
      ["updated_actor_type", "ALTER TABLE nodes ADD COLUMN updated_actor_type TEXT NOT NULL DEFAULT 'human'"],
      ["updated_token_name", "ALTER TABLE nodes ADD COLUMN updated_token_name TEXT"],
    ];
    for (const [name, ddl] of missingColumns) {
      if (!existingColumns.has(name)) {
        conn.exec(ddl);
      }
    }

    const snapCols = new Set(
      (conn.prepare("PRAGMA table_info(node_yjs_snapshots)").all() as Array<{ name: string }>).map(
        (col) => col.name,
      ),
    );
    if (!snapCols.has("collab_generation")) {
      conn.exec("ALTER TABLE node_yjs_snapshots ADD COLUMN collab_generation INTEGER NOT NULL DEFAULT 1");
    }
    if (!snapCols.has("last_update_id")) {
      conn.exec("ALTER TABLE node_yjs_snapshots ADD COLUMN last_update_id INTEGER NOT NULL DEFAULT 0");
    }

    const updCols = new Set(
      (conn.prepare("PRAGMA table_info(node_yjs_updates)").all() as Array<{ name: string }>).map(
        (col) => col.name,
      ),
    );
    if (!updCols.has("collab_generation")) {
      conn.exec("ALTER TABLE node_yjs_updates ADD COLUMN collab_generation INTEGER NOT NULL DEFAULT 1");
    }
    conn.exec(`
      CREATE INDEX IF NOT EXISTS node_yjs_updates_node_gen_idx
        ON node_yjs_updates(node_id, collab_generation, id);
    `);
  }

  const revColumns = new Set(
    (conn.prepare("PRAGMA table_info(node_revisions)").all() as Array<{ name: string }>).map(
      (col) => col.name,
    ),
  );
  if (revColumns.has("content") && !revColumns.has("content_sha256")) {
    const migrateCas = conn.transaction(() => {
      const legacyRows = conn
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

      conn.exec(`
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

      const insertBlob = conn.prepare(
        `INSERT OR IGNORE INTO revision_blobs (
          sha256, encoding, raw_bytes, stored_bytes, delta_base_sha256, delta_depth, chain_stored_bytes, data, created_at, last_touched_at
        ) VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?, ?)`,
      );
      const insertRev = conn.prepare(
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
          blob.storedBytes,
          blob.data,
          row.created_at,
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

      conn.exec(`
        DROP TABLE node_revisions;
        ALTER TABLE node_revisions_cas RENAME TO node_revisions;
        CREATE UNIQUE INDEX IF NOT EXISTS node_revisions_node_ver_idx
          ON node_revisions(node_id, version);
        CREATE INDEX IF NOT EXISTS node_revisions_sha_idx
          ON node_revisions(content_sha256);
      `);
    });
    migrateCas();
  }

  // Upgrade existing revision_blobs table to support Zstd delta storage & touch tracking.
  // SQLite does not allow altering CHECK constraints in place, so perform a safe 12-step rebuild.
  const revBlobTableDef = conn
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'revision_blobs'")
    .get() as { sql?: string } | undefined;
  if (
    revBlobTableDef?.sql &&
    (!revBlobTableDef.sql.includes("zstd_delta") || !revBlobTableDef.sql.includes("delta_base_sha256"))
  ) {
    // PRAGMA foreign_keys must be toggled OUTSIDE a transaction in SQLite.
    conn.pragma("foreign_keys = OFF");
    try {
      const rebuildBlobs = conn.transaction(() => {
        conn.exec(`
          DROP TABLE IF EXISTS revision_blobs_v2;
          CREATE TABLE revision_blobs_v2 (
            sha256 TEXT PRIMARY KEY,
            encoding TEXT NOT NULL DEFAULT 'utf8' CHECK (encoding IN ('utf8', 'gzip', 'zstd', 'zstd_delta')),
            raw_bytes INTEGER NOT NULL,
            stored_bytes INTEGER NOT NULL,
            delta_base_sha256 TEXT REFERENCES revision_blobs_v2(sha256),
            delta_depth INTEGER NOT NULL DEFAULT 0,
            chain_stored_bytes INTEGER NOT NULL DEFAULT 0,
            data BLOB NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            last_touched_at TEXT NOT NULL DEFAULT (datetime('now')),
            CHECK (
              (encoding = 'zstd_delta' AND delta_base_sha256 IS NOT NULL AND delta_base_sha256 <> sha256 AND delta_depth > 0)
              OR
              (encoding <> 'zstd_delta' AND delta_base_sha256 IS NULL AND delta_depth = 0)
            )
          );
          INSERT INTO revision_blobs_v2 (
            sha256, encoding, raw_bytes, stored_bytes,
            delta_base_sha256, delta_depth, chain_stored_bytes,
            data, created_at, last_touched_at
          )
          SELECT
            sha256, encoding, raw_bytes, stored_bytes,
            NULL, 0, stored_bytes,
            data, created_at, created_at
          FROM revision_blobs;
          DROP TABLE revision_blobs;
          ALTER TABLE revision_blobs_v2 RENAME TO revision_blobs;
          CREATE INDEX IF NOT EXISTS revision_blobs_base_idx
            ON revision_blobs(delta_base_sha256)
            WHERE delta_base_sha256 IS NOT NULL;
        `);
      });
      rebuildBlobs();
      const fkViolations = conn.pragma("foreign_key_check") as unknown[];
      if (fkViolations.length > 0) {
        throw new Error(
          `Foreign key check failed after revision_blobs rebuild (${fkViolations.length} violations)`,
        );
      }
    } finally {
      conn.pragma("foreign_keys = ON");
    }
  } else {
    conn.exec(`
      CREATE INDEX IF NOT EXISTS revision_blobs_base_idx
        ON revision_blobs(delta_base_sha256)
        WHERE delta_base_sha256 IS NOT NULL;
    `);
  }

  const latestRevCols = new Set(
    (conn.prepare("PRAGMA table_info(node_revisions)").all() as Array<{ name: string }>).map(
      (col) => col.name,
    ),
  );
  if (!latestRevCols.has("is_pinned")) {
    conn.exec("ALTER TABLE node_revisions ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0");
  }
  if (!latestRevCols.has("pin_label")) {
    conn.exec("ALTER TABLE node_revisions ADD COLUMN pin_label TEXT");
  }
}

async function ensurePostgresDatabaseReady(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SELECT 1");

    if (env.DATABASE_AUTO_MIGRATE) {
      await client.query(`
        CREATE TABLE IF NOT EXISTS "user" (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          email_verified BOOLEAN NOT NULL DEFAULT FALSE,
          image TEXT,
          is_admin BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL
        );

        CREATE TABLE IF NOT EXISTS "session" (
          id TEXT PRIMARY KEY,
          expires_at TIMESTAMPTZ NOT NULL,
          token TEXT NOT NULL UNIQUE,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          ip_address TEXT,
          user_agent TEXT,
          user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS "account" (
          id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          access_token TEXT,
          refresh_token TEXT,
          id_token TEXT,
          access_token_expires_at TIMESTAMPTZ,
          refresh_token_expires_at TIMESTAMPTZ,
          scope TEXT,
          password TEXT,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL
        );

        CREATE TABLE IF NOT EXISTS "verification" (
          id TEXT PRIMARY KEY,
          identifier TEXT NOT NULL,
          value TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        CREATE TABLE IF NOT EXISTS spaces (
          id TEXT PRIMARY KEY,
          visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('shared', 'private')),
          owner_user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          slug TEXT NOT NULL,
          name TEXT NOT NULL,
          icon TEXT,
          description TEXT,
          sort_order TEXT NOT NULL DEFAULT 'i',
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        CREATE UNIQUE INDEX IF NOT EXISTS spaces_owner_slug_idx
          ON spaces(owner_user_id, slug);
        CREATE INDEX IF NOT EXISTS spaces_visibility_sort_idx
          ON spaces(visibility, sort_order);

        CREATE TABLE IF NOT EXISTS space_members (
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('owner', 'editor', 'viewer')),
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          PRIMARY KEY (space_id, user_id)
        );

        CREATE INDEX IF NOT EXISTS space_members_user_idx
          ON space_members(user_id);

        CREATE TABLE IF NOT EXISTS invite_codes (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          note TEXT,
          grant_space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
          grant_role TEXT NOT NULL DEFAULT 'editor' CHECK (grant_role IN ('editor', 'viewer')),
          max_uses INTEGER NOT NULL DEFAULT 1,
          used_count INTEGER NOT NULL DEFAULT 0,
          expires_at TEXT,
          created_by TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        CREATE INDEX IF NOT EXISTS invite_codes_created_idx
          ON invite_codes(created_at);
        CREATE INDEX IF NOT EXISTS invite_codes_space_idx
          ON invite_codes(grant_space_id);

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
          collab_generation INTEGER NOT NULL DEFAULT 1,
          collab_projected_seq INTEGER NOT NULL DEFAULT 0,
          is_locked BOOLEAN NOT NULL DEFAULT FALSE,
          appearance_json TEXT NOT NULL DEFAULT '{}',
          properties_json TEXT NOT NULL DEFAULT '{}',
          updated_actor_type TEXT NOT NULL DEFAULT 'human' CHECK (updated_actor_type IN ('human', 'agent')),
          updated_token_name TEXT,
          created_by TEXT NOT NULL,
          updated_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          deleted_at TEXT
        );

        CREATE INDEX IF NOT EXISTS nodes_tree_idx
          ON nodes(space_id, parent_id, sort_order);
        CREATE INDEX IF NOT EXISTS nodes_deleted_idx
          ON nodes(space_id, deleted_at);
        CREATE INDEX IF NOT EXISTS nodes_parent_active_idx
          ON nodes(parent_id) WHERE deleted_at IS NULL;

        CREATE TABLE IF NOT EXISTS revision_blobs (
          sha256 TEXT PRIMARY KEY,
          encoding TEXT NOT NULL DEFAULT 'utf8' CONSTRAINT revision_blobs_encoding_check CHECK (encoding IN ('utf8', 'gzip', 'zstd', 'zstd_delta')),
          raw_bytes INTEGER NOT NULL,
          stored_bytes INTEGER NOT NULL,
          delta_base_sha256 TEXT REFERENCES revision_blobs(sha256),
          delta_depth INTEGER NOT NULL DEFAULT 0,
          chain_stored_bytes INTEGER NOT NULL DEFAULT 0,
          data BYTEA NOT NULL,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          last_touched_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          CONSTRAINT revision_blobs_delta_invariant_check CHECK (
            (encoding = 'zstd_delta' AND delta_base_sha256 IS NOT NULL AND delta_base_sha256 <> sha256 AND delta_depth > 0)
            OR
            (encoding <> 'zstd_delta' AND delta_base_sha256 IS NULL AND delta_depth = 0)
          )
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
          is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
          pin_label TEXT,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        ALTER TABLE revision_blobs
          ADD COLUMN IF NOT EXISTS delta_base_sha256 TEXT REFERENCES revision_blobs(sha256),
          ADD COLUMN IF NOT EXISTS delta_depth INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS chain_stored_bytes INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS last_touched_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

        UPDATE revision_blobs
          SET chain_stored_bytes = stored_bytes
          WHERE chain_stored_bytes = 0 AND stored_bytes > 0;

        UPDATE revision_blobs
          SET last_touched_at = created_at
          WHERE last_touched_at IS NULL OR last_touched_at = '';

        DO $$
        DECLARE
          constraint_rec RECORD;
        BEGIN
          FOR constraint_rec IN
            SELECT c.conname
            FROM pg_constraint c
            JOIN pg_class t ON t.oid = c.conrelid
            WHERE t.relname = 'revision_blobs'
              AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) ILIKE '%encoding%'
              AND c.conname NOT IN ('revision_blobs_encoding_check', 'revision_blobs_delta_invariant_check')
          LOOP
            EXECUTE format('ALTER TABLE revision_blobs DROP CONSTRAINT IF EXISTS %I', constraint_rec.conname);
          END LOOP;

          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'revision_blobs_encoding_check'
          ) THEN
            ALTER TABLE revision_blobs
              ADD CONSTRAINT revision_blobs_encoding_check
              CHECK (encoding IN ('utf8', 'gzip', 'zstd', 'zstd_delta'));
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'revision_blobs_delta_invariant_check'
          ) THEN
            ALTER TABLE revision_blobs
              ADD CONSTRAINT revision_blobs_delta_invariant_check
              CHECK (
                (encoding = 'zstd_delta' AND delta_base_sha256 IS NOT NULL AND delta_base_sha256 <> sha256 AND delta_depth > 0)
                OR
                (encoding <> 'zstd_delta' AND delta_base_sha256 IS NULL AND delta_depth = 0)
              );
          END IF;
        END $$;

        ALTER TABLE revision_blobs ALTER COLUMN data SET STORAGE EXTERNAL;

        CREATE INDEX IF NOT EXISTS revision_blobs_base_idx
          ON revision_blobs(delta_base_sha256)
          WHERE delta_base_sha256 IS NOT NULL;

        ALTER TABLE node_revisions
          ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS pin_label TEXT;

        CREATE UNIQUE INDEX IF NOT EXISTS node_revisions_node_ver_idx
          ON node_revisions(node_id, version);
        CREATE INDEX IF NOT EXISTS node_revisions_sha_idx
          ON node_revisions(content_sha256);

        CREATE TABLE IF NOT EXISTS media (
          id TEXT PRIMARY KEY,
          space_id TEXT REFERENCES spaces(id) ON DELETE SET NULL,
          sha256 TEXT NOT NULL,
          filename TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          width INTEGER,
          height INTEGER,
          storage_key TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        CREATE INDEX IF NOT EXISTS media_space_sha_idx
          ON media(space_id, sha256);
        CREATE INDEX IF NOT EXISTS media_creator_sha_idx
          ON media(created_by, sha256);

        CREATE TABLE IF NOT EXISTS media_refs (
          media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          PRIMARY KEY (media_id, node_id)
        );

        CREATE INDEX IF NOT EXISTS media_refs_node_idx
          ON media_refs(node_id);

        CREATE TABLE IF NOT EXISTS mcp_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          prefix TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          scopes_json TEXT NOT NULL,
          last_used_at TEXT,
          expires_at TEXT,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        CREATE INDEX IF NOT EXISTS mcp_tokens_user_idx
          ON mcp_tokens(user_id);

        CREATE TABLE IF NOT EXISTS comment_threads (
          id TEXT PRIMARY KEY,
          node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          block_index INTEGER NOT NULL,
          block_type TEXT NOT NULL,
          quote TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
          resolved_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
          resolved_at TEXT,
          created_by TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        CREATE INDEX IF NOT EXISTS comment_threads_node_idx
          ON comment_threads(node_id, status, block_index);

        CREATE TABLE IF NOT EXISTS comment_messages (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
          body TEXT NOT NULL,
          author_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        CREATE INDEX IF NOT EXISTS comment_messages_thread_idx
          ON comment_messages(thread_id, created_at);

        CREATE TABLE IF NOT EXISTS node_yjs_snapshots (
          node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
          collab_generation INTEGER NOT NULL DEFAULT 1,
          last_update_id INTEGER NOT NULL DEFAULT 0,
          state BYTEA NOT NULL,
          state_vector BYTEA NOT NULL,
          base_version INTEGER NOT NULL DEFAULT 1,
          updated_by TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        CREATE TABLE IF NOT EXISTS node_yjs_updates (
          id SERIAL PRIMARY KEY,
          node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          collab_generation INTEGER NOT NULL DEFAULT 1,
          update_data BYTEA NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        );

        ALTER TABLE nodes ADD COLUMN IF NOT EXISTS collab_generation INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE nodes ADD COLUMN IF NOT EXISTS collab_projected_seq INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE node_yjs_snapshots ADD COLUMN IF NOT EXISTS collab_generation INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE node_yjs_snapshots ADD COLUMN IF NOT EXISTS last_update_id INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE node_yjs_updates ADD COLUMN IF NOT EXISTS collab_generation INTEGER NOT NULL DEFAULT 1;

        CREATE INDEX IF NOT EXISTS node_yjs_updates_node_gen_idx
          ON node_yjs_updates(node_id, collab_generation, id);

        ALTER TABLE node_yjs_snapshots ENABLE ROW LEVEL SECURITY;
        ALTER TABLE node_yjs_updates ENABLE ROW LEVEL SECURITY;

        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            REVOKE ALL ON TABLE node_yjs_snapshots, node_yjs_updates FROM anon, authenticated;
          END IF;
        EXCEPTION WHEN insufficient_privilege THEN
          NULL;
        END $$;

        CREATE TABLE IF NOT EXISTS nodes_search (
          node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
          space_id TEXT NOT NULL,
          type TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS nodes_search_space_idx
          ON nodes_search(space_id);
      `);

      await client.query(`
        DO $$
        BEGIN
          CREATE EXTENSION IF NOT EXISTS pg_trgm;
        EXCEPTION WHEN insufficient_privilege THEN
          NULL;
        END $$;
      `);

      await client.query(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
            EXECUTE 'CREATE INDEX IF NOT EXISTS nodes_search_title_trgm_idx ON nodes_search USING GIN (title gin_trgm_ops)';
            EXECUTE 'CREATE INDEX IF NOT EXISTS nodes_search_body_trgm_idx ON nodes_search USING GIN (body gin_trgm_ops)';
          END IF;
        EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
          NULL;
        END $$;
      `);
    }

    await client.query(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('registration_mode', $1, $2)
       ON CONFLICT (key) DO NOTHING`,
      [env.DEFAULT_REGISTRATION_MODE, new Date().toISOString()],
    );

    if (env.ADMIN_EMAILS.length > 0) {
      await client.query(
        `UPDATE "user" SET is_admin = TRUE WHERE LOWER(email) = ANY($1::text[])`,
        [env.ADMIN_EMAILS],
      );
    }

    const adminRes = await client.query<{ found: number }>(
      `SELECT 1 AS found FROM "user" WHERE is_admin = TRUE LIMIT 1`,
    );
    if (adminRes.rowCount === 0) {
      const firstRes = await client.query<{ id: string }>(
        `SELECT id FROM "user" ORDER BY created_at ASC LIMIT 1`,
      );
      const firstId = firstRes.rows[0]?.id;
      if (firstId) {
        await client.query(`UPDATE "user" SET is_admin = TRUE WHERE id = $1`, [firstId]);
      }
    }
  } finally {
    client.release();
  }
}

export async function ensureDatabaseReady(): Promise<void> {
  if (dbDialect === "sqlite") {
    if (!sqliteInstance) {
      throw new Error("SQLite database instance was not initialized");
    }
    ensureSqliteDatabaseReady(sqliteInstance);
    return;
  }

  if (!pgPoolInstance) {
    throw new Error("PostgreSQL connection pool was not initialized");
  }
  await ensurePostgresDatabaseReady(pgPoolInstance);
}

export async function checkDatabaseHealth(opts?: {
  sqlite?: InstanceType<typeof Database> | null;
  pgPool?: pg.Pool | null;
}): Promise<{ ok: boolean; db: DbProvider }> {
  const targetSqlite = opts?.sqlite !== undefined ? opts.sqlite : sqliteInstance;
  const targetPgPool = opts?.pgPool !== undefined ? opts.pgPool : pgPoolInstance;

  if (targetSqlite && (opts?.sqlite !== undefined || dbDialect === "sqlite")) {
    const row = targetSqlite.prepare("SELECT 1 AS ok").get() as { ok: number } | undefined;
    return { ok: row?.ok === 1, db: "sqlite" };
  }

  if (targetPgPool) {
    const res = await targetPgPool.query<{ ok: number }>("SELECT 1 AS ok");
    return { ok: res.rows[0]?.ok === 1, db: "postgres" };
  }

  return { ok: false, db: dbDialect };
}

export async function closeDatabase(): Promise<void> {
  if (sqliteInstance) {
    sqliteInstance.pragma("wal_checkpoint(TRUNCATE)");
    sqliteInstance.close();
  }
  if (pgPoolInstance) {
    await pgPoolInstance.end();
  }
}
