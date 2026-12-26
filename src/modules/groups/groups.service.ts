import type { OrgRole, PrismaClient } from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { ConflictError, NotFoundError } from '../../shared/errors/app-error.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };
type Kind = 'DEPARTMENT' | 'TEAM' | 'CLASS';

type GroupRow = {
  id: string;
  name: string;
  slug: string;
  kind: Kind;
  description: string | null;
  _count: { members: number };
};

const toGroup = (g: GroupRow) => ({
  id: g.id,
  name: g.name,
  slug: g.slug,
  kind: g.kind,
  description: g.description,
  memberCount: g._count.members,
});

const withCount = { _count: { select: { members: true } } } as const;

export function createGroupsService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);
  const slugTaken = () => new ConflictError('A group with this slug already exists');

  async function requireGroup(db: Db, groupId: string) {
    const group = await db.group.findUnique({ where: { id: groupId } });
    if (!group) throw new NotFoundError('Group not found');
    return group;
  }

  return {
    list(ctx: Ctx) {
      return run(ctx, async (db) => {
        const groups = await db.group.findMany({ orderBy: { name: 'asc' }, include: withCount });
        return groups.map(toGroup);
      });
    },

    async create(
      ctx: Ctx,
      input: { name: string; slug: string; kind: Kind; description?: string },
    ) {
      try {
        return await run(ctx, async (db) =>
          toGroup(
            await db.group.create({
              data: { orgId: ctx.orgId, ...input, description: input.description ?? null },
              include: withCount,
            }),
          ),
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    async update(
      ctx: Ctx,
      groupId: string,
      input: { name?: string; slug?: string; kind?: Kind; description?: string | null },
    ) {
      try {
        return await run(ctx, async (db) => {
          await requireGroup(db, groupId);
          return toGroup(
            await db.group.update({ where: { id: groupId }, data: input, include: withCount }),
          );
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    remove(ctx: Ctx, groupId: string) {
      return run(ctx, async (db) => {
        await requireGroup(db, groupId);
        await db.group.delete({ where: { id: groupId } });
      });
    },

    listMembers(ctx: Ctx, groupId: string, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        await requireGroup(db, groupId);
        const rows = await db.groupMember.findMany({
          where: { groupId, ...(query.cursor && { userId: { gt: query.cursor } }) },
          orderBy: { userId: 'asc' },
          take: query.limit + 1,
          include: {
            membership: {
              include: { user: { select: { id: true, name: true, email: true, headline: true } } },
            },
          },
        });
        const hasMore = rows.length > query.limit;
        const page = hasMore ? rows.slice(0, query.limit) : rows;
        return {
          items: page.map((r) => ({
            userId: r.userId,
            name: r.membership.user.name,
            email: r.membership.user.email,
            headline: r.membership.user.headline,
            joinedAt: r.joinedAt.toISOString(),
          })),
          nextCursor: hasMore ? (page.at(-1)?.userId ?? null) : null,
        };
      });
    },

    addMembers(ctx: Ctx, groupId: string, userIds: string[]) {
      const ids = [...new Set(userIds)];
      return run(ctx, async (db) => {
        await requireGroup(db, groupId);
        const members = await db.membership.count({
          where: { orgId: ctx.orgId, userId: { in: ids } },
        });
        if (members !== ids.length) {
          throw new NotFoundError('Every person must be a member of this organization');
        }
        await db.groupMember.createMany({
          data: ids.map((userId) => ({ orgId: ctx.orgId, groupId, userId })),
          skipDuplicates: true,
        });
      });
    },

    removeMember(ctx: Ctx, groupId: string, userId: string) {
      return run(ctx, async (db) => {
        const { count } = await db.groupMember.deleteMany({ where: { groupId, userId } });
        if (count === 0) throw new NotFoundError('That person is not in this group');
      });
    },

    myGroups(ctx: Ctx) {
      return run(ctx, async (db) => {
        const rows = await db.groupMember.findMany({
          where: { userId: ctx.userId },
          include: { group: { include: withCount } },
        });
        return rows.map((r) => toGroup(r.group)).sort((a, b) => a.name.localeCompare(b.name));
      });
    },
  };
}
