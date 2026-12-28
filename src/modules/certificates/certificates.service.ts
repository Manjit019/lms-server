import { Readable } from 'node:stream';
import type { FastifyBaseLogger } from 'fastify';
import { env } from '../../config/env.js';
import type { Certificate, PrismaClient } from '../../generated/prisma/client.js';
import { renderCertificatePdf } from '../../infra/pdf/certificate-pdf.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors/app-error.js';
import { signedImageUrl } from '../../shared/files/images.js';
import { toPage } from '../../shared/pagination.js';
import { recordEvent } from '../events/events.js';
import {
  issueCertificate,
  normalizeVerificationId,
  requireCourseStaff,
  statusOf,
  type Ctx,
  type Snapshot,
} from './certificates.core.js';

const PDF_URL_SECONDS = 300;

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' });
const formatDate = (iso: string | Date) => dateFormat.format(new Date(iso));

const fillTemplate = (text: string, values: Record<string, string>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '');

export const verificationUrlFor = (verificationId: string) =>
  `${env.APP_URL}/verify/${verificationId}`;

export function createCertificatesService(deps: {
  prisma: PrismaClient;
  storage: StorageService;
  log: FastifyBaseLogger;
}) {
  const { prisma, storage, log } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  const toView = (c: Certificate) => {
    const snapshot = c.snapshot as unknown as Snapshot;
    return {
      id: c.id,
      verificationId: c.verificationId,
      verificationUrl: verificationUrlFor(c.verificationId),
      courseId: c.courseId,
      courseTitle: snapshot.courseTitle,
      learnerId: c.userId,
      learnerName: snapshot.learnerName,
      status: statusOf(c),
      issuedAt: c.issuedAt.toISOString(),
      expiresAt: c.expiresAt?.toISOString() ?? null,
      revokedAt: c.revokedAt?.toISOString() ?? null,
      issuedBy: c.issuedById ? ('MANUAL' as const) : ('AUTOMATIC' as const),
    };
  };

  async function loadForViewer(db: Db, ctx: Ctx, certificateId: string) {
    const cert = await db.certificate.findUnique({ where: { id: certificateId } });
    if (!cert) throw new NotFoundError('Certificate not found');
    if (cert.userId === ctx.userId) return cert;
    try {
      await requireCourseStaff(db, ctx, cert.courseId);
      return cert;
    } catch {
      throw new NotFoundError('Certificate not found');
    }
  }

  async function renderPdf(cert: Certificate) {
    const snapshot = cert.snapshot as unknown as Snapshot;

    const org = await prisma.organization.findUnique({
      where: { id: cert.orgId },
      select: { logoKey: true },
    });
    let logo: Buffer | null = null;
    if (org?.logoKey) {
      try {
        logo = await storage.read(org.logoKey);
      } catch (err) {
        log.warn({ err }, 'Could not read the organization logo for a certificate');
      }
    }

    const values = {
      learnerName: snapshot.learnerName,
      courseTitle: snapshot.courseTitle,
      completionDate: formatDate(snapshot.completionDate),
      organizationName: snapshot.organizationName,
    };
    return renderCertificatePdf(
      {
        heading: snapshot.heading,
        learnerName: snapshot.learnerName,
        bodyText: fillTemplate(snapshot.body, values)
          .replace(snapshot.courseTitle, '')
          .replace(/\s{2,}/g, ' ')
          .trim(),
        courseTitle: snapshot.courseTitle,
        organizationName: snapshot.organizationName,
        signatoryName: snapshot.signatoryName,
        signatoryTitle: snapshot.signatoryTitle,
        accentColor: snapshot.accentColor,
        verificationId: cert.verificationId,
        issuedDate: formatDate(cert.issuedAt),
        expiresDate: cert.expiresAt ? formatDate(cert.expiresAt) : null,
      },
      {
        verificationUrl: verificationUrlFor(cert.verificationId),
        logo,
        revoked: cert.status === 'REVOKED',
        fontPath: env.CERTIFICATE_FONT_PATH,
      },
    );
  }

  async function discard(key: string | null) {
    if (!key) return;
    try {
      await storage.delete(key);
    } catch (err) {
      log.warn({ err, key }, 'Failed to delete a stored certificate');
    }
  }

  return {
    // Course setup

    getConfig(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        const config = await db.courseCertificateConfig.findUnique({
          where: { courseId },
          include: { template: { select: { name: true } } },
        });
        return {
          config: config
            ? {
                templateId: config.templateId,
                templateName: config.template.name,
                autoIssue: config.autoIssue,
                validForMonths: config.validForMonths,
              }
            : null,
        };
      });
    },

    setConfig(
      ctx: Ctx,
      courseId: string,
      input: { templateId: string; autoIssue?: boolean; validForMonths?: number | null },
    ) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        if (!(await db.course.findUnique({ where: { id: courseId }, select: { id: true } }))) {
          throw new NotFoundError('Course not found');
        }
        const template = await db.certificateTemplate.findUnique({
          where: { id: input.templateId },
        });
        if (!template) throw new NotFoundError('Template not found');

        const data = {
          templateId: input.templateId,
          autoIssue: input.autoIssue ?? true,
          validForMonths: input.validForMonths ?? null,
        };
        await db.courseCertificateConfig.upsert({
          where: { courseId },
          create: { orgId: ctx.orgId, courseId, ...data },
          update: data,
        });
        return { config: { ...data, templateName: template.name } };
      });
    },

    removeConfig(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        await db.courseCertificateConfig.deleteMany({ where: { courseId } });
      });
    },

    // Issuing and revoking

    // An instructor (or admin) issues a certificate by hand
    issueManually(ctx: Ctx, courseId: string, input: { userId: string; completionDate?: string }) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);

        const enrollment = await db.enrollment.findFirst({
          where: { courseId, userId: input.userId, status: { in: ['ACTIVE', 'COMPLETED'] } },
        });
        if (!enrollment) throw new BadRequestError('That person is not enrolled in this course');

        const { certificate, created } = await issueCertificate(db, {
          orgId: ctx.orgId,
          courseId,
          userId: input.userId,
          issuedById: ctx.userId,
          completionDate: input.completionDate ? new Date(input.completionDate) : new Date(),
        });
        if (!created) throw new ConflictError('That person already holds a valid certificate');
        return toView(certificate);
      });
    },

    listForCourse(ctx: Ctx, courseId: string, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        const rows = await db.certificate.findMany({
          where: { courseId },
          orderBy: { id: 'desc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
        });
        const page = toPage(rows, query.limit);
        return { items: page.items.map(toView), nextCursor: page.nextCursor };
      });
    },

    revoke(ctx: Ctx, certificateId: string, reason: string) {
      return run(ctx, async (db) => {
        const cert = await db.certificate.findUnique({ where: { id: certificateId } });
        if (!cert) throw new NotFoundError('Certificate not found');
        await requireCourseStaff(db, ctx, cert.courseId);
        if (cert.status === 'REVOKED') return null; // already done

        await db.certificate.update({
          where: { id: certificateId },
          data: {
            status: 'REVOKED',
            revokedAt: new Date(),
            revokedById: ctx.userId,
            revokeReason: reason,
            pdfKey: null,
          },
        });
        await recordEvent(db, 'certificate.revoked', {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          payload: { certificateId },
        });
        return cert.pdfKey; // the stored copy is deleted after the commit
      }).then((storedPdf) => discard(storedPdf));
    },

    // Viewing

    listMine(ctx: Ctx) {
      return run(ctx, async (db) => {
        const rows = await db.certificate.findMany({
          where: { userId: ctx.userId },
          orderBy: { id: 'desc' },
        });
        return rows.map(toView);
      });
    },

    get(ctx: Ctx, certificateId: string) {
      return run(ctx, async (db) => toView(await loadForViewer(db, ctx, certificateId)));
    },

    async pdfUrl(ctx: Ctx, certificateId: string) {
      const cert = await run(ctx, (db) => loadForViewer(db, ctx, certificateId));
      const keepIt = cert.status === 'ISSUED';
      const key =
        cert.pdfKey ?? `orgs/${cert.orgId}/certificates/${cert.id}${keepIt ? '' : '-revoked'}.pdf`;

      if (!cert.pdfKey) {
        const pdf = await renderPdf(cert);
        await storage.put(key, Readable.from(pdf), { contentType: 'application/pdf' });
        if (keepIt) {
          await run(ctx, (db) =>
            db.certificate.updateMany({
              where: { id: cert.id, status: 'ISSUED' },
              data: { pdfKey: key },
            }),
          );
        }
      }

      const url = await storage.getDownloadUrl(key, {
        fileName: `certificate-${cert.verificationId}.pdf`,
        contentType: 'application/pdf',
        expiresInSeconds: PDF_URL_SECONDS,
      });
      return { url, expiresInSeconds: PDF_URL_SECONDS };
    },

    // For the template preview
    previewPdf(
      template: {
        heading: string;
        body: string;
        signatoryName: string | null;
        signatoryTitle: string | null;
        accentColor: string | null;
      },
      organizationName: string,
      defaultAccent: string,
    ) {
      const today = formatDate(new Date());
      const values = {
        learnerName: 'Alex Example',
        courseTitle: 'Sample Course',
        completionDate: today,
        organizationName,
      };
      return renderCertificatePdf(
        {
          heading: template.heading,
          learnerName: values.learnerName,
          bodyText: fillTemplate(template.body, values)
            .replace(values.courseTitle, '')
            .replace(/\s{2,}/g, ' ')
            .trim(),
          courseTitle: values.courseTitle,
          organizationName,
          signatoryName: template.signatoryName,
          signatoryTitle: template.signatoryTitle,
          accentColor: template.accentColor ?? defaultAccent,
          verificationId: 'SAMP-LE00-0000',
          issuedDate: today,
          expiresDate: null,
        },
        {
          verificationUrl: verificationUrlFor('SAMP-LE00-0000'),
          fontPath: env.CERTIFICATE_FONT_PATH,
        },
      );
    },

    // Public verification
    async verify(rawVerificationId: string) {
      const verificationId = normalizeVerificationId(rawVerificationId);
      const lookup = await prisma.certificateLookup.findUnique({ where: { verificationId } });
      if (!lookup) throw new NotFoundError('No certificate matches that ID');

      const cert = await withTenant(prisma, lookup.orgId, (db) =>
        db.certificate.findUnique({ where: { id: lookup.certificateId } }),
      );
      if (!cert) throw new NotFoundError('No certificate matches that ID');
      const org = await prisma.organization.findUnique({
        where: { id: lookup.orgId },
        select: { logoKey: true },
      });
      const snapshot = cert.snapshot as unknown as Snapshot;

      return {
        verificationId: cert.verificationId,
        status: statusOf(cert),
        learnerName: snapshot.learnerName,
        courseTitle: snapshot.courseTitle,
        organizationName: snapshot.organizationName,
        logoUrl: await signedImageUrl(storage, org?.logoKey ?? null),
        issuedAt: cert.issuedAt.toISOString(),
        expiresAt: cert.expiresAt?.toISOString() ?? null,
        revokedAt: cert.revokedAt?.toISOString() ?? null,
      };
    },
  };
}
