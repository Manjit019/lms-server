import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyBaseLogger } from 'fastify';
import type { Organization, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { processImage } from '../../shared/files/images.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import { applyChanges, resolveSettings, type SettingsOverrides } from './settings.registry.js';
import { recordAudit } from '../audit/audit.js';

export function createSettingsService(deps: {
  prisma: PrismaClient;
  storage: StorageService;
  log: FastifyBaseLogger;
}) {
  const { prisma, storage, log } = deps;

  async function toView(org: Organization) {
    const logoUrl = org.logoKey
      ? await storage.getDownloadUrl(org.logoKey, {
          fileName: 'logo.webp',
          contentType: 'image/webp',
          expiresInSeconds: 3600,
          inline: true,
        })
      : null;

    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      description: org.description,
      logoUrl,
      settings: resolveSettings((org.settings ?? {}) as SettingsOverrides),
    };
  }

  async function requireOrg(orgId: string) {
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) throw new NotFoundError('Organization not found');
    return org;
  }

  async function discard(key: string | null) {
    if (!key) return;
    try {
      await storage.delete(key);
    } catch (err) {
      log.warn({ err, key }, 'Failed to delete stored object');
    }
  }

  return {
    async get(orgId: string) {
      return toView(await requireOrg(orgId));
    },

    async update(
      orgId: string,
      input: {
        name?: string;
        description?: string | null;
        set?: SettingsOverrides;
        reset?: string[];
      },
    ) {
      const org = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
        const current = await tx.organization.findUnique({ where: { id: orgId } });
        if (!current) throw new NotFoundError('Organization not found');

        const data: Prisma.OrganizationUpdateInput = {};
        if (input.name !== undefined) data.name = input.name;
        if (input.description !== undefined) data.description = input.description;
        if (input.set || input.reset) {
          data.settings = applyChanges(
            (current.settings ?? {}) as SettingsOverrides,
            input.set ?? {},
            input.reset ?? [],
          ) as Prisma.InputJsonValue;
        }
        return tx.organization.update({ where: { id: orgId }, data });
      });
      await recordAudit(prisma, {
        orgId: orgId,
        action: 'org.settings_updated',
        targetType: 'user',
      });
      return toView(org);
    },

    async setLogo(orgId: string, upload: Buffer) {
      const org = await requireOrg(orgId);
      const processed = await processImage(upload, { width: 512, height: 512, fit: 'inside' });

      const key = `orgs/${orgId}/branding/logo-${randomUUID()}.webp`;
      await storage.put(key, Readable.from(processed), { contentType: 'image/webp' });

      let updated: Organization;
      try {
        updated = await prisma.organization.update({
          where: { id: orgId },
          data: { logoKey: key },
        });
      } catch (err) {
        await discard(key);
        throw err;
      }
      await discard(org.logoKey);
      return toView(updated);
    },

    async removeLogo(orgId: string) {
      const org = await requireOrg(orgId);
      await prisma.organization.update({ where: { id: orgId }, data: { logoKey: null } });
      await discard(org.logoKey);
    },
  };
}
