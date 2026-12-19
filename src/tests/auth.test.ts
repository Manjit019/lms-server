import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";


describe("auth", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const email = `test-${randomUUID()}@example.com`;
  const password = "correct-horse-battery";
  let firstRefresh = "";

  const post = (url: string, payload: object) =>
    app.inject({ method: "POST", url: `/api/v1/auth${url}`, payload });

  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.prisma.user.deleteMany({ where: { email } }); 
    await app.close();
  });

  it("registers a user and never exposes the password hash", async () => {
    const res = await post("/register", { email, password, name: "Test User" });
    expect(res.statusCode).toBe(201);
    expect(res.json().user.email).toBe(email);
    expect(res.json().user.passwordHash).toBeUndefined();
  });

  it("rejects a duplicate email", async () => {
    const res = await post("/register", { email, password, name: "Again" });
    expect(res.statusCode).toBe(409);
  });

  it("rejects invalid input with a validation error", async () => {
    const res = await post("/register", {
      email: "nope",
      password: "short",
      name: "",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a wrong password and an unknown email identically", async () => {
    const wrong = await post("/login", { email, password: "wrong-password" });
    const unknown = await post("/login", { email: `x-${email}`, password });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error.message).toBe(unknown.json().error.message);
  });

  it("logs in and reads /me with the access token", async () => {
    const login = await post("/login", { email, password });
    expect(login.statusCode).toBe(200);
    firstRefresh = login.json().refreshToken;

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${login.json().accessToken}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().email).toBe(email);
  });

  it("rejects /me without a token", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/auth/me" });
    expect(res.statusCode).toBe(401);
  });

  it("rotates refresh tokens and revokes the family on reuse", async () => {
    const rotated = await post("/refresh", { refreshToken: firstRefresh });
    expect(rotated.statusCode).toBe(200);
    const secondRefresh = rotated.json().refreshToken;
    expect(secondRefresh).not.toBe(firstRefresh);

    const reuse = await post("/refresh", { refreshToken: firstRefresh });
    expect(reuse.statusCode).toBe(401);

    const afterReuse = await post("/refresh", { refreshToken: secondRefresh });
    expect(afterReuse.statusCode).toBe(401);
  });

  it("invalidates access tokens immediately on logout", async () => {
    const login = await post("/login", { email, password });
    const { accessToken, refreshToken } = login.json();
    const me = () =>
      app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });

    expect((await me()).statusCode).toBe(200);
    expect((await post("/logout", { refreshToken })).statusCode).toBe(204);
    expect((await me()).statusCode).toBe(401);
  });
});
