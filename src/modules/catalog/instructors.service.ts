import type { OrgRole, PrismaClient } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { roleRank } from '../../shared/auth/permissions.js';
import { withTenant } from '../../shared/db/tenant.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import { signedImageUrl } from '../../shared/files/images.js';

type Ctx = { orgId: string; role: OrgRole };

const profileSelect = { id: true, name: true, headline: true, bio: true, avatarKey: true } as const;

export function createInstructorsService(deps: { prisma: PrismaClient; storage: StorageService }) {
  const { prisma, storage } = deps;

  return {
    // Everyone who teaches at least one published course
    list(ctx: Ctx) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        const groups = await db.courseInstructor.groupBy({
          by: ['userId'],
          where: { course: { status: 'PUBLISHED' } },
          _count: { _all: true },
        });
        if (groups.length === 0) return [];

        const users = await db.user.findMany({
          where: { id: { in: groups.map((g) => g.userId) } },
          select: profileSelect,
        });
        const countOf = new Map(groups.map((g) => [g.userId, g._count._all]));

        const profiles = await Promise.all(
          users.map(async (u) => ({
            userId: u.id,
            name: u.name,
            headline: u.headline,
            bio: u.bio,
            avatarUrl: await signedImageUrl(storage, u.avatarKey),
            courseCount: countOf.get(u.id) ?? 0,
          })),
        );
        return profiles.sort((a, b) => a.name.localeCompare(b.name));
      });
    },

    profile(ctx: Ctx, userId: string) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        const membership = await db.membership.findUnique({
          where: { orgId_userId: { orgId: ctx.orgId, userId } },
          include: { user: { select: profileSelect } },
        });
        if (!membership || roleRank[membership.role] < roleRank.INSTRUCTOR) {
          throw new NotFoundError('Instructor not found');
        }

        const taught = await db.courseInstructor.findMany({
          where: { userId, course: { status: 'PUBLISHED' } },
          include: {
            course: {
              select: { id: true, title: true, slug: true, level: true, thumbnailKey: true },
            },
          },
        });
        const user = membership.user;

        return {
          userId: user.id,
          name: user.name,
          headline: user.headline,
          bio: user.bio,
          avatarUrl: await signedImageUrl(storage, user.avatarKey),
          courseCount: taught.length,
          courses: await Promise.all(
            taught.map(async ({ course }) => ({
              id: course.id,
              title: course.title,
              slug: course.slug,
              level: course.level,
              thumbnailUrl: await signedImageUrl(storage, course.thumbnailKey),
            })),
          ),
        };
      });
    },
  };
}
