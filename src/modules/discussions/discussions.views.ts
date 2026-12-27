import type { Prisma } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import type { Db } from '../../shared/db/tenant.js';
import { signedImageUrl } from '../../shared/files/images.js';
import { REACTIONS } from './discussions.schema.js';
import type { PostRow } from './discussions.shared.js';

export type Viewer = { userId: string; moderator: boolean };

export const threadInclude = {
  author: { select: { id: true, name: true } },
} satisfies Prisma.ThreadInclude;
export type ThreadRow = Prisma.ThreadGetPayload<{ include: typeof threadInclude }>;

export type Views = ReturnType<typeof createViews>;

export function createViews(storage: StorageService) {
  async function posts(db: Db, rows: PostRow[], viewer: Viewer) {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);

    const counts = await db.postReaction.groupBy({
      by: ['postId', 'reaction'],
      where: { postId: { in: ids } },
      _count: { _all: true },
    });
    const mine = await db.postReaction.findMany({
      where: { postId: { in: ids }, userId: viewer.userId },
      select: { postId: true, reaction: true },
    });
    const mineSet = new Set(mine.map((m) => `${m.postId}:${m.reaction}`));

    const mentionedIds = [...new Set(rows.flatMap((r) => r.mentions))];
    const people =
      mentionedIds.length > 0
        ? await db.user.findMany({
            where: { id: { in: mentionedIds } },
            select: { id: true, name: true },
          })
        : [];
    const nameOf = new Map(people.map((p) => [p.id, p.name]));

    return Promise.all(
      rows.map(async (r) => {
        const deleted = r.deletedAt !== null;
        const hidden = r.status === 'HIDDEN';
        // Moderators can read hidden posts; nobody reads deleted ones
        const readable = !deleted && (!hidden || viewer.moderator);

        return {
          id: r.id,
          threadId: r.threadId,
          parentId: r.parentId,
          depth: r.depth,
          body: readable ? r.body : null,
          deleted,
          hidden,
          author: r.author
            ? {
                id: r.author.id,
                name: r.author.name,
                avatarUrl: await signedImageUrl(storage, r.author.avatarKey),
              }
            : null,
          mentions: readable
            ? r.mentions.flatMap((userId) => {
                const name = nameOf.get(userId);
                return name ? [{ userId, name }] : [];
              })
            : [],
          reactions: REACTIONS.flatMap((reaction) => {
            const count =
              counts.find((c) => c.postId === r.id && c.reaction === reaction)?._count._all ?? 0;
            const isMine = mineSet.has(`${r.id}:${reaction}`);
            return count > 0 ? [{ reaction, count, mine: isMine }] : [];
          }),
          replyCount: r.replyCount,
          createdAt: r.createdAt.toISOString(),
          editedAt: r.editedAt?.toISOString() ?? null,
          mine: r.authorId === viewer.userId,
        };
      }),
    );
  }

  async function threads(db: Db, rows: ThreadRow[], viewer: Viewer) {
    if (rows.length === 0) return [];
    const openings = await db.post.findMany({
      where: { threadId: { in: rows.map((r) => r.id) }, parentId: null },
      orderBy: { id: 'asc' },
    });
    const openingOf = new Map<string, (typeof openings)[number]>();
    for (const post of openings)
      if (!openingOf.has(post.threadId)) openingOf.set(post.threadId, post);

    return rows.map((t) => {
      const opening = openingOf.get(t.id);
      const readable =
        opening && !opening.deletedAt && (opening.status === 'VISIBLE' || viewer.moderator);
      return {
        id: t.id,
        courseId: t.courseId,
        title: t.title,
        pinned: t.pinned,
        locked: t.locked,
        author: t.author,
        replyCount: Math.max(0, t.postCount - 1),
        lastPostAt: t.lastPostAt.toISOString(),
        createdAt: t.createdAt.toISOString(),
        snippet: readable ? opening.body.replace(/\s+/g, ' ').trim().slice(0, 160) : null,
        mine: t.authorId === viewer.userId,
      };
    });
  }

  return { posts, threads };
}
