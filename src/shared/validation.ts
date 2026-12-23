import { z } from 'zod';

const TIMEZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

export const timezoneSchema = z.string().refine((tz) => TIMEZONES.has(tz), 'Unknown time zone');

export const localeSchema = z
  .string()
  .regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Use a locale like "en" or "pt-BR"');
