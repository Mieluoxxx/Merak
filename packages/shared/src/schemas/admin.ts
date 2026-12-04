import { z } from "zod";
import { assignableSpaceMemberRoleSchema } from "./space.js";

export const registrationModeSchema = z.enum(["open", "invite_only", "closed"]);
export type RegistrationMode = z.infer<typeof registrationModeSchema>;

export const inviteGrantRoleSchema = assignableSpaceMemberRoleSchema;
export type InviteGrantRole = z.infer<typeof inviteGrantRoleSchema>;

export const publicAuthConfigDtoSchema = z.object({
  mode: registrationModeSchema,
  bootstrapRequired: z.boolean(),
});
export type PublicAuthConfigDto = z.infer<typeof publicAuthConfigDtoSchema>;

export const currentActorDtoSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  isAdmin: z.boolean(),
  wsUrl: z.string().nullable().optional(),
});
export type CurrentActorDto = z.infer<typeof currentActorDtoSchema>;

export const userSearchResultDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
});
export type UserSearchResultDto = z.infer<typeof userSearchResultDtoSchema>;

export const wsTicketResponseDtoSchema = z.object({
  ticket: z.string(),
  expiresAt: z.string(),
  wsUrl: z.string().nullable().optional(),
});
export type WsTicketResponseDto = z.infer<typeof wsTicketResponseDtoSchema>;

export const inviteCodeDtoSchema = z.object({
  id: z.string(),
  code: z.string(),
  note: z.string().nullable(),
  grantSpaceId: z.string().nullable(),
  grantSpaceName: z.string().nullable(),
  grantRole: inviteGrantRoleSchema,
  maxUses: z.number().int().positive(),
  usedCount: z.number().int().nonnegative(),
  expiresAt: z.string().nullable(),
  createdBy: z.string(),
  createdByName: z.string().nullable(),
  createdAt: z.string(),
});
export type InviteCodeDto = z.infer<typeof inviteCodeDtoSchema>;

export const createInviteCodeInputSchema = z.object({
  note: z.string().trim().max(120).nullable().optional(),
  maxUses: z.number().int().min(1).max(1000).default(1),
  expiresInHours: z.number().int().min(1).max(24 * 365).nullable().optional(),
  grantSpaceId: z.string().trim().min(1).nullable().optional(),
  grantRole: inviteGrantRoleSchema.default("editor"),
});
export type CreateInviteCodeInput = z.infer<typeof createInviteCodeInputSchema>;

export const createSpaceInviteCodeInputSchema = z.object({
  note: z.string().trim().max(120).nullable().optional(),
  maxUses: z.number().int().min(1).max(1000).default(5),
  expiresInHours: z.number().int().min(1).max(24 * 365).nullable().optional(),
  grantRole: inviteGrantRoleSchema.default("editor"),
});
export type CreateSpaceInviteCodeInput = z.infer<typeof createSpaceInviteCodeInputSchema>;

export const redeemInviteCodeInputSchema = z.object({
  code: z.string().trim().min(1).max(64),
});
export type RedeemInviteCodeInput = z.infer<typeof redeemInviteCodeInputSchema>;

export const redeemInviteCodeResultSchema = z.object({
  spaceId: z.string(),
  spaceName: z.string(),
  role: z.enum(["owner", "editor", "viewer"]),
  alreadyMember: z.boolean(),
});
export type RedeemInviteCodeResult = z.infer<typeof redeemInviteCodeResultSchema>;

export const adminSettingsDtoSchema = z.object({
  registrationMode: registrationModeSchema,
  userCount: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
});
export type AdminSettingsDto = z.infer<typeof adminSettingsDtoSchema>;

export const updateAdminSettingsInputSchema = z.object({
  registrationMode: registrationModeSchema,
});
export type UpdateAdminSettingsInput = z.infer<typeof updateAdminSettingsInputSchema>;

export const backupTriggerSchema = z.enum(["auto", "manual", "cli", "pre-restore"]);
export type BackupTrigger = z.infer<typeof backupTriggerSchema>;

export const backupSnapshotDtoSchema = z.object({
  id: z.string(),
  trigger: backupTriggerSchema,
  createdAt: z.string(),
  dbBytes: z.number().int().nonnegative(),
  dbSha256: z.string(),
  integrityOk: z.boolean(),
  mediaSyncedFiles: z.number().int().nonnegative(),
  mediaTotalFiles: z.number().int().nonnegative(),
  mediaTotalBytes: z.number().int().nonnegative(),
});
export type BackupSnapshotDto = z.infer<typeof backupSnapshotDtoSchema>;

export const backupOverviewDtoSchema = z.object({
  enabled: z.boolean(),
  running: z.boolean(),
  backupDir: z.string(),
  intervalHours: z.number().positive(),
  retentionCount: z.number().int().positive(),
  lastBackupAt: z.string().nullable(),
  lastError: z.string().nullable(),
  mediaArchiveFiles: z.number().int().nonnegative(),
  mediaArchiveBytes: z.number().int().nonnegative(),
  snapshots: z.array(backupSnapshotDtoSchema),
  managedMode: z.boolean().optional(),
  dbProvider: z.enum(["sqlite", "postgres"]).optional(),
  storageProvider: z.enum(["local", "supabase", "gcs"]).optional(),
});
export type BackupOverviewDto = z.infer<typeof backupOverviewDtoSchema>;
