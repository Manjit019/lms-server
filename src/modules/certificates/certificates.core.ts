import { randomBytes } from 'node:crypto';
import type { Certificate, OrgRole } from '../../generated/prisma/client.js';
import { roleRank } from '../../shared/auth/permissions.js';
import type { Db } from '../../shared/db/tenant.js';
import { ForbiddenError, NotFoundError } from '../../shared/errors/app-error.js';
import { recordEvent } from '../events/events.js';
import type { EventRow } from '../notifications/notification-handlers.js';
import { getOrgSettings } from '../settings/settings.access.js';

export type Ctx = { orgId: string; role: OrgRole; userId: string };

export type Snapshot = {
  learnerName: string;
  courseTitle: string;
  completionDate: string; // ISO
  organizationName: string;
  heading: string;
  body: string;
  signatoryName: string | null;
  signatoryTitle: string | null;
  accentColor: string;
};

// Crockford base32 (no I, L, O or U, so IDs survive being read aloud or retyped).
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function newVerificationId() {
  const chars = [...randomBytes(12)].map((byte) => ALPHABET[byte % 32]);
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8, 12)]
    .map((g) => g.join(''))
    .join('-');
}

// Case, spaces and dashes don't matter when someone types an ID in
export function normalizeVerificationId(input: string) {
  const compact = input.replace(/[\s-]/g, '').toUpperCase();
  return [compact.slice(0, 4), compact.slice(4, 8), compact.slice(8, 12)].join('-');
}

export type PublicStatus = 'VALID' | 'REVOKED' | 'EXPIRED';
export function statusOf(cert: Pick<Certificate, 'status' | 'expiresAt'>): PublicStatus {
  if (cert.status === 'REVOKED') return 'REVOKED';
  if (cert.expiresAt && cert.expiresAt.getTime() < Date.now()) return 'EXPIRED';
  return 'VALID';
}

// Administrators anywhere; instructors only for courses they teach
export async function requireCourseStaff(db: Db, ctx: Ctx, courseId: string) {
  if (roleRank[ctx.role] >= roleRank.ADMIN) return;
  const teaches = await db.courseInstructor.findUnique({
    where: { courseId_userId: { courseId, userId: ctx.userId } },
  });
  if (!teaches) {
    throw new ForbiddenError('Only the instructors of this course and administrators can do that');
  }
}

const addMonths = (date: Date, months: number) => {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
};

export async function issueCertificate(
  db: Db,
  args: {
    orgId: string;
    courseId: string;
    userId: string;
    issuedById: string | null;
    completionDate: Date;
  },
) {
  const config = await db.courseCertificateConfig.findUnique({
    where: { courseId: args.courseId },
    include: { template: true },
  });
  if (!config) throw new NotFoundError('This course does not issue certificates');

  const existing = await db.certificate.findFirst({
    where: { courseId: args.courseId, userId: args.userId, status: 'ISSUED' },
  });
  if (existing) return { certificate: existing, created: false };

  const course = await db.course.findUniqueOrThrow({
    where: { id: args.courseId },
    select: { title: true },
  });
  const user = await db.user.findUniqueOrThrow({
    where: { id: args.userId },
    select: { name: true },
  });
  const org = await db.organization.findUniqueOrThrow({
    where: { id: args.orgId },
    select: { name: true },
  });
  const settings = await getOrgSettings(db, args.orgId);

  const issuedAt = new Date();
  const snapshot: Snapshot = {
    learnerName: user.name,
    courseTitle: course.title,
    completionDate: args.completionDate.toISOString(),
    organizationName: org.name,
    heading: config.template.heading,
    body: config.template.body,
    signatoryName: config.template.signatoryName,
    signatoryTitle: config.template.signatoryTitle,
    accentColor: config.template.accentColor ?? (settings?.branding?.primaryColor as string),
  };

  const verificationId = newVerificationId();
  const certificate = await db.certificate.create({
    data: {
      orgId: args.orgId,
      courseId: args.courseId,
      userId: args.userId,
      templateId: config.templateId,
      verificationId,
      issuedAt,
      expiresAt: config.validForMonths ? addMonths(issuedAt, config.validForMonths) : null,
      issuedById: args.issuedById,
      snapshot: snapshot as unknown as object,
    },
  });
  await db.certificateLookup.create({
    data: { verificationId, orgId: args.orgId, certificateId: certificate.id },
  });
  await recordEvent(db, 'certificate.issued', {
    orgId: args.orgId,
    actorId: args.issuedById,
    payload: { certificateId: certificate.id },
  });
  return { certificate, created: true };
}

// Projector for 'course.completed': issue automatically where the course is set up for it
export async function issueOnCompletion(db: Db, event: EventRow) {
  if (!event.orgId) return;
  const { courseId, userId } = event.payload as { courseId: string; userId: string };

  const config = await db.courseCertificateConfig.findUnique({ where: { courseId } });
  if (!config?.autoIssue) return;

  await issueCertificate(db, {
    orgId: event.orgId,
    courseId,
    userId,
    issuedById: null,
    completionDate: event.occurredAt,
  });
}
