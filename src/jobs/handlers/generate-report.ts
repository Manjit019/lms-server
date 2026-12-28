import { Readable } from 'node:stream';
import { env } from '../../config/env.js';
import { toCsv } from '../../infra/csv/csv.js';
import { renderTablePdf } from '../../infra/pdf/table-pdf.js';
import { recordEvent } from '../../modules/events/events.js';
import {
  authorizeReport,
  buildReport,
  MAX_CSV_ROWS,
  MAX_PDF_ROWS,
  type ReportKind,
  type ReportParams,
} from '../../modules/analytics/reports.js';
import { withTenant } from '../../shared/db/tenant.js';
import type { JobContext } from '../context.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/**
 * Builds one requested export
 */
export async function generateReport(ctx: JobContext, data: { exportId: string; orgId: string }) {
  const { prisma, storage, log } = ctx;
  const inTenant = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(prisma, data.orgId, fn);

  const record = await inTenant((db) =>
    db.reportExport.findUnique({ where: { id: data.exportId } }),
  );
  if (!record || (record.status !== 'PENDING' && record.status !== 'PROCESSING')) return;
  await inTenant((db) =>
    db.reportExport.update({ where: { id: record.id }, data: { status: 'PROCESSING' } }),
  );

  try {
    const membership = record.requestedById
      ? await prisma.membership.findUnique({
          where: { orgId_userId: { orgId: data.orgId, userId: record.requestedById } },
        })
      : null;
    if (!membership || !record.requestedById) {
      throw new Error('The person who asked for this report is no longer a member');
    }
    const who = { orgId: data.orgId, role: membership.role, userId: record.requestedById };
    const kind = record.report as ReportKind;
    const params = record.params as ReportParams;
    const isPdf = record.format === 'pdf';

    const table = await inTenant(async (db) => {
      await authorizeReport(db, who, kind, params);
      return buildReport(db, kind, params, isPdf ? MAX_PDF_ROWS : MAX_CSV_ROWS);
    });

    const file = isPdf
      ? await renderTablePdf(table, env.CERTIFICATE_FONT_PATH)
      : Buffer.from(toCsv(table.columns, table.rows), 'utf8');
    const extension = isPdf ? 'pdf' : 'csv';
    const key = `orgs/${data.orgId}/exports/${record.id}.${extension}`;
    await storage.put(key, Readable.from(file), {
      contentType: isPdf ? 'application/pdf' : 'text/csv; charset=utf-8',
    });

    await inTenant(async (db) => {
      await db.reportExport.update({
        where: { id: record.id },
        data: {
          status: 'READY',
          fileKey: key,
          fileName: `${slug(table.title)}-${new Date().toISOString().slice(0, 10)}.${extension}`,
          sizeBytes: file.length,
          rowCount: table.rows.length,
          truncated: table.truncated,
          expiresAt: new Date(Date.now() + 7 * DAY_MS),
          completedAt: new Date(),
        },
      });
      await recordEvent(db, 'export.ready', {
        orgId: data.orgId,
        actorId: record.requestedById,
        payload: { exportId: record.id },
      });
    });
  } catch (err) {
    log.error({ err, exportId: record.id }, 'Report export failed');
    await inTenant((db) =>
      db.reportExport.update({
        where: { id: record.id },
        data: {
          status: 'FAILED',
          error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
          completedAt: new Date(),
        },
      }),
    );
  }
}
