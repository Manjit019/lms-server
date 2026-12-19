import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { withTenant } from "../shared/db/tenant.js";

type OutlineSection = {
  id: string;
  title: string;
  lessons: { id: string; title: string }[];
};

describe("curriculum", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const run = randomUUID().slice(0, 8);
  const emails = {
    a: `a-${run}@example.com`,
    b: `b-${run}@example.com`,
    l: `l-${run}@example.com`,
  };
  const token = { a: "", b: "", l: "" };
  let orgA = "";
  let orgB = "";
  let courseId = "";
  let base = "";
  const sec: string[] = [];
  let textId = "";
  let videoId = "";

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
    return res.json().accessToken as string;
  };

  const outline = async (bearer = token.a) =>
    (await call("GET", `${base}/outline`, bearer)).json()
      .sections as OutlineSection[];

  beforeAll(async () => {
    app = await buildApp();
    token.a = await register(emails.a);
    token.b = await register(emails.b);
    token.l = await register(emails.l);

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
    await call("POST", `/orgs/${orgA}/members`, token.a, {
      email: emails.l,
      role: "LEARNER",
    });

    courseId = (
      await call("POST", `/orgs/${orgA}/courses`, token.a, {
        title: "Curriculum Course",
        slug: `curriculum-${run}`,
      })
    ).json().id;
    base = `/orgs/${orgA}/courses/${courseId}`;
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

  it("creates sections at the end, in order", async () => {
    for (const title of ["S1", "S2", "S3"]) {
      const res = await call("POST", `${base}/sections`, token.a, { title });
      expect(res.statusCode).toBe(201);
      expect(res.json().position).toBe(sec.length);
      sec.push(res.json().id);
    }
  });

  it("reorders sections and rejects incomplete orderings", async () => {
    const ok = await call("PUT", `${base}/sections/order`, token.a, {
      ids: [sec[2], sec[0], sec[1]],
    });
    expect(ok.statusCode).toBe(204);
    expect((await outline()).map((s) => s.title)).toEqual(["S3", "S1", "S2"]);

    const bad = await call("PUT", `${base}/sections/order`, token.a, {
      ids: [sec[0]],
    });
    expect(bad.statusCode).toBe(400);
  });

  it("creates text and video lessons and validates them", async () => {
    const text = await call(
      "POST",
      `${base}/sections/${sec[0]}/lessons`,
      token.a,
      {
        type: "TEXT",
        title: "Text",
        content: "# Hello",
      },
    );
    expect(text.statusCode).toBe(201);
    textId = text.json().id;

    const video = await call(
      "POST",
      `${base}/sections/${sec[0]}/lessons`,
      token.a,
      {
        type: "VIDEO",
        title: "Video",
        videoUrl: "https://www.youtube.com/watch?v=abc",
        durationSeconds: 120,
      },
    );
    expect(video.statusCode).toBe(201);
    videoId = video.json().id;

    const noUrl = await call(
      "POST",
      `${base}/sections/${sec[0]}/lessons`,
      token.a,
      {
        type: "VIDEO",
        title: "Broken",
      },
    );
    expect(noUrl.statusCode).toBe(400);

    const insecure = await call(
      "POST",
      `${base}/sections/${sec[0]}/lessons`,
      token.a,
      {
        type: "VIDEO",
        title: "Insecure",
        videoUrl: "http://example.com/video",
      },
    );
    expect(insecure.statusCode).toBe(400);
  });

  it("reorders lessons within a section", async () => {
    const res = await call(
      "PUT",
      `${base}/sections/${sec[0]}/lessons/order`,
      token.a,
      {
        ids: [videoId, textId],
      },
    );
    expect(res.statusCode).toBe(204);
    const s1 = (await outline()).find((s) => s.id === sec[0]);
    expect(s1?.lessons.map((l) => l.title)).toEqual(["Video", "Text"]);
  });

  it("moves a lesson to another section", async () => {
    const res = await call("PATCH", `${base}/lessons/${textId}`, token.a, {
      sectionId: sec[1],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().sectionId).toBe(sec[1]);

    const s2 = (await outline()).find((s) => s.id === sec[1]);
    expect(s2?.lessons.map((l) => l.title)).toEqual(["Text"]);
  });

  it("hides drafts from learners and keeps edits for staff", async () => {
    expect((await call("GET", `${base}/outline`, token.l)).statusCode).toBe(
      404,
    );

    await call("PATCH", `/orgs/${orgA}/courses/${courseId}/status`, token.a, {
      status: "PUBLISHED",
    });
    expect((await call("GET", `${base}/outline`, token.l)).statusCode).toBe(
      200,
    );
    expect(
      (await call("GET", `${base}/lessons/${videoId}`, token.l)).statusCode,
    ).toBe(403);

    expect((await call("POST", `${base}/enroll`, token.l)).statusCode).toBe(
      201,
    );
    expect(
      (await call("GET", `${base}/lessons/${videoId}`, token.l)).statusCode,
    ).toBe(200);
    
    const edit = await call("POST", `${base}/sections`, token.l, {
      title: "Nope",
    });
    expect(edit.statusCode).toBe(403);
  });

  it("keeps tenants apart", async () => {
    const res = await call(
      "GET",
      `/orgs/${orgB}/courses/${courseId}/outline`,
      token.b,
    );
    expect(res.statusCode).toBe(404);
  });

  it("blocks cross-tenant references with composite foreign keys", async () => {
    // Tenant B's context, but pointing at tenant A's course: RLS alone would allow
    // this insert, the composite (course_id, org_id) foreign key must refuse it.
    await expect(
      withTenant(app.prisma, orgB, (db) =>
        db.section.create({
          data: { orgId: orgB, courseId, title: "Sneaky", position: 0 },
        }),
      ),
    ).rejects.toThrow();
  });

  it("deletes a section together with its lessons", async () => {
    expect(
      (await call("DELETE", `${base}/sections/${sec[1]}`, token.a)).statusCode,
    ).toBe(204);
    expect((await outline()).some((s) => s.id === sec[1])).toBe(false);
    expect(
      (await call("GET", `${base}/lessons/${textId}`, token.a)).statusCode,
    ).toBe(404);
  });
});
