import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  customType,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer | string | Uint8Array }>({
  dataType() {
    return "bytea";
  },
  toDriver(value: Buffer): Buffer {
    return value;
  },
  fromDriver(value: Buffer | string | Uint8Array): Buffer {
    if (Buffer.isBuffer(value)) return value;
    if (typeof value === "string") {
      if (value.startsWith("\\x")) {
        return Buffer.from(value.slice(2), "hex");
      }
      return Buffer.from(value, "utf8");
    }
    return Buffer.from(value);
  },
});

const isoNowDefault = sql`(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;

// --- Better Auth Core + Organization Plugin Tables ---

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  isAdmin: boolean("is_admin").notNull().default(false),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  activeOrganizationId: text("active_organization_id"),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", {
    mode: "date",
    withTimezone: true,
  }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
    mode: "date",
    withTimezone: true,
  }),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull(),
});

export const organization = pgTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull(),
  metadata: text("metadata"),
});

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("member_org_user_idx").on(table.organizationId, table.userId),
  ],
);

export const invitation = pgTable("invitation", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role"),
  status: text("status").notNull().default("pending"),
  expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull(),
  inviterId: text("inviter_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

// --- Instance Settings & Invite-Only Registration ---

export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull().default(isoNowDefault),
});

export const inviteCodes = pgTable(
  "invite_codes",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull().unique(),
    note: text("note"),
    grantOrgId: text("grant_org_id").references(() => organization.id, {
      onDelete: "set null",
    }),
    grantRole: text("grant_role", { enum: ["member", "admin"] })
      .notNull()
      .default("member"),
    maxUses: integer("max_uses").notNull().default(1),
    usedCount: integer("used_count").notNull().default(0),
    expiresAt: text("expires_at"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull().default(isoNowDefault),
  },
  (table) => [index("invite_codes_created_idx").on(table.createdAt)],
);

// --- Merak Domain Tables ---

export const spaces = pgTable(
  "spaces",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    visibility: text("visibility", { enum: ["shared", "private"] })
      .notNull()
      .default("private"),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "cascade",
    }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    icon: text("icon"),
    description: text("description"),
    sortOrder: text("sort_order").notNull().default("i"),
    createdAt: text("created_at").notNull().default(isoNowDefault),
    updatedAt: text("updated_at").notNull().default(isoNowDefault),
  },
  (table) => [
    uniqueIndex("spaces_org_slug_idx").on(table.orgId, table.slug),
    index("spaces_org_visibility_idx").on(table.orgId, table.visibility, table.sortOrder),
  ],
);

export const nodes = pgTable(
  "nodes",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    parentId: text("parent_id").references((): AnyPgColumn => nodes.id, {
      onDelete: "cascade",
    }),
    type: text("type", { enum: ["doc", "excalidraw", "html", "canvas", "folder"] }).notNull(),
    title: text("title").notNull(),
    icon: text("icon"),
    sortOrder: text("sort_order").notNull().default("i"),
    content: text("content").notNull().default(""),
    version: integer("version").notNull().default(1),
    isLocked: boolean("is_locked").notNull().default(false),
    appearanceJson: text("appearance_json").notNull().default("{}"),
    propertiesJson: text("properties_json").notNull().default("{}"),
    updatedActorType: text("updated_actor_type", { enum: ["human", "agent"] })
      .notNull()
      .default("human"),
    updatedTokenName: text("updated_token_name"),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: text("created_at").notNull().default(isoNowDefault),
    updatedAt: text("updated_at").notNull().default(isoNowDefault),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    index("nodes_tree_idx").on(table.spaceId, table.parentId, table.sortOrder),
    index("nodes_deleted_idx").on(table.spaceId, table.deletedAt),
  ],
);

export const revisionBlobs = pgTable("revision_blobs", {
  sha256: text("sha256").primaryKey(),
  encoding: text("encoding", { enum: ["utf8", "gzip"] })
    .notNull()
    .default("utf8"),
  rawBytes: integer("raw_bytes").notNull(),
  storedBytes: integer("stored_bytes").notNull(),
  data: bytea("data").notNull(),
  createdAt: text("created_at").notNull().default(isoNowDefault),
});

export const nodeRevisions = pgTable(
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
    createdAt: text("created_at").notNull().default(isoNowDefault),
    updatedAt: text("updated_at").notNull().default(isoNowDefault),
  },
  (table) => [
    uniqueIndex("node_revisions_node_ver_idx").on(table.nodeId, table.version),
  ],
);

export const media = pgTable(
  "media",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    spaceId: text("space_id").references(() => spaces.id, { onDelete: "set null" }),
    sha256: text("sha256").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    storageKey: text("storage_key").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull().default(isoNowDefault),
  },
  (table) => [index("media_org_sha_idx").on(table.orgId, table.sha256)],
);

export const mediaRefs = pgTable(
  "media_refs",
  {
    mediaId: text("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.mediaId, table.nodeId] })],
);

export const mcpTokens = pgTable("mcp_tokens", {
  id: text("id").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  prefix: text("prefix").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  scopesJson: text("scopes_json").notNull(),
  lastUsedAt: text("last_used_at"),
  expiresAt: text("expires_at"),
  createdAt: text("created_at").notNull().default(isoNowDefault),
});

export const commentThreads = pgTable(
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
    createdAt: text("created_at").notNull().default(isoNowDefault),
    updatedAt: text("updated_at").notNull().default(isoNowDefault),
  },
  (table) => [
    index("comment_threads_node_idx").on(table.nodeId, table.status, table.blockIndex),
  ],
);

export const commentMessages = pgTable(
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
    createdAt: text("created_at").notNull().default(isoNowDefault),
    updatedAt: text("updated_at").notNull().default(isoNowDefault),
  },
  (table) => [
    index("comment_messages_thread_idx").on(table.threadId, table.createdAt),
  ],
);
