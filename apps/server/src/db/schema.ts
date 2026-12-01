import { env } from "../env.js";
import * as pgSchema from "./schema.pg.js";
import * as sqliteSchema from "./schema.sqlite.js";

export { pgSchema, sqliteSchema };

const activeSchema =
  env.DB_PROVIDER === "postgres"
    ? (pgSchema as unknown as typeof sqliteSchema)
    : sqliteSchema;

export const user = activeSchema.user;
export const session = activeSchema.session;
export const account = activeSchema.account;
export const verification = activeSchema.verification;
export const organization = activeSchema.organization;
export const member = activeSchema.member;
export const invitation = activeSchema.invitation;
export const appSettings = activeSchema.appSettings;
export const inviteCodes = activeSchema.inviteCodes;
export const spaces = activeSchema.spaces;
export const nodes = activeSchema.nodes;
export const revisionBlobs = activeSchema.revisionBlobs;
export const nodeRevisions = activeSchema.nodeRevisions;
export const media = activeSchema.media;
export const mediaRefs = activeSchema.mediaRefs;
export const mcpTokens = activeSchema.mcpTokens;
export const commentThreads = activeSchema.commentThreads;
export const commentMessages = activeSchema.commentMessages;
