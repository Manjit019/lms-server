import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";

describe("organizations and RBAC", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const run = randomUUID().slice(0, 8);
  const emailA = `owner-${run}@example.com`;
  const emailB = `member-${run}@example.com`;
  const slug = `acme-${run}`;
  let tokenA = "";
  let tokenB = "";
  let idA = "";
  let idB = "";
  let orgId = "";

  const call = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    token: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { authorization: `Bearer ${token}` },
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

  beforeAll(async () => {
    app = await buildApp();
    const a = await register(emailA);
    const b = await register(emailB);
    tokenA = a.accessToken;
    idA = a.user.id;
    tokenB = b.accessToken;
    idB = b.user.id;
  });

  afterAll(async () => {
    await app.prisma.organization.deleteMany({ where: { slug } });
    await app.prisma.user.deleteMany({
      where: { email: { in: [emailA, emailB] } },
    });
    await app.close();
  });

  it("creates an organization and makes the creator its OWNER", async () => {
    const res = await call("POST", "/orgs", tokenA, {
      name: "Acme Academy",
      slug,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().role).toBe("OWNER");
    orgId = res.json().id;

    const list = await call("GET", "/orgs", tokenA);
    expect(list.json().map((o: { id: string }) => o.id)).toContain(orgId);
  });

  it("rejects a duplicate slug", async () => {
    const res = await call("POST", "/orgs", tokenB, { name: "Copycat", slug });
    expect(res.statusCode).toBe(409);
  });

  it("hides the organization from non-members", async () => {
    const res = await call("GET", `/orgs/${orgId}`, tokenB);
    expect(res.statusCode).toBe(404);
  });

  it("gives a LEARNER member read access but not management rights", async () => {
    const add = await call("POST", `/orgs/${orgId}/members`, tokenA, {
      email: emailB,
      role: "LEARNER",
    });
    expect(add.statusCode).toBe(201);

    expect((await call("GET", `/orgs/${orgId}`, tokenB)).statusCode).toBe(200);
    expect(
      (await call("GET", `/orgs/${orgId}/members`, tokenB)).statusCode,
    ).toBe(403);
    const sneaky = await call("POST", `/orgs/${orgId}/members`, tokenB, {
      email: emailA,
      role: "LEARNER",
    });
    expect(sneaky.statusCode).toBe(403);
  });

  it("stops an ADMIN from granting a role above their own", async () => {
    const promote = await call(
      "PATCH",
      `/orgs/${orgId}/members/${idB}`,
      tokenA,
      {
        role: "ADMIN",
      },
    );
    expect(promote.statusCode).toBe(200);
    expect(promote.json().role).toBe("ADMIN");

    const selfPromote = await call(
      "PATCH",
      `/orgs/${orgId}/members/${idB}`,
      tokenB,
      {
        role: "OWNER",
      },
    );
    expect(selfPromote.statusCode).toBe(403);
  });

  it("protects the last owner", async () => {
    const res = await call("PATCH", `/orgs/${orgId}/members/${idA}`, tokenA, {
      role: "ADMIN",
    });
    expect(res.statusCode).toBe(409);
  });

  it("removes a member and immediately revokes their access", async () => {
    const del = await call("DELETE", `/orgs/${orgId}/members/${idB}`, tokenA);
    expect(del.statusCode).toBe(204);
    expect((await call("GET", `/orgs/${orgId}`, tokenB)).statusCode).toBe(404);
  });
});
