import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";

describe("enrollments and progress", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const run = randomUUID().slice(0, 8);
  const emails = {
    a: `a-${run}@example.com`, // owner
    l: `l-${run}@example.com`, // learner who self-enrolls
    m: `m-${run}@example.com`, // learner enrolled by staff
    b: `b-${run}@example.com`, // outsider
  };
  const token = { a: "", l: "", m: "", b: "" };
  const id = { m: "", b: "" };
  let orgA = "";
  let orgB = "";
  let base = "";
  let draftCourseId = "";
  const lessons: string[] = [];

  const call = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    bearer: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { authorization: `Bearer ${bearer}` },
      payload,
    });

  const register = async (email: string) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password: "correct-horse-battery", name: "Test" },
    });
    return res.json() as { accessToken: string; user: { id: string } };
  };

  const setProgress = (bearer: string, lessonId: string, completed: boolean) =>
    call("PUT", `${base}/lessons/${lessonId}/progress`, bearer, { completed });

  beforeAll(async () => {
    app = await buildApp();
    token.a = (await register(emails.a)).accessToken;
    token.l = (await register(emails.l)).accessToken;
    const m = await register(emails.m);
    token.m = m.accessToken;
    id.m = m.user.id;
    const b = await register(emails.b);
    token.b = b.accessToken;
    id.b = b.user.id;

    orgA = (
      await call("POST", "/orgs", token.a, {
        name: "Org A",
        slug: `org-a-${run}`,
      })
    ).json().id;
    orgB = (
      await call("POST", "/orgs", token.b, {
        name: "Org B",
        slug: `org-b-${run}`,
      })
    ).json().id;
    for (const email of [emails.l, emails.m]) {
      await call("POST", `/orgs/${orgA}/members`, token.a, {
        email,
        role: "LEARNER",
      });
    }

    const courseId = (
      await call("POST", `/orgs/${orgA}/courses`, token.a, {
        title: "Progress Course",
        slug: `progress-${run}`,
      })
    ).json().id;
    base = `/orgs/${orgA}/courses/${courseId}`;
    const sectionId = (
      await call("POST", `${base}/sections`, token.a, { title: "S1" })
    ).json().id;
    for (const title of ["L1", "L2"]) {
      const res = await call(
        "POST",
        `${base}/sections/${sectionId}/lessons`,
        token.a,
        {
          type: "TEXT",
          title,
          content: "Hello",
        },
      );
      lessons.push(res.json().id);
    }
    await call("PATCH", `${base}/status`, token.a, { status: "PUBLISHED" });

    draftCourseId = (
      await call("POST", `/orgs/${orgA}/courses`, token.a, {
        title: "Draft Course",
        slug: `draft-${run}`,
      })
    ).json().id;
  });

  afterAll(async () => {
    await app.prisma.organization.deleteMany({
      where: { id: { in: [orgA, orgB] } },
    });
    await app.prisma.user.deleteMany({
      where: { email: { in: Object.values(emails) } },
    });
    await app.close();
  });

  it("keeps lesson content behind enrollment, but not for staff", async () => {
    const locked = await call("GET", `${base}/lessons/${lessons[0]}`, token.l);
    expect(locked.statusCode).toBe(403);
    expect(locked.json().error.code).toBe("NOT_ENROLLED");

    expect(
      (await call("GET", `${base}/lessons/${lessons[0]}`, token.a)).statusCode,
    ).toBe(200);
    expect((await setProgress(token.m, lessons[0]!, true)).statusCode).toBe(403);
  });

  it("enrolls a learner idempotently and only in published courses", async () => {
    const first = await call("POST", `${base}/enroll`, token.l);
    expect(first.statusCode).toBe(201);
    const second = await call("POST", `${base}/enroll`, token.l);
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);

    const draft = await call(
      "POST",
      `/orgs/${orgA}/courses/${draftCourseId}/enroll`,
      token.l,
    );
    expect(draft.statusCode).toBe(404);
  });

  it("unlocks content after enrolling", async () => {
    expect(
      (await call("GET", `${base}/lessons/${lessons[0]}`, token.l)).statusCode,
    ).toBe(200);
    const me = await call("GET", `${base}/enrollments/me`, token.l);
    expect(me.json().progress).toEqual({
      completedLessons: 0,
      totalLessons: 2,
      percent: 0,
    });
  });

  it("tracks progress and completes the course", async () => {
    const half = await setProgress(token.l, lessons[0]!, true);
    expect(half.json().progress.percent).toBe(50);
    expect(half.json().status).toBe("ACTIVE");

    const done = await setProgress(token.l, lessons[1]!, true);
    expect(done.json().status).toBe("COMPLETED");
    expect(done.json().progress.percent).toBe(100);

    const undone = await setProgress(token.l, lessons[1]!, false);
    expect(undone.json().status).toBe("ACTIVE");

    await setProgress(token.l, lessons[1]!, true);
    const me = await call("GET", `${base}/enrollments/me`, token.l);
    expect(me.json().status).toBe("COMPLETED");
    expect(me.json().completedLessonIds).toHaveLength(2);
  });

  it("shows the roster to staff only", async () => {
    expect((await call("GET", `${base}/enrollments`, token.l)).statusCode).toBe(
      403,
    );

    const roster = await call("GET", `${base}/enrollments`, token.a);
    expect(roster.statusCode).toBe(200);
    expect(roster.json().items).toHaveLength(1);
    expect(roster.json().items[0].email).toBe(emails.l);
    expect(roster.json().items[0].progress.percent).toBe(100);
  });

  it("lets staff enroll organization members, and nobody else", async () => {
    expect(
      (await call("POST", `${base}/enrollments`, token.l, { userId: id.m }))
        .statusCode,
    ).toBe(403);

    const ok = await call("POST", `${base}/enrollments`, token.a, {
      userId: id.m,
    });
    expect(ok.statusCode).toBe(201);

    // User B exists but isn't a member of organization A
    const outsider = await call("POST", `${base}/enrollments`, token.a, {
      userId: id.b,
    });
    expect(outsider.statusCode).toBe(404);

    expect(
      (await call("DELETE", `${base}/enrollments/${id.m}`, token.a)).statusCode,
    ).toBe(204);
  });

  it("drops an enrollment but keeps progress for re-enrollment", async () => {
    expect(
      (await call("DELETE", `${base}/enrollments/me`, token.l)).statusCode,
    ).toBe(204);
    expect(
      (await call("GET", `${base}/lessons/${lessons[0]}`, token.l)).statusCode,
    ).toBe(403);
    expect(
      (await call("GET", `${base}/enrollments/me`, token.l)).statusCode,
    ).toBe(404);

    const back = await call("POST", `${base}/enroll`, token.l);
    expect(back.statusCode).toBe(201);
    expect(back.json().status).toBe("COMPLETED");
    expect(back.json().progress.completedLessons).toBe(2);
  });

  it("keeps tenants apart", async () => {
    const res = await call("GET", `${base}/enrollments`, token.b);
    expect(res.statusCode).toBe(404);
  });
});
