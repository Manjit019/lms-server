import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";

describe("attachments", () => {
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
  let base = "";
  let lessonId = "";
  let courseId = "";
  let attachmentId = "";
  const fileBytes = Buffer.from("%PDF-1.4 hello attachments");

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

  const upload = async (
    bearer: string,
    content: Buffer,
    name: string,
    contentType: string,
  ) => {
    const form = new FormData();

    const arrayBuffer = new ArrayBuffer(content.byteLength);
    new Uint8Array(arrayBuffer).set(content);

    form.append("file", new Blob([arrayBuffer], { type: contentType }), name);

    const encoded = new Response(form);

    return app.inject({
      method: "POST",
      url: `/api/v1${base}/lessons/${lessonId}/attachments`,
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": encoded.headers.get("content-type") ?? "",
      },
      payload: Buffer.from(await encoded.arrayBuffer()),
    });
  };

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

    courseId = (
      await call("POST", `/orgs/${orgA}/courses`, token.a, {
        title: "Files Course",
        slug: `files-${run}`,
      })
    ).json().id;
    await call("PATCH", `/orgs/${orgA}/courses/${courseId}/status`, token.a, {
      status: "PUBLISHED",
    });
    base = `/orgs/${orgA}/courses/${courseId}`;

    const sectionId = (
      await call("POST", `${base}/sections`, token.a, { title: "S1" })
    ).json().id;
    lessonId = (
      await call("POST", `${base}/sections/${sectionId}/lessons`, token.a, {
        type: "TEXT",
        title: "Lesson",
        content: "Hello",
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

  it("uploads an attachment and lists it", async () => {
    const res = await upload(
      token.a,
      fileBytes,
      "notes.pdf",
      "application/pdf",
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().fileName).toBe("notes.pdf");
    expect(res.json().sizeBytes).toBe(fileBytes.length);
    attachmentId = res.json().id;

    const list = await call(
      "GET",
      `${base}/lessons/${lessonId}/attachments`,
      token.a,
    );
    expect(list.json()).toHaveLength(1);
  });

  it("rejects disallowed types and oversized files", async () => {
    const html = await upload(
      token.a,
      Buffer.from("<script>"),
      "x.html",
      "text/html",
    );
    expect(html.statusCode).toBe(400);

    const big = await upload(
      token.a,
      Buffer.alloc(1.5 * 1024 * 1024),
      "big.pdf",
      "application/pdf",
    );
    expect(big.statusCode).toBe(413);

    // Neither failed upload left a record behind
    const list = await call(
      "GET",
      `${base}/lessons/${lessonId}/attachments`,
      token.a,
    );
    expect(list.json()).toHaveLength(1);
  });

  it("does not let learners upload", async () => {
    const res = await upload(
      token.l,
      fileBytes,
      "sneaky.pdf",
      "application/pdf",
    );
    expect(res.statusCode).toBe(403);
  });

  let downloadUrl = "";

  it("gives learners a working, forced-download URL", async () => {

    // Attachments are gated behind enrollment too
    const locked = await call('GET', `${base}/attachments/${attachmentId}/download`, token.l);
    expect(locked.statusCode).toBe(403);
    expect((await call('POST', `${base}/enroll`, token.l)).statusCode).toBe(201);

    const res = await call(
      "GET",
      `${base}/attachments/${attachmentId}/download`,
      token.l,
    );
    expect(res.statusCode).toBe(200);
    downloadUrl = res.json().url;

    const file = await fetch(downloadUrl);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(fileBytes)).toBe(true);
    expect(file.headers.get("content-disposition")).toContain("attachment");
    expect(file.headers.get("content-disposition")).toContain("notes.pdf");
    
  });

  it("keeps tenants apart", async () => {
    const res = await call(
      "GET",
      `/orgs/${orgA}/courses/${courseId}/lessons/${lessonId}/attachments`,
      token.b,
    );

    expect(res.statusCode).toBe(404);
  });

  it("deletes the record and the stored object", async () => {
    expect(
      (await call("DELETE", `${base}/attachments/${attachmentId}`, token.l))
        .statusCode,
    ).toBe(403);
    expect(
      (await call("DELETE", `${base}/attachments/${attachmentId}`, token.a))
        .statusCode,
    ).toBe(204);

    const list = await call(
      "GET",
      `${base}/lessons/${lessonId}/attachments`,
      token.a,
    );
    expect(list.json()).toHaveLength(0);

    // The old presigned URL no longer finds anything
    expect((await fetch(downloadUrl)).status).toBe(404);
  });
});
