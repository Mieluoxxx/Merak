import { z } from "zod";

export const spaceVisibilitySchema = z.enum(["shared", "private"]);
export type SpaceVisibility = z.infer<typeof spaceVisibilitySchema>;

export const spaceMemberRoleSchema = z.enum(["owner", "editor", "viewer"]);
export type SpaceMemberRole = z.infer<typeof spaceMemberRoleSchema>;

export const assignableSpaceMemberRoleSchema = z.enum(["editor", "viewer"]);
export type AssignableSpaceMemberRole = z.infer<typeof assignableSpaceMemberRoleSchema>;

export const spaceDtoSchema = z.object({
  id: z.string(),
  visibility: spaceVisibilitySchema,
  ownerUserId: z.string(),
  slug: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  description: z.string().nullable(),
  sortOrder: z.string(),
  myRole: spaceMemberRoleSchema,
  memberCount: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SpaceDto = z.infer<typeof spaceDtoSchema>;

export const spaceMemberDtoSchema = z.object({
  spaceId: z.string(),
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
  role: spaceMemberRoleSchema,
  createdAt: z.string(),
});
export type SpaceMemberDto = z.infer<typeof spaceMemberDtoSchema>;

export const addSpaceMemberInputSchema = z
  .object({
    email: z.string().trim().email().optional(),
    userId: z.string().trim().min(1).optional(),
    role: assignableSpaceMemberRoleSchema.default("editor"),
  })
  .refine((v) => Boolean(v.email || v.userId), {
    message: "Either email or userId is required",
  });
export type AddSpaceMemberInput = z.infer<typeof addSpaceMemberInputSchema>;

export const updateSpaceMemberInputSchema = z.object({
  role: assignableSpaceMemberRoleSchema,
});
export type UpdateSpaceMemberInput = z.infer<typeof updateSpaceMemberInputSchema>;

export const createSpaceInputSchema = z.object({
  visibility: spaceVisibilitySchema.default("private"),
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase alphanumeric with hyphens")
    .optional(),
  icon: z.string().trim().max(64).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
});
export type CreateSpaceInput = z.infer<typeof createSpaceInputSchema>;

export const updateSpaceInputSchema = z.object({
  visibility: spaceVisibilitySchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  icon: z.string().trim().max(64).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  sortOrder: z.string().min(1).max(128).optional(),
});
export type UpdateSpaceInput = z.infer<typeof updateSpaceInputSchema>;
