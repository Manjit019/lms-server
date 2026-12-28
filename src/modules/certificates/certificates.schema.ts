import { z } from 'zod';
import { paginationQuerySchema } from '../../shared/pagination.js';
import { courseParamsSchema } from '../courses/courses.schema.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

const uuid = z.string().uuid();

export const templateParamsSchema = orgIdParamsSchema.extend({ templateId: uuid });
export const certificateParamsSchema = orgIdParamsSchema.extend({ certificateId: uuid });
export const verificationParamsSchema = z.object({
  verificationId: z.string().trim().min(8).max(32),
});

export const ALLOWED_PLACEHOLDERS = [
  'learnerName',
  'courseTitle',
  'completionDate',
  'organizationName',
] as const;

const body = z
  .string()
  .trim()
  .min(10)
  .max(600)
  .refine(
    (text) =>
      [...text.matchAll(/\{\{(\w+)\}\}/g)].every((m) =>
        (ALLOWED_PLACEHOLDERS as readonly string[]).includes(m[1] ?? ''),
      ),
    `Placeholders must be one of: ${ALLOWED_PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}`,
  );
const heading = z.string().trim().min(3).max(80);
const name = z.string().trim().min(2).max(80);
const person = z.string().trim().min(1).max(80);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex color like #4f46e5');

export const createTemplateBodySchema = z.object({
  name,
  heading: heading.default('Certificate of Completion'),
  body: body.default(
    'has successfully completed the course {{courseTitle}} on {{completionDate}}.',
  ),
  signatoryName: person.optional(),
  signatoryTitle: person.optional(),
  accentColor: color.optional(),
});

export const updateTemplateBodySchema = z
  .object({
    name,
    heading,
    body,
    signatoryName: person.nullable(),
    signatoryTitle: person.nullable(),
    accentColor: color.nullable(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field');

export const configBodySchema = z.object({
  templateId: uuid,
  autoIssue: z.boolean().optional(),
  validForMonths: z.number().int().min(1).max(240).nullable().optional(),
});

export const issueBodySchema = z.object({
  userId: uuid,
  completionDate: z.string().datetime().optional(),
});
export const revokeBodySchema = z.object({ reason: z.string().trim().min(3).max(300) });
export const listQuerySchema = paginationQuerySchema;

export const templateSchema = z.object({
  id: uuid,
  name: z.string(),
  heading: z.string(),
  body: z.string(),
  signatoryName: z.string().nullable(),
  signatoryTitle: z.string().nullable(),
  accentColor: z.string().nullable(),
  courseCount: z.number().int(),
});

export const configSchema = z.object({
  config: z
    .object({
      templateId: uuid,
      templateName: z.string(),
      autoIssue: z.boolean(),
      validForMonths: z.number().int().nullable(),
    })
    .nullable(),
});

const status = z.enum(['VALID', 'REVOKED', 'EXPIRED']);

export const certificateSchema = z.object({
  id: uuid,
  verificationId: z.string(),
  verificationUrl: z.string(),
  courseId: uuid,
  courseTitle: z.string(),
  learnerId: uuid.nullable(),
  learnerName: z.string(),
  status,
  issuedAt: z.string(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  issuedBy: z.enum(['AUTOMATIC', 'MANUAL']),
});
export const certificateListSchema = z.array(certificateSchema);
export const certificatePageSchema = z.object({
  items: certificateListSchema,
  nextCursor: z.string().nullable(),
});
export const pdfUrlSchema = z.object({ url: z.string(), expiresInSeconds: z.number().int() });

// What anyone holding a verification ID may see: no email, no user id, no revocation reason
export const verificationSchema = z.object({
  verificationId: z.string(),
  status,
  learnerName: z.string(),
  courseTitle: z.string(),
  organizationName: z.string(),
  logoUrl: z.string().nullable(),
  issuedAt: z.string(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});

export { courseParamsSchema, orgIdParamsSchema };
