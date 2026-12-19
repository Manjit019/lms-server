import { z } from "zod";

const RESERVED_SLUGS = ["www", "api", "app", "admin", "auth", "docs", "static"];

export const roleSchema = z.enum(["OWNER", "ADMIN", "INSTRUCTOR", "LEARNER"]);
export const orgIdParamsSchema = z.object({ orgId: z.string().uuid() });
export const memberParamsSchema = orgIdParamsSchema.extend({
  userId: z.string().uuid(),
});

export const createOrgBodySchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(50)
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Use lowercase letters, numbers and hyphens",
    )
    .refine((s) => !RESERVED_SLUGS.includes(s), "This slug is reserved"),
});

export const orgSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  createdAt: z.string(),
});

export const myOrgSchema = orgSchema.extend({ role: roleSchema });

export const memberSchema = z.object({
  userId: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  role: roleSchema,
  joinedAt: z.string(),
});

export const addMemberBodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: roleSchema.default("LEARNER"),
});

export const updateMemberBodySchema = z.object({ role: roleSchema });