import { z } from 'zod';
import { publicUserSchema } from '../users/users.schema.js';

const email = z.string().trim().toLowerCase().email().max(254);

export const registerBodySchema = z.object({
  email,
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
});

export const loginBodySchema = z.object({
  email,
  password: z.string().min(1).max(128),
});

export const refreshBodySchema = z.object({
  refreshToken: z.string().min(20).max(200),
});

export const tokensResponseSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number(),
});

export const authResponseSchema = tokensResponseSchema.extend({
  user: publicUserSchema,
});

export const verifyEmailBodySchema = z.object({
  token: z.string().min(20).max(200),
});

export const forgotPasswordBodySchema = z.object({ email });

export const resetPasswordBodySchema = z.object({
  token: z.string().min(20).max(200),
  password: z.string().min(8).max(128),
});
