import { env } from '../../config/env.js';
import { withTenant } from '../../shared/db/tenant.js';
import type { JobContext } from '../context.js';

const KEY_PATTERN =
  /^orgs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(attachments|branding|courses|certificates|exports|recordings|streams)\//;

const PAGE_SIZE = 500;
const MAX_PAGES = 200; // bounds one run; the next night continues

// Is this stored file still referenced by a database row?
async function isReferenced(ctx: JobContext, orgId: string, kind: string, key: string) {
  if (kind === 'branding') {
    return ctx.prisma.organization.findFirst({
      where: { id: orgId, logoKey: key },
      select: { id: true },
    });
  }
  return withTenant(ctx.prisma, orgId, (db) => {
    switch (kind) {
      case 'courses':
        return db.course.findFirst({ where: { thumbnailKey: key }, select: { id: true } });
      case 'certificates':
        return db.certificate.findFirst({ where: { pdfKey: key }, select: { id: true } });
      case 'exports':
        return db.reportExport.findFirst({ where: { fileKey: key }, select: { id: true } });
      case 'recordings':
        return db.liveRecording.findFirst({ where: { fileKey: key }, select: { id: true } });
      case 'streams':
        return Promise.resolve(null); // segments are temporary;
      default:
        return db.attachment.findFirst({ where: { storageKey: key }, select: { id: true } });
    }
  });
}

/**
 * Deletes stored files that have no database record (left behind when lessons,
 * courses or organizations are deleted, or an upload fails halfway).
 *
 * Safety rules: only keys matching our own naming pattern are considered, files
 * younger than `minAgeMs` are skipped (uploads in flight), and each file is
 * checked inside ITS organization's tenant context. Without that, row-level
 * security would hide every record and everything would look orphaned.
 */
export async function sweepOrphanFiles(
  ctx: JobContext,
  opts: { dryRun?: boolean; minAgeMs?: number } = {},
) {
  const dryRun = opts.dryRun ?? env.ORPHAN_SWEEP_DRY_RUN;
  const cutoff = Date.now() - (opts.minAgeMs ?? 24 * 60 * 60 * 1000);

  let scanned = 0;
  let orphans = 0;
  let token: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await ctx.storage.list('orgs/', {
      maxKeys: PAGE_SIZE,
      continuationToken: token,
    });

    for (const object of result.objects) {
      scanned++;
      if (object.lastModified.getTime() > cutoff) continue;

      const match = KEY_PATTERN.exec(object.key);
      const orgId = match?.[1];

      if (!match || !orgId) continue;

      const record = await isReferenced(ctx, orgId, match[2] ?? '', object.key);

      if (record) continue;

      orphans++;
      if (dryRun) {
        ctx.log.info({ key: object.key }, 'Orphaned file (dry run, not deleted)');
      } else {
        await ctx.storage.delete(object.key);
      }
    }

    token = result.nextToken;
    if (!token) break;
  }

  ctx.log.info({ scanned, orphans, dryRun }, 'Orphan file sweep finished');
}
