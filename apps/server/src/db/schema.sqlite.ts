import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// --- Better Auth Core Tables ---

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
  refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// --- Instance Settings ---

export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

// --- Merak Domain Tables (Project-Level Collaboration) ---

export const spaces = sqliteTable(
  "spaces",
  {
    id: text("id").primaryKey(),
    visibility: text("visibility", { enum: ["shared", "private"] })
      .notNull()
      .default("private"),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    icon: text("icon"),
    description: text("description"),
    sortOrder: text("sort_order").notNull().default("i"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    uniqueIndex("spaces_owner_slug_idx").on(table.ownerUserId, table.slug),
    index("spaces_visibility_sort_idx").on(table.visibility, table.sortOrder),
  ],
);

export const spaceMembers = sqliteTable(
  "space_members",
  {
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["owner", "editor", "viewer"] })
      .notNull()
      .default("editor"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    primaryKey({ columns: [table.spaceId, table.userId] }),
    index("space_members_user_idx").on(table.userId),
  ],
);

export const inviteCodes = sqliteTable(
  "invite_codes",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull().unique(),
    note: text("note"),
    grantSpaceId: text("grant_space_id").references(() => spaces.id, {
      onDelete: "cascade",
    }),
    grantRole: text("grant_role", { enum: ["editor", "viewer"] })
      .notNull()
      .default("editor"),
    maxUses: integer("max_uses").notNull().default(1),
    usedCount: integer("used_count").notNull().default(0),
    expiresAt: text("expires_at"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("invite_codes_created_idx").on(table.createdAt),
    index("invite_codes_space_idx").on(table.grantSpaceId),
  ],
);

export const nodes = sqliteTable(
  "nodes",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    parentId: text("parent_id").references((): AnySQLiteColumn => nodes.id, {
      onDelete: "cascade",
    }),
    type: text("type", { enum: ["doc", "excalidraw", "html", "canvas", "folder"] }).notNull(),
    title: text("title").notNull(),
    icon: text("icon"),
    sortOrder: text("sort_order").notNull().default("i"),
    content: text("content").notNull().default(""),
    version: integer("version").notNull().default(1),
    collabGeneration: integer("collab_generation").notNull().default(1),
    collabProjectedSeq: integer("collab_projected_seq").notNull().default(0),
    isLocked: integer("is_locked", { mode: "boolean" }).notNull().default(false),
    appearanceJson: text("appearance_json").notNull().default("{}"),
    propertiesJson: text("properties_json").notNull().default("{}"),
    updatedActorType: text("updated_actor_type", { enum: ["human", "agent"] })
      .notNull()
      .default("human"),
    updatedTokenName: text("updated_token_name"),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    index("nodes_tree_idx").on(table.spaceId, table.parentId, table.sortOrder),
    index("nodes_deleted_idx").on(table.spaceId, table.deletedAt),
    index("nodes_parent_active_idx").on(table.parentId, table.deletedAt),
  ],
);

export const revisionBlobs = sqliteTable(
  "revision_blobs",
  {
    sha256: text("sha256").primaryKey(),
    encoding: text("encoding", { enum: ["utf8", "gzip", "zstd", "zstd_delta"] })
      .notNull()
      .default("utf8"),
    rawBytes: integer("raw_bytes").notNull(),
    storedBytes: integer("stored_bytes").notNull(),
    deltaBaseSha256: text("delta_base_sha256").references(
      (): AnySQLiteColumn => revisionBlobs.sha256,
    ),
    deltaDepth: integer("delta_depth").notNull().default(0),
    chainStoredBytes: integer("chain_stored_bytes").notNull().default(0),
    data: blob("data", { mode: "buffer" }).notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    lastTouchedAt: text("last_touched_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [index("revision_blobs_base_idx").on(table.deltaBaseSha256)],
);

export const nodeRevisions = sqliteTable(
  "node_revisions",
  {
    id: text("id").primaryKey(),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    contentSha256: text("content_sha256")
      .notNull()
      .references(() => revisionBlobs.sha256),
    contentBytes: integer("content_bytes").notNull().default(0),
    actorType: text("actor_type", { enum: ["human", "agent"] })
      .notNull()
      .default("human"),
    actorId: text("actor_id").notNull(),
    tokenId: text("token_id"),
    tokenName: text("token_name"),
    summary: text("summary"),
    editCount: integer("edit_count").notNull().default(1),
    isPinned: integer("is_pinned", { mode: "boolean" }).notNull().default(false),
    pinLabel: text("pin_label"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    uniqueIndex("node_revisions_node_ver_idx").on(table.nodeId, table.version),
    index("node_revisions_sha_idx").on(table.contentSha256),
  ],
);

export const media = sqliteTable(
  "media",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").references(() => spaces.id, { onDelete: "set null" }),
    sha256: text("sha256").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    storageKey: text("storage_key").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("media_space_sha_idx").on(table.spaceId, table.sha256),
    index("media_creator_sha_idx").on(table.createdBy, table.sha256),
  ],
);

export const mediaRefs = sqliteTable(
  "media_refs",
  {
    mediaId: text("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.mediaId, table.nodeId] }),
    index("media_refs_node_idx").on(table.nodeId),
  ],
);

export const mcpTokens = sqliteTable(
  "mcp_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    scopesJson: text("scopes_json").notNull(),
    lastUsedAt: text("last_used_at"),
    expiresAt: text("expires_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [index("mcp_tokens_user_idx").on(table.userId)],
);

export const commentThreads = sqliteTable(
  "comment_threads",
  {
    id: text("id").primaryKey(),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    blockIndex: integer("block_index").notNull(),
    blockType: text("block_type").notNull(),
    quote: text("quote").notNull().default(""),
    status: text("status", { enum: ["open", "resolved"] })
      .notNull()
      .default("open"),
    resolvedBy: text("resolved_by").references(() => user.id, { onDelete: "set null" }),
    resolvedAt: text("resolved_at"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("comment_threads_node_idx").on(table.nodeId, table.status, table.blockIndex),
  ],
);

export const commentMessages = sqliteTable(
  "comment_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => commentThreads.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("comment_messages_thread_idx").on(table.threadId, table.createdAt),
  ],
);

// --- CRDT (Yjs) Realtime Collaboration Persistence ---

export const nodeYjsSnapshots = sqliteTable("node_yjs_snapshots", {
  nodeId: text("node_id")
    .primaryKey()
    .references(() => nodes.id, { onDelete: "cascade" }),
  collabGeneration: integer("collab_generation").notNull().default(1),
  lastUpdateId: integer("last_update_id").notNull().default(0),
  state: blob("state", { mode: "buffer" }).notNull(),
  stateVector: blob("state_vector", { mode: "buffer" }).notNull(),
  baseVersion: integer("base_version").notNull().default(1),
  updatedBy: text("updated_by").notNull(),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const nodeYjsUpdates = sqliteTable(
  "node_yjs_updates",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    collabGeneration: integer("collab_generation").notNull().default(1),
    updateData: blob("update_data", { mode: "buffer" }).notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("node_yjs_updates_node_gen_idx").on(table.nodeId, table.collabGeneration, table.id),
  ],
);
