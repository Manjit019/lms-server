import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { remindCourseGoals } from '../jobs/handlers/remind-course-goals.js';
import { localDay, shiftDay } from '../modules/learning/learning.days.js';
import { withTenant } from '../shared/db/tenant.js';
import { api, registerUser, waitFor, type App } from './helpers.js';

type Goals = {
  weekly: {
    minutesTarget: number | null;
    lessonsTarget: number | null;
    lessons: number;
    lessonsPercent: number | null;
    achieved: boolean;
  } | null;
  courses: { courseId: string; status: string; percent: number; expectedPercent: number }[];
};
type TestCourse = { id: string; lessons: string[] };

const quietLog = { info() {}, warn() {}, error() {} };
const date = (day: string) => new Date(`${day}T00:00:00Z`);

describe('goals and dashboard', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = {
    a: `a-${run}@example.com`, // owner
    l: `l-${run}@example.com`, // enrolled learner
    m: `m-${run}@example.com`, // member who isn't enrolled anywhere
    o: `o-${run}@example.com`, // outsider
  };
  const token = { a: '', l: '', m: '', o: '' };
  const id = { a: '', l: '', m: '', o: '' };
  let orgId = '';
  let weeklyCourse: TestCourse;
  let goalCourse: TestCourse;
  let reminderCourse: TestCourse;
  const today = localDay('UTC');
  const org = () => `/orgs/${orgId}`;
  const courseUrl = (c: TestCourse, path = '') => `${org()}/courses/${c.id}${path}`;
  const goals = async (bearer = token.l) =>
    (await api(app, 'GET', `${org()}/me/goals`, bearer)).json() as Goals;
  const complete = (c: TestCourse, index: number) =>
    api(app, 'PUT', courseUrl(c, `/lessons/${c.lessons[index]}/progress`), token.l, {
      completed: true,
    });
  const setGoal = (c: TestCourse, dueDate: string, bearer = token.l) =>
    api(app, 'PUT', courseUrl(c, '/goal'), bearer, { dueDate });

  const createCourse = async (title: string, lessonCount: number): Promise<TestCourse> => {
    const created = await api(app, 'POST', `${org()}/courses`, token.a, {
      title,
      slug: `${title.toLowerCase().replace(/\W+/g, '-')}-${run}`,
    });
    const course: TestCourse = { id: created.json().id as string, lessons: [] };
    const section = await api(app, 'POST', courseUrl(course, '/sections'), token.a, {
      title: 'S1',
    });
    for (let n = 1; n <= lessonCount; n++) {
      const lesson = await api(
        app,
        'POST',
        courseUrl(course, `/sections/${section.json().id}/lessons`),
        token.a,
        { type: 'TEXT', title: `Lesson ${n}`, content: 'Content' },
      );
      course.lessons.push(lesson.json().id as string);
    }
    await api(app, 'PATCH', courseUrl(course, '/status'), token.a, { status: 'PUBLISHED' });
    expect((await api(app, 'POST', courseUrl(course, '/enroll'), token.l)).statusCode).toBe(201);
    return course;
  };

  beforeAll(async () => {
    app = await buildApp();
    for (const key of Object.keys(emails) as (keyof typeof emails)[]) {
      const user = await registerUser(app, emails[key], key);
      token[key] = user.accessToken;
      id[key] = user.id;
    }
    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    for (const key of ['l', 'm'] as const) {
      await api(app, 'POST', `${org()}/members`, token.a, { email: emails[key], role: 'LEARNER' });
    }
    weeklyCourse = await createCourse('Weekly Course', 4);
    goalCourse = await createCourse('Goal Course', 3);
    reminderCourse = await createCourse('Reminder Course', 3);
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('tracks weekly goals against this week, and clears them', async () => {
    expect(await goals()).toEqual({ weekly: null, courses: [] });
    const weekly = (body: object) => api(app, 'PUT', `${org()}/me/goals/weekly`, token.l, body);

    const set = await weekly({ minutes: 60, lessons: 3 });
    expect(set.statusCode).toBe(200);
    expect(set.json().weekly).toMatchObject({
      minutesTarget: 60,
      lessonsTarget: 3,
      lessons: 0,
      achieved: false,
    });

    await complete(weeklyCourse, 0);
    await complete(weeklyCourse, 1);
    expect((await goals()).weekly).toMatchObject({
      lessons: 2,
      lessonsPercent: 67,
      achieved: false,
    });

    // Lessons target met, but the minutes target isn't: not achieved yet
    await complete(weeklyCourse, 2);
    expect((await goals()).weekly).toMatchObject({
      lessons: 3,
      lessonsPercent: 100,
      achieved: false,
    });

    // Dropping the minutes target leaves only the lessons target, which is met
    expect((await weekly({ minutes: null })).json().weekly).toMatchObject({
      minutesTarget: null,
      lessonsTarget: 3,
      achieved: true,
    });

    expect((await weekly({})).statusCode).toBe(400);
    expect((await weekly({ minutes: 1 })).statusCode).toBe(400);
    expect((await weekly({ lessons: 500 })).statusCode).toBe(400);

    expect((await weekly({ lessons: null })).json().weekly).toBeNull();
  });

  it('validates course goals and requires an enrollment', async () => {
    const notEnrolled = await setGoal(goalCourse, shiftDay(today, 7), token.m);
    expect(notEnrolled.statusCode).toBe(403);
    expect(notEnrolled.json().error.code).toBe('NOT_ENROLLED');

    expect((await setGoal(goalCourse, shiftDay(today, -1))).statusCode).toBe(400);
    expect((await setGoal(goalCourse, shiftDay(today, 800))).statusCode).toBe(400);
    expect((await setGoal(goalCourse, '31/12/2027')).statusCode).toBe(400);
    expect((await setGoal(goalCourse, '2027-02-31')).statusCode).toBe(400);
  });

  it('moves a course goal through on track, behind, missed and achieved', async () => {
    const created = await setGoal(goalCourse, shiftDay(today, 14));
    expect(created.statusCode).toBe(200);
    expect((created.json() as Goals).courses[0]).toMatchObject({
      courseId: goalCourse.id,
      status: 'ON_TRACK',
      percent: 0,
    });

    const move = (startDay: string, dueDate: string) =>
      withTenant(app.prisma, orgId, (db) =>
        db.courseGoal.update({
          where: { courseId_userId: { courseId: goalCourse.id, userId: id.l } },
          data: { startDay: date(startDay), dueDate: date(dueDate) },
        }),
      );
    const current = async () => (await goals()).courses.find((c) => c.courseId === goalCourse.id);

    // A 15 day plan, 10 days in, with nothing done
    await move(shiftDay(today, -10), shiftDay(today, 5));
    expect(await current()).toMatchObject({ status: 'BEHIND', percent: 0, expectedPercent: 67 });

    await move(shiftDay(today, -10), shiftDay(today, -1));
    expect((await current())?.status).toBe('MISSED');

    await move(shiftDay(today, -1), shiftDay(today, 7));
    for (const index of [0, 1, 2]) await complete(goalCourse, index);
    expect((await current())?.status).toBe('ACHIEVED');

    expect((await api(app, 'DELETE', courseUrl(goalCourse, '/goal'), token.l)).statusCode).toBe(
      204,
    );
    expect((await goals()).courses.find((c) => c.courseId === goalCourse.id)).toBeUndefined();

    // A finished course can't get a new goal
    expect((await setGoal(goalCourse, shiftDay(today, 7))).statusCode).toBe(409);
  });

  it('sends one reminder for a goal that is almost due', async () => {
    expect((await setGoal(reminderCourse, shiftDay(today, 1))).statusCode).toBe(200);
    const reminders = () =>
      app.prisma.domainEvent.count({ where: { type: 'goal.course_reminder', orgId } });

    await remindCourseGoals({ prisma: app.prisma, log: quietLog });
    expect(await reminders()).toBe(1);

    const notification = await waitFor(async () => {
      await dispatchPendingEvents({ prisma: app.prisma, redis: app.redis, log: quietLog });
      return app.prisma.notification.findFirst({
        where: { userId: id.l, type: 'goal.course_due' },
      });
    });
    expect(notification.title).toContain('Reminder Course');
    expect(notification.body).toContain('3 lessons');

    // Running the job again doesn't remind twice
    await remindCourseGoals({ prisma: app.prisma, log: quietLog });
    expect(await reminders()).toBe(1);

    // Moving the due date re-arms the reminder
    const rearmed = await withTenant(app.prisma, orgId, async (db) => {
      await setGoal(reminderCourse, shiftDay(today, 2));
      return db.courseGoal.findFirstOrThrow({
        where: { userId: id.l, courseId: reminderCourse.id },
      });
    });
    expect(rearmed.remindedAt).toBeNull();
  });

  it('assembles the personal dashboard', async () => {
    await api(app, 'PUT', courseUrl(weeklyCourse, '/bookmark'), token.l);
    await api(
      app,
      'POST',
      courseUrl(reminderCourse, `/lessons/${reminderCourse.lessons[0]}/view`),
      token.l,
    );

    const res = await api(app, 'GET', `${org()}/me/dashboard`, token.l);
    expect(res.statusCode).toBe(200);
    const dashboard = res.json();

    // Still in progress: the weekly course (3 of 4 lessons) and the reminder course
    const continuing = (dashboard.continueLearning as { courseId: string }[]).map(
      (c) => c.courseId,
    );
    expect(continuing).toContain(reminderCourse.id);
    expect(continuing).toContain(weeklyCourse.id);
    expect(continuing).not.toContain(goalCourse.id); // completed

    expect(dashboard.stats.totals.lessonsCompleted).toBeGreaterThanOrEqual(6);
    expect(dashboard.stats.streak.activeToday).toBe(true);
    expect(dashboard.goals.courses.map((c: { courseId: string }) => c.courseId)).toContain(
      reminderCourse.id,
    );
    expect(dashboard.recent.length).toBeGreaterThan(0);
    expect(dashboard.bookmarks).toEqual({ courses: 1, lessons: 0 });
    expect(Array.isArray(dashboard.recommended)).toBe(true);
    expect(dashboard.unreadNotifications).toBeGreaterThanOrEqual(1);

    // A member who has done nothing gets an empty but valid dashboard
    const quiet = (await api(app, 'GET', `${org()}/me/dashboard`, token.m)).json();
    expect(quiet.continueLearning).toEqual([]);
    expect(quiet.goals).toEqual({ weekly: null, courses: [] });
    expect(quiet.stats.streak).toEqual({ current: 0, longest: 0, activeToday: false });
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', `${org()}/me/dashboard`, token.o)).statusCode).toBe(404);
    expect((await setGoal(weeklyCourse, shiftDay(today, 7), token.o)).statusCode).toBe(404);
  });
});
