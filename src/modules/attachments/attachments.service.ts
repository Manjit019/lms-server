import { pipeline, Transform, type Readable } from 'node:stream';
import type { OrgRole } from '../../generated/prisma/enums.js';
import { env } from '../../config/env.js';
import { AppError, BadRequestError, NotFoundError } from '../../shared/errors/app-error.js';
import type { Attachment, PrismaClient } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import type { FastifyBaseLogger } from 'fastify';
import { type Db, withTenant } from '../../shared/db/tenant.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';
import { attachmentsRepository as repo } from './attachments.repository.js';
import { ALLOWED_CONTENT_TYPES } from './attachments.schema.js';
import { randomUUID } from 'node:crypto';
import { requireContentAccess } from '../courses/courses.access.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

export type IncomingFile = {
  stream: Readable & { truncated?: boolean };
  fileName: string;
  contentType: string;
};

const MAX_ATTACHMENTS_PER_LESSON = 20;
const DOWNLOAD_URL_TTL_SECONDS = 300;

const safeFileName = (name: string) =>
  name
    // eslint-disable-next-line no-control-regex -- Strip control characters from uploaded filenames.
    .replace(/[\\/\u0000-\u001f\u007f]/g, '_')
    .trim()
    .slice(0, 200) || 'file';

const tooLarge = () =>
  new AppError(413, 'FILE_TOO_LARGE', `Files can be at most ${env.MAX_UPLOAD_MB} MB`);

const toAttachment = (a: Attachment) => ({
  id: a.id,
  lessonId: a.lessonId,
  fileName: a.fileName,
  contentType: a.contentType,
  sizeBytes: a.sizeBytes,
  createdAt: a.createdAt.toISOString(),
});

export function createAttachmentsService(
  prisma: PrismaClient,
  storage: StorageService,
  log: FastifyBaseLogger,
) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function discard(key: string) {
    try {
      await storage.delete(key);
    } catch (err) {
      log.warn({ err, key }, 'Failed to delete stored object');
    }
  }

  return {
    async list(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        await requireContentAccess(db, ctx, courseId);
        if (!(await curriculumRepository.findLesson(db, courseId, lessonId))) {
          throw new NotFoundError('Lesson not found');
        }
        const rows = await repo.listByLesson(db, courseId, lessonId);
        return rows.map(toAttachment);
      });
    },

    async upload(
      ctx: Ctx & { userId: string },
      courseId: string,
      lessonId: string,
      file: IncomingFile,
    ) {
      if (!ALLOWED_CONTENT_TYPES.has(file.contentType)) {
        throw new BadRequestError(`File type ${file.contentType} is not allowed`);
      }

      await run(ctx, async (db) => {
        if (!(await curriculumRepository.findLesson(db, courseId, lessonId))) {
          throw new NotFoundError('Lesson not found');
        }
        if ((await repo.countByLesson(db, lessonId)) >= MAX_ATTACHMENTS_PER_LESSON) {
          throw new BadRequestError(
            `A lesson can have at most ${MAX_ATTACHMENTS_PER_LESSON} attachments`,
          );
        }
      });
      const id = randomUUID();
      const storageKey = `orgs/${ctx.orgId}/attachments/${id}`;

      let sizeBytes = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          sizeBytes += chunk.length;
          callback(null, chunk);
        },
      });
      const body = pipeline(file.stream, counter, () => {});

      try {
        await storage.put(storageKey, body, { contentType: file.contentType });
      } catch (err) {
        if (file.stream.truncated || (err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
          throw tooLarge();
        }
        throw err;
      }
      if (file.stream.truncated) {
        await discard(storageKey);
        throw tooLarge();
      }

      try {
        const row = await run(ctx, (db) =>
          repo.create(db, {
            id,
            orgId: ctx.orgId,
            courseId,
            lessonId,
            uploadedById: ctx.userId,
            storageKey,
            fileName: safeFileName(file.fileName),
            contentType: file.contentType,
            sizeBytes,
          }),
        );
        return toAttachment(row);
      } catch (err) {
        await discard(storageKey);

        if ((err as { code?: string }).code === 'P2003') {
          throw new NotFoundError('Lesson not found');
        }
        throw err;
      }
    },

    async downloadUrl(ctx: Ctx, courseId: string, attachmentId: string) {
      const attachment = await run(ctx, async (db) => {
        await requireContentAccess(db, ctx, courseId);
        const found = await repo.findById(db, courseId, attachmentId);
        if (!found) throw new NotFoundError('Attachment not found');
        return found;
      });

      const url = await storage.getDownloadUrl(attachment.storageKey, {
        fileName: attachment.fileName,
        contentType: attachment.contentType,
        expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
      });
      return { url, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS };
    },

    async remove(ctx: Ctx, courseId: string, attachmentId: string) {
      const attachment = await run(ctx, async (db) => {
        const found = await repo.findById(db, courseId, attachmentId);
        if (!found) throw new NotFoundError('Attachment not found');
        await repo.delete(db, found.id);
        return found;
      });
      await discard(attachment.storageKey);
    },
  };
}
