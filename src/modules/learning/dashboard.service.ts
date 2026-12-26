import type { OrgRole } from '../../generated/prisma/client.js';
import type { createDiscoveryService } from '../discovery/discovery.service.js';
import type { createNotificationsService } from '../notifications/notifications.service.js';
import type { createActivityService } from './activity.service.js';
import type { createGoalsService } from './goals.service.js';
import type { createLibraryService } from './library.service.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

export function createDashboardService(deps: {
  activity: ReturnType<typeof createActivityService>;
  goals: ReturnType<typeof createGoalsService>;
  library: ReturnType<typeof createLibraryService>;
  discovery: ReturnType<typeof createDiscoveryService>;
  notifications: ReturnType<typeof createNotificationsService>;
}) {
  const { activity, goals, library, discovery, notifications } = deps;

  return {
    async get(ctx: Ctx) {
      const [continueLearning, stats, goalsView, recent, bookmarks, recommended, unread] =
        await Promise.all([
          activity.continueLearning(ctx, 4),
          activity.stats(ctx),
          goals.getGoals(ctx),
          activity.recent(ctx, 5),
          library.listBookmarks(ctx),
          discovery.recommended(ctx, 4),
          notifications.unreadCount(ctx.userId),
        ]);

      return {
        continueLearning,
        stats,
        goals: goalsView,
        recent,
        bookmarks: { courses: bookmarks.courses.length, lessons: bookmarks.lessons.length },
        recommended,
        unreadNotifications: unread.count,
      };
    },
  };
}
