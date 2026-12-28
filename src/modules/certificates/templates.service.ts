import type { PrismaClient } from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import { withTenant } from '../../shared/db/tenant.js';
import { ConflictError, NotFoundError } from '../../shared/errors/app-error.js';
import type { Ctx } from './certificates.core.js';

type TemplateInput = {
  name: string;
  heading: string;
  body: string;
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  accentColor?: string | null;
};

const withCount = { _count: { select: { configs: true } } } as const;

const toTemplate = (t: {
  id: string;
  name: string;
  heading: string;
  body: string;
  signatoryName: string | null;
  signatoryTitle: string | null;
  accentColor: string | null;
  _count: { configs: number };
}) => ({
  id: t.id,
  name: t.name,
  heading: t.heading,
  body: t.body,
  signatoryName: t.signatoryName,
  signatoryTitle: t.signatoryTitle,
  accentColor: t.accentColor,
  courseCount: t._count.configs,
});

export function createTemplatesService(prisma: PrismaClient) {
  const nameTaken = () => new ConflictError('A template with this name already exists');

  return {
    list(ctx: Ctx) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        const rows = await db.certificateTemplate.findMany({
          orderBy: { name: 'asc' },
          include: withCount,
        });
        return rows.map(toTemplate);
      });
    },

    async create(ctx: Ctx, input: TemplateInput) {
      try {
        return await withTenant(prisma, ctx.orgId, async (db) =>
          toTemplate(
            await db.certificateTemplate.create({
              data: {
                orgId: ctx.orgId,
                name: input.name,
                heading: input.heading,
                body: input.body,
                signatoryName: input.signatoryName ?? null,
                signatoryTitle: input.signatoryTitle ?? null,
                accentColor: input.accentColor ?? null,
              },
              include: withCount,
            }),
          ),
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken();
        throw err;
      }
    },

    async update(ctx: Ctx, templateId: string, input: Partial<TemplateInput>) {
      try {
        return await withTenant(prisma, ctx.orgId, async (db) => {
          if (!(await db.certificateTemplate.findUnique({ where: { id: templateId } }))) {
            throw new NotFoundError('Template not found');
          }
          return toTemplate(
            await db.certificateTemplate.update({
              where: { id: templateId },
              data: input,
              include: withCount,
            }),
          );
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken();
        throw err;
      }
    },

    remove(ctx: Ctx, templateId: string) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        const template = await db.certificateTemplate.findUnique({
          where: { id: templateId },
          include: withCount,
        });
        if (!template) throw new NotFoundError('Template not found');
        if (template._count.configs > 0) {
          throw new ConflictError('Courses still use this template');
        }
        await db.certificateTemplate.delete({ where: { id: templateId } });
      });
    },

    // Used by the preview endpoint
    async get(ctx: Ctx, templateId: string) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        const template = await db.certificateTemplate.findUnique({ where: { id: templateId } });
        if (!template) throw new NotFoundError('Template not found');
        return template;
      });
    },
  };
}
