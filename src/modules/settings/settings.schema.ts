import { z } from 'zod';
import { RESETTABLE_PATHS, setSchema } from './settings.registry.js';

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;

export const updateSettingsBodySchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(1000).nullable(),
    set: setSchema,
    reset: z.array(z.enum(RESETTABLE_PATHS)).max(50),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field');

export const orgSettingsViewSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  logoUrl: z.string().nullable(),
  settings: z.record(z.string(), z.record(z.string(), z.unknown())),
});
