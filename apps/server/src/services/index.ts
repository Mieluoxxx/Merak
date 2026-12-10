import type Database from "better-sqlite3";
import type pg from "pg";
import type { MerakDb } from "../auth/index.js";
import {
  db as defaultDb,
  dbDialect,
  pgPool as defaultPgPool,
  sqlite as defaultSqlite,
} from "../db/client.js";
import { createCollabService } from "../collab/index.js";
import { env, type DbProvider } from "../env.js";
import { createConfiguredMediaStorage, type MediaStorage } from "../media/storage.js";
import { WsBroadcaster } from "../ws/broadcaster.js";
import { createAdminService } from "./admin.service.js";
import { createBackupService } from "./backup.service.js";
import { createCommentService } from "./comment.service.js";
import { createMcpTokenService } from "./mcp-token.service.js";
import { createMediaService } from "./media.service.js";
import { createNodeService } from "./node.service.js";
import { createRevisionBlobRepository } from "./revision-blob.repository.js";
import { createRevisionGcService } from "./revision-gc.service.js";
import { createSearchService } from "./search.service.js";
import { createSpaceService } from "./space.service.js";
import type { AppServices, RealtimeBroadcaster } from "./types.js";

export interface CreateServicesDeps {
  db?: MerakDb;
  sqlite?: InstanceType<typeof Database> | null;
  pgPool?: pg.Pool | null;
  dialect?: DbProvider;
  mediaDir?: string;
  storage?: MediaStorage;
  backupDir?: string;
  backupEnabled?: boolean;
  realtime?: RealtimeBroadcaster;
}

export interface CreatedAppServices extends AppServices {
  broadcaster?: WsBroadcaster;
}

export function createServices(deps?: CreateServicesDeps): CreatedAppServices {
  const dbInstance = deps?.db ?? defaultDb;
  const sqliteInstance = deps?.sqlite !== undefined ? deps.sqlite : defaultSqlite;
  const pgPoolInstance = deps?.pgPool !== undefined ? deps.pgPool : defaultPgPool;
  const dialect =
    deps?.dialect ??
    (deps?.pgPool ? "postgres" : deps?.sqlite ? "sqlite" : dbDialect);

  const storage = deps?.storage ?? createConfiguredMediaStorage(deps?.mediaDir);
  const mediaDir = deps?.mediaDir ?? env.MEDIA_DIR;

  const collab = createCollabService(dbInstance, { dialect });

  const broadcaster = deps?.realtime
    ? deps.realtime instanceof WsBroadcaster
      ? deps.realtime
      : undefined
    : new WsBroadcaster(dbInstance, collab);

  const realtime: RealtimeBroadcaster = deps?.realtime ?? broadcaster!;

  const admin = createAdminService({
    db: dbInstance,
    sqlite: sqliteInstance,
    pgPool: pgPoolInstance,
    realtime,
  });
  const backups = createBackupService({
    sqlite: sqliteInstance,
    mediaDir,
    backupDir: deps?.backupDir,
    enabled: deps?.backupEnabled,
  });
  const search = createSearchService({
    sqlite: sqliteInstance,
    pgPool: pgPoolInstance,
  });
  const media = createMediaService({
    db: dbInstance,
    mediaDir: deps?.mediaDir,
    storage,
    realtime,
  });
  const spaces = createSpaceService({ db: dbInstance, search, realtime });
  const comments = createCommentService({
    db: dbInstance,
    realtime,
    dialect,
  });
  const revisionBlobs = createRevisionBlobRepository({
    db: dbInstance,
    sqlite: sqliteInstance,
    pgPool: pgPoolInstance,
    dialect,
  });
  const nodes = createNodeService({
    db: dbInstance,
    search,
    media,
    realtime,
    revisionBlobs,
    collab,
    onDocUpdated: (nodeId, content) => comments.reanchorOpenThreads(nodeId, content),
  });
  const revisionGc = createRevisionGcService({
    db: dbInstance,
    sqlite: sqliteInstance,
    pgPool: pgPoolInstance,
    dialect,
    revisionBlobs,
  });
  const mcpTokens = createMcpTokenService(dbInstance, realtime);

  return {
    admin,
    backups,
    collab,
    spaces,
    nodes,
    comments,
    media,
    search,
    mcpTokens,
    realtime,
    revisionGc,
    broadcaster,
  };
}

export * from "./errors.js";
export * from "./types.js";
