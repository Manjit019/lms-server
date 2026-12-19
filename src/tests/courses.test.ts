import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { withTenant } from "../shared/db/tenant.js";

describe("courses, pagination and tenant isolation", () => {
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

  const call = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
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

  it("lets an owner create a draft course and rejects duplicate slugs", async () => {
    const res = await call("POST", `/orgs/${orgA}/courses`, token.a, {
      title: "Intro to Testing",
      slug: `intro-${run}`,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe("DRAFT");
    courseId = res.json().id;

    const dup = await call("POST", `/orgs/${orgA}/courses`, token.a, {
      title: "Another",
      slug: `intro-${run}`,
    });
    expect(dup.statusCode).toBe(409);
  });

  it("hides drafts from learners and blocks their writes", async () => {
    const list = await call("GET", `/orgs/${orgA}/courses`, token.l);
    expect(list.json().items).toHaveLength(0);
    expect(
      (await call("GET", `/orgs/${orgA}/courses/${courseId}`, token.l))
        .statusCode,
    ).toBe(404);
    const create = await call("POST", `/orgs/${orgA}/courses`, token.l, {
      title: "Nope",
      slug: `nope-${run}`,
    });
    expect(create.statusCode).toBe(403);
  });

  it("publishes a course and makes it visible to learners", async () => {
    const forbidden = await call(
      "PATCH",
      `/orgs/${orgA}/courses/${courseId}/status`,
      token.l,
      {
        status: "PUBLISHED",
      },
    );
    expect(forbidden.statusCode).toBe(403);

    const publish = await call(
      "PATCH",
      `/orgs/${orgA}/courses/${courseId}/status`,
      token.a,
      {
        status: "PUBLISHED",
      },
    );
    expect(publish.statusCode).toBe(200);
    expect(publish.json().publishedAt).not.toBeNull();

    const list = await call("GET", `/orgs/${orgA}/courses`, token.l);
    expect(list.json().items).toHaveLength(1);
  });

  it("paginates with cursors", async () => {
    for (const n of [2, 3, 4]) {
      await call("POST", `/orgs/${orgA}/courses`, token.a, {
        title: `Course ${n}`,
        slug: `course-${n}-${run}`,
      });
    }
    const p1 = await call("GET", `/orgs/${orgA}/courses?limit=2`, token.a);
    expect(p1.json().items).toHaveLength(2);
    expect(p1.json().nextCursor).not.toBeNull();

    const p2 = await call(
      "GET",
      `/orgs/${orgA}/courses?limit=2&cursor=${p1.json().nextCursor}`,
      token.a,
    );
    expect(p2.json().items).toHaveLength(2);
    expect(p2.json().nextCursor).toBeNull();

    const ids = [...p1.json().items, ...p2.json().items].map(
      (c: { id: string }) => c.id,
    );
    expect(new Set(ids).size).toBe(4);
  });

  it("keeps tenants apart at the API level", async () => {
    // Not a member of org A
    expect(
      (await call("GET", `/orgs/${orgA}/courses`, token.b)).statusCode,
    ).toBe(404);
    // Member of org B, but asking for org A's course id
    expect(
      (await call("GET", `/orgs/${orgB}/courses/${courseId}`, token.b))
        .statusCode,
    ).toBe(404);
  });

  it("keeps tenants apart at the database level (row-level security)", async () => {
    // No tenant context set: the database returns nothing at all
    expect(await app.prisma.course.findMany()).toHaveLength(0);

    // Even buggy code can't write a row for another tenant
    await expect(
      withTenant(app.prisma, orgA, (db) =>
        db.course.create({
          data: { orgId: orgB, title: "Sneaky", slug: `sneaky-${run}` },
        }),
      ),
    ).rejects.toThrow();

    // And inside tenant A's context, tenant B's data doesn't exist
    const rows = await withTenant(app.prisma, orgA, (db) =>
      db.course.findMany(),
    );
    expect(rows.every((c) => c.orgId === orgA)).toBe(true);
  });

  it("deletes a course", async () => {
    expect(
      (await call("DELETE", `/orgs/${orgA}/courses/${courseId}`, token.a))
        .statusCode,
    ).toBe(204);
    expect(
      (await call("GET", `/orgs/${orgA}/courses/${courseId}`, token.a))
        .statusCode,
    ).toBe(404);
  });
});
