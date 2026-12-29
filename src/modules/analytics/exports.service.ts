import type { PrismaClient, ReportExport } from '../../generated/prisma/client.js';
import type { Jobs } from '../../infra/queue/queues.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { AppError, ConflictError, NotFoundError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.js';
import type { Ctx } from '../certificates/certificates.core.js';
import { authorizeReport, type ReportKind } from './reports.js';

const MAX_IN_FLIGHT = 3;
const DOWNLOAD_SECONDS = 300;

const toView = (e: ReportExport) => ({
  id: e.id,
  report: e.report,
  format: e.format,
  status: e.status,
  fileName: e.fileName,
  sizeBytes: e.sizeBytes,
  rowCount: e.rowCount,
  truncated: e.truncated,
  error: e.error,
  createdAt: e.createdAt.toISOString(),
  completedAt: e.completedAt?.toISOString() ?? null,
  expiresAt: e.expiresAt?.toISOString() ?? null,
});

export function createExportsService(deps: {
  prisma: PrismaClient;
  storage: StorageService;
  jobs: Jobs;
}) {
  const { prisma, storage, jobs } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  return {
    async request(
      ctx: Ctx,
      input: { report: ReportKind; format: 'csv' | 'pdf'; courseId?: string; groupId?: string },
    ) {
      const params = { courseId: input.courseId, groupId: input.groupId };
      const created = await run(ctx, async (db) => {
        await authorizeReport(db, ctx, input.report, params);

        const inFlight = await db.reportExport.count({
          where: { requestedById: ctx.userId, status: { in: ['PENDING', 'PROCESSING'] } },
        });
        if (inFlight >= MAX_IN_FLIGHT) {
          throw new ConflictError(
            'You already have three exports in progress. Wait for one to finish.',
          );
        }
        return db.reportExport.create({
          data: {
            orgId: ctx.orgId,
            requestedById: ctx.userId,
            report: input.report,
            format: input.format,
            params,
          },
        });
      });

      await recordAudit(
        prisma,
        {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          action: 'export.requested',
          targetType: 'export',
          targetId: created.id,
          metadata: { report: input.report, format: input.format },
        },
        undefined,
      );

      try {
        await jobs.generateReport(created.id, ctx.orgId);
      } catch {
        await run(ctx, (db) =>
          db.reportExport.update({
            where: { id: created.id },
            data: { status: 'FAILED', error: 'Could not queue the export' },
          }),
        );
        throw new AppError(503, 'EXPORT_UNAVAILABLE', 'Exports are temporarily unavailable');
      }
      return toView(created);
    },

    list(ctx: Ctx) {
      return run(ctx, async (db) => {
        const rows = await db.reportExport.findMany({
          where: { requestedById: ctx.userId },
          orderBy: { id: 'desc' },
          take: 20,
        });
        return rows.map(toView);
      });
    },

    async downloadUrl(ctx: Ctx, exportId: string) {
      const record = await run(ctx, (db) =>
        db.reportExport.findFirst({ where: { id: exportId, requestedById: ctx.userId } }),
      );
      if (
        !record ||
        record.status !== 'READY' ||
        !record.fileKey ||
        (record.expiresAt && record.expiresAt < new Date())
      ) {
        throw new NotFoundError('Export not found or no longer available');
      }
      const url = await storage.getDownloadUrl(record.fileKey, {
        fileName: record.fileName ?? 'report',
        contentType: record.format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8',
        expiresInSeconds: DOWNLOAD_SECONDS,
      });
      return { url, expiresInSeconds: DOWNLOAD_SECONDS };
    },
  };
}
