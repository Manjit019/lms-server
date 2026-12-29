import { z } from 'zod';
import { localeSchema, timezoneSchema } from '../../shared/validation.js';

const httpsUrl = z
  .string()
  .url()
  .max(300)
  .refine((url) => url.startsWith('https://'), 'Use an https:// URL');

/**
 * Every organization setting is defined here, grouped into sections.
 *
 * To add a setting: add its field to a section below, give it a default in DEFAULTS,
 * and read it in code with getOrgSettings(). No database migration is needed.
 * Values are stored only when an organization overrides the default.
 */

export const SECTIONS = {
  branding: z
    .object({
      primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex color like #4f46e5'),
    })
    .partial()
    .strict(),
  locale: z.object({ timezone: timezoneSchema, language: localeSchema }).partial().strict(),
  contact: z
    .object({ supportEmail: z.string().email().max(254).nullable(), website: httpsUrl.nullable() })
    .partial()
    .strict(),

  enrollment: z
    .object({
      // When off, only staff can enroll members
      selfEnrollment: z.boolean(),
      // When on, members must verify their email address before enrolling themselves
      requireVerifiedEmail: z.boolean(),
    })
    .partial()
    .strict(),

  gamification: z.object({
    enabled: z.boolean().default(true),
    leaderboards: z.boolean().default(true),
  }),

  catalog: z
    .object({
      publicCatalog: z.boolean(),
      reviewsEnabled: z.boolean(),
    })
    .partial()
    .strict(),

  messaging: z
    .object({
      enabled: z.boolean(),
      // Lets learners start conversations with each other
      learnerToLearner: z.boolean(),
    })
    .partial()
    .strict(),

  live: z.object({
    recordingEnabled: z.boolean().default(false),
    streamingEnabled: z.boolean().default(false),
  }),
};

type Sections = typeof SECTIONS;

export type SettingsOverrides = { [S in keyof Sections]?: z.infer<Sections[S]> };
export type OrgSettings = { [S in keyof Sections]?: z.infer<Sections[S]> };

export const DEFAULTS: OrgSettings = {
  branding: { primaryColor: '#4f46e5' },
  locale: { timezone: 'UTC', language: 'en' },
  contact: { supportEmail: null, website: null },
  enrollment: { selfEnrollment: true, requireVerifiedEmail: false },
  gamification: { enabled: true, leaderboards: true },
  catalog: { publicCatalog: false, reviewsEnabled: true },
  messaging: { enabled: true, learnerToLearner: false },
  live: { recordingEnabled: false, streamingEnabled: false },
};

export const setSchema = z.object(SECTIONS).partial().strict();

export const RESETTABLE_PATHS = Object.entries(DEFAULTS).flatMap(([section, values]) =>
  Object.keys(values).map((key) => `${section}.${key}`),
) as [string, ...string[]];

type Loose = Record<string, Record<string, unknown> | undefined>;

export function resolveSettings(overrides: SettingsOverrides): OrgSettings {
  const stored = overrides as Loose;
  const result: Record<string, Record<string, unknown>> = {};
  for (const [section, defaults] of Object.entries(DEFAULTS)) {
    const values: Record<string, unknown> = {};
    for (const [key, fallback] of Object.entries(defaults)) {
      values[key] = stored[section]?.[key] ?? fallback;
    }
    result[section] = values;
  }
  return result as OrgSettings;
}

export function applyChanges(
  stored: SettingsOverrides,
  set: SettingsOverrides,
  reset: string[],
): SettingsOverrides {
  const current = stored as Loose;
  const incoming = set as Loose;
  const next: Record<string, Record<string, unknown>> = {};

  for (const [section, defaults] of Object.entries(DEFAULTS)) {
    const known = Object.keys(defaults);
    const merged: Record<string, unknown> = { ...current[section], ...incoming[section] };

    for (const path of reset) {
      const [resetSection, key] = path.split('.');
      if (resetSection === section && key) delete merged[key];
    }

    const kept = Object.fromEntries(Object.entries(merged).filter(([key]) => known.includes(key)));
    if (Object.keys(kept).length > 0) next[section] = kept;
  }
  return next as SettingsOverrides;
}
