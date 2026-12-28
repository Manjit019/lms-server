import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { computeDailyStats } from '../jobs/handlers/compute-daily-stats.js';
import { generateReport } from '../jobs/handlers/generate-report.js';
import { pruneExports } from '../jobs/handlers/prune-exports.js';
import type { MemoryJobs } from '../infra/queue/queues.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { withTenant } from '../shared/db/tenant.js';
import { api, fakeMailer, jobContext, registerUser, waitFor, type App } from './helpers.js';

type Learner = {
  userId: string;
  name: string;
  email: string;
  progressPercent: number;
  avgQuizScore: number | null;
};

const quietLog = { info() {}, warn() {}, error() {} };
const NAMES = ['a', 'i', 'j', 'l', 'm', 'n', 'o'] as const;
type Name = (typeof NAMES)[number];

describe('analytics and exports', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = Object.fromEntries(NAMES.map((n) => [n, `${n}-${run}@example.com`])) as Record<
    Name,
    string
  >;
  const token = {} as Record<Name, string>;
  const id = {} as Record<Name, string>;
  let orgId = '';
  let courseId = '';
  let groupId = '';
  let textLessons: string[] = [];
  let quizLesson = '';
  let exportUrl = '';

  const org = () => `/orgs/${orgId}`;
  const course = () => `${org()}/courses/${courseId}`;
  const learners = async (filter: string, bearer = token.i) =>
    (await api(app, 'GET', `${course()}/analytics/learners?filter=${filter}`, bearer)).json()
      .items as Learner[];
  const names = (list: Learner[]) => list.map((l) => l.name).sort();

  const attemptQuiz = async (bearer: string, wantCorrect: boolean) => {
    const staff = (await api(app, 'GET', `${course()}/lessons/${quizLesson}/quiz`, token.a)).json();
    const question = staff.questions[0] as {
      id: string;
      options: { id: string; isCorrect: boolean }[];
    };
    const choice = question.options.find((o) => o.isCorrect === wantCorrect);
    const start = await api(app, 'POST', `${course()}/lessons/${quizLesson}/quiz/attempts`, bearer);
    return api(
      app,
      'POST',
      `${course()}/lessons/${quizLesson}/quiz/attempts/${start.json().attemptId}/submit`,
      bearer,
      {
        answers: [{ questionId: question.id, optionIds: [choice?.id] }],
      },
    );
  };

  beforeAll(async () => {
    app = await buildApp();
    for (const name of NAMES) {
      const user = await registerUser(app, emails[name], name);
      token[name] = user.accessToken;
      id[name] = user.id;
    }
    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    const roles = {
      i: 'INSTRUCTOR',
      j: 'INSTRUCTOR',
      l: 'LEARNER',
      m: 'LEARNER',
      n: 'LEARNER',
    } as const;
    for (const name of Object.keys(roles) as (keyof typeof roles)[]) {
      await api(app, 'POST', `${org()}/members`, token.a, {
        email: emails[name],
        role: roles[name],
      });
    }

    courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Data Course',
        slug: `data-${run}`,
      })
    ).json().id;
    const section = await api(app, 'POST', `${course()}/sections`, token.a, { title: 'S1' });
    textLessons = [];
    for (const title of ['Welcome', 'Deep dive']) {
      const lesson = await api(
        app,
        'POST',
        `${course()}/sections/${section.json().id}/lessons`,
        token.a,
        {
          type: 'TEXT',
          title,
          content: 'Content',
        },
      );
      textLessons.push(lesson.json().id as string);
    }
    const quiz = await api(
      app,
      'POST',
      `${course()}/sections/${section.json().id}/quizzes`,
      token.a,
      {
        title: 'Final quiz',
        passingPercent: 50,
      },
    );
    quizLesson = quiz.json().lessonId;
    await api(app, 'POST', `${course()}/lessons/${quizLesson}/quiz/questions`, token.a, {
      type: 'SINGLE_CHOICE',
      prompt: 'Pick the right one',
      options: [
        { text: 'Right', isCorrect: true },
        { text: 'Wrong', isCorrect: false },
      ],
    });
    await api(app, 'PATCH', `${course()}/status`, token.a, { status: 'PUBLISHED' });
    await api(app, 'PUT', `${course()}/instructors`, token.a, { userIds: [id.i, id.a] });
    for (const name of ['l', 'm', 'n'] as const)
      await api(app, 'POST', `${course()}/enroll`, token[name]);

    // L finishes everything and passes the quiz; M does one lesson and fails the quiz; N never starts
    const heartbeat = (bearer: string) =>
      api(app, 'PUT', `${course()}/lessons/${textLessons[0]}/position`, bearer, {
        positionSeconds: 10,
        activeSeconds: 30,
      });
    await heartbeat(token.l);
    await heartbeat(token.m);
    for (const lesson of textLessons) {
      await api(app, 'PUT', `${course()}/lessons/${lesson}/progress`, token.l, { completed: true });
    }
    await api(app, 'PUT', `${course()}/lessons/${textLessons[0]}/progress`, token.m, {
      completed: true,
    });
    await attemptQuiz(token.l, true);
    await attemptQuiz(token.m, false);

    groupId = (
      await api(app, 'POST', `${org()}/groups`, token.a, {
        name: 'Sales',
        slug: `sales-${run}`,
        kind: 'DEPARTMENT',
      })
    ).json().id;
    await api(app, 'POST', `${org()}/groups/${groupId}/members`, token.a, {
      userIds: [id.l, id.m],
    });
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('summarizes a course for its instructors, and nobody else', async () => {
    const url = `${course()}/analytics`;
    expect((await api(app, 'GET', url, token.l)).statusCode).toBe(403);
    expect((await api(app, 'GET', url, token.j)).statusCode).toBe(403); // teaches nothing here
    expect((await api(app, 'GET', url, token.o)).statusCode).toBe(404);

    const summary = (await api(app, 'GET', url, token.i)).json();
    expect(summary.stats).toMatchObject({
      lessons: 3,
      enrolled: 3,
      active: 2,
      completed: 1,
      completionRate: 33.3,
      avgProgress: 44.4, // 4 of 9 possible lesson completions
      quizAttempts: 2,
      quizPassRate: 50,
      avgQuizScore: 50,
    });
    expect((await api(app, 'GET', url, token.a)).statusCode).toBe(200); // administrators can too

    const distribution = Object.fromEntries(
      (summary.progressDistribution as { range: string; learners: number }[]).map((b) => [
        b.range,
        b.learners,
      ]),
    );
    expect(distribution).toMatchObject({ '0%': 1, '26-50%': 1, '100%': 1 });

    // Where learners stop: everyone starts, fewer finish
    expect(summary.lessons.map((l: { completions: number }) => l.completions)).toEqual([2, 1, 1]);
  });

  it('lists learners with filters, including those at risk', async () => {
    expect(names(await learners('all'))).toEqual(['l', 'm', 'n']);
    expect(names(await learners('completed'))).toEqual(['l']);
    expect(names(await learners('in_progress'))).toEqual(['m', 'n']);
    expect(names(await learners('at_risk'))).toEqual(['n']); // never started

    const all = await learners('all');
    expect(all.find((l) => l.name === 'l')).toMatchObject({
      progressPercent: 100,
      avgQuizScore: 100,
      email: emails.l,
    });
    expect(all.find((l) => l.name === 'm')).toMatchObject({ avgQuizScore: 0 });
    expect((await api(app, 'GET', `${course()}/analytics/learners`, token.l)).statusCode).toBe(403);

    const page1 = (await api(app, 'GET', `${course()}/analytics/learners?limit=2`, token.i)).json();
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
  });

  it('shows one learner in detail', async () => {
    const detail = (
      await api(app, 'GET', `${course()}/analytics/learners/${id.m}`, token.i)
    ).json();
    expect(detail.learner).toMatchObject({ name: 'm', email: emails.m });
    expect(
      detail.lessons.map((l: { completedAt: string | null }) => l.completedAt !== null),
    ).toEqual([true, false, false]);
    expect(detail.quizAttempts).toMatchObject([
      { quizTitle: 'Final quiz', scorePercent: 0, passed: false },
    ]);

    expect(
      (await api(app, 'GET', `${course()}/analytics/learners/${id.i}`, token.i)).statusCode,
    ).toBe(404); // not a learner here
    expect(
      (await api(app, 'GET', `${course()}/analytics/learners/${id.m}`, token.j)).statusCode,
    ).toBe(403);
  });

  it('breaks quiz results down by question', async () => {
    const quizzes = (await api(app, 'GET', `${course()}/analytics/quizzes`, token.i)).json();
    expect(quizzes).toHaveLength(1);
    expect(quizzes[0]).toMatchObject({
      attempts: 2,
      learners: 2,
      passRate: 50,
      avgScore: 50,
      avgAttemptsToPass: 1,
    });
    expect(quizzes[0].questions[0]).toMatchObject({ answered: 2, correctRate: 50 });
  });

  it('rolls daily numbers up and serves them as trends', async () => {
    await withTenant(app.prisma, orgId, async () => {
      await computeDailyStats({ prisma: app.prisma, log: quietLog }, { days: 3 });
    });
    const today = new Date().toISOString().slice(0, 10);

    const overview = (await api(app, 'GET', `${org()}/analytics/overview?days=30`, token.a)).json();
    const point = overview.trend.find((p: { day: string }) => p.day === today);
    expect(point).toMatchObject({
      enrollments: 3,
      completions: 1,
      lessonsCompleted: 4,
      quizAttempts: 2,
      quizPassed: 1,
      activeLearners: 2,
    });

    const trend = (await api(app, 'GET', `${course()}/analytics?days=30`, token.i)).json().trend;
    expect(trend.find((p: { day: string }) => p.day === today)).toMatchObject({
      enrollments: 3,
      completions: 1,
    });

    // Running it again changes nothing
    await computeDailyStats({ prisma: app.prisma, log: quietLog }, { days: 3 });
    const again = (await api(app, 'GET', `${org()}/analytics/overview?days=30`, token.a)).json();
    expect(again.trend.find((p: { day: string }) => p.day === today).enrollments).toBe(3);
  });

  it('gives administrators the organization view', async () => {
    expect((await api(app, 'GET', `${org()}/analytics/overview`, token.i)).statusCode).toBe(403);
    expect((await api(app, 'GET', `${org()}/analytics/courses`, token.l)).statusCode).toBe(403);

    const overview = (await api(app, 'GET', `${org()}/analytics/overview`, token.a)).json();
    expect(overview.totals).toMatchObject({
      learners: 3,
      courses: 1,
      enrollments: 3,
      completions: 1,
      quizPassRate: 50,
    });
    expect(overview.engagement).toMatchObject({ activeLast7Days: 2, activeLast30Days: 2 });
    expect(overview.engagement.enrolledBuckets).toMatchObject({ active7: 1, never: 1 });
    expect(overview.topCourses[0]).toMatchObject({ title: 'Data Course', enrolled: 3 });

    const table = (await api(app, 'GET', `${org()}/analytics/courses?sort=title`, token.a)).json();
    expect(table).toHaveLength(1);
    expect(table[0]).toMatchObject({ enrolled: 3, completed: 1, active: 2 });
  });

  it('reports on a department', async () => {
    const report = await api(app, 'GET', `${org()}/groups/${groupId}/analytics`, token.a);
    expect(report.statusCode).toBe(200);
    expect(report.json().summary).toMatchObject({
      memberCount: 2,
      enrollments: { active: 1, completed: 1, dropped: 0 },
      lessonsCompleted: 4,
      activeLearners30d: 2,
    });
    const members = report.json().members.items as { name: string; completedCourses: number }[];
    expect(members.map((m) => m.name).sort()).toEqual(['l', 'm']);
    expect(members.find((m) => m.name === 'l')?.completedCourses).toBe(1);

    expect(
      (await api(app, 'GET', `${org()}/groups/${groupId}/analytics`, token.i)).statusCode,
    ).toBe(403);
    expect(
      (await api(app, 'GET', `${org()}/groups/${randomUUID()}/analytics`, token.a)).statusCode,
    ).toBe(404);
  });

  it('shows instructors their own courses and who needs attention', async () => {
    const mine = (await api(app, 'GET', `${org()}/analytics/instructor`, token.i)).json();
    expect(mine.totals).toMatchObject({ courses: 1, enrolled: 3, completed: 1, needAttention: 1 });
    const other = (await api(app, 'GET', `${org()}/analytics/instructor`, token.j)).json();
    expect(other.totals).toMatchObject({ courses: 0, enrolled: 0 });
    expect((await api(app, 'GET', `${org()}/analytics/instructor`, token.l)).statusCode).toBe(403);
  });

  it('shows learners their own quiz history', async () => {
    const mine = (await api(app, 'GET', `${org()}/me/quiz-performance`, token.l)).json();
    expect(mine).toMatchObject([
      {
        quizTitle: 'Final quiz',
        courseTitle: 'Data Course',
        attempts: 1,
        bestScore: 100,
        passed: true,
      },
    ]);
    const failed = (await api(app, 'GET', `${org()}/me/quiz-performance`, token.m)).json();
    expect(failed[0]).toMatchObject({ bestScore: 0, passed: false });
    expect(await (await api(app, 'GET', `${org()}/me/quiz-performance`, token.n)).json()).toEqual(
      [],
    );
  });

  it('exports reports as CSV and PDF through the background job', async () => {
    // A learner with a name that spreadsheets would treat as a formula
    await api(app, 'PATCH', '/users/me', token.m, { name: '=1+1' });

    const request = (bearer: string, body: object) =>
      api(app, 'POST', `${org()}/analytics/exports`, bearer, body);
    expect(
      (await request(token.l, { report: 'course_learners', format: 'csv', courseId })).statusCode,
    ).toBe(403);
    expect(
      (await request(token.j, { report: 'course_learners', format: 'csv', courseId })).statusCode,
    ).toBe(403);
    expect((await request(token.i, { report: 'org_courses', format: 'csv' })).statusCode).toBe(403); // admins only
    expect((await request(token.a, { report: 'course_learners', format: 'csv' })).statusCode).toBe(
      400,
    );

    const created = await request(token.i, { report: 'course_learners', format: 'csv', courseId });
    expect(created.statusCode).toBe(202);
    expect(created.json().status).toBe('PENDING');
    const exportId = created.json().id as string;
    expect((app.jobs as MemoryJobs).calls).toContainEqual({
      name: 'generate-report',
      data: { exportId, orgId },
    });

    // The worker picks it up
    const ctx = { ...jobContext(app, fakeMailer().mailer), storage: app.storage };
    await generateReport(ctx, { exportId, orgId });

    const [ready] = (await api(app, 'GET', `${org()}/analytics/exports`, token.i)).json();
    expect(ready).toMatchObject({ id: exportId, status: 'READY', rowCount: 3, truncated: false });
    expect((await api(app, 'GET', `${org()}/analytics/exports`, token.j)).json()).toEqual([]);

    const download = await api(
      app,
      'GET',
      `${org()}/analytics/exports/${exportId}/download`,
      token.i,
    );
    expect(download.statusCode).toBe(200);
    exportUrl = download.json().url as string;
    const csv = await (await fetch(exportUrl)).text();
    expect(csv.replace(/^\uFEFF/, '')).toMatch(/^Name,Email,Status/);
    expect(csv).toContain("'=1+1"); // neutralized
    expect(csv).toContain(emails.l);

    // Somebody else's export isn't reachable
    expect(
      (await api(app, 'GET', `${org()}/analytics/exports/${exportId}/download`, token.a))
        .statusCode,
    ).toBe(404);

    const notice = await waitFor(async () => {
      await dispatchPendingEvents({ prisma: app.prisma, redis: app.redis, log: quietLog });
      return app.prisma.notification.findFirst({ where: { userId: id.i, type: 'export.ready' } });
    });
    expect(notice.title).toBe('Your report is ready');

    // A PDF of the organization overview, for an administrator
    const pdf = await request(token.a, { report: 'org_courses', format: 'pdf' });
    await generateReport(ctx, { exportId: pdf.json().id, orgId });
    const pdfDownload = await api(
      app,
      'GET',
      `${org()}/analytics/exports/${pdf.json().id}/download`,
      token.a,
    );
    const bytes = Buffer.from(await (await fetch(pdfDownload.json().url as string)).arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF');

    // A group report needs its group
    expect((await request(token.a, { report: 'group_members', format: 'csv' })).statusCode).toBe(
      400,
    );
    expect(
      (await request(token.a, { report: 'group_members', format: 'csv', groupId })).statusCode,
    ).toBe(202);
  });

  it('removes expired exports and their files', async () => {
    await withTenant(app.prisma, orgId, (db) =>
      db.reportExport.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } }),
    );
    expect((await fetch(exportUrl)).status).toBe(200); // still stored until the job runs

    const ctx = { ...jobContext(app, fakeMailer().mailer), storage: app.storage };
    await pruneExports(ctx);

    expect((await api(app, 'GET', `${org()}/analytics/exports`, token.i)).json()).toEqual([]);
    expect((await fetch(exportUrl)).status).toBe(404);
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', `${org()}/analytics/overview`, token.o)).statusCode).toBe(404);
    expect((await api(app, 'GET', `${org()}/me/quiz-performance`, token.o)).statusCode).toBe(404);
  });
});
