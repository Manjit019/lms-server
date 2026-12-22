import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import type { Mail } from "../infra/mail/mailer.js";
import type { MemoryJobs } from "../infra/queue/queues.js";
import type { StorageService } from "../infra/storage/storage.js";
import type { JobContext } from "../jobs/context.js";
import { cleanupTokens } from "../jobs/handlers/cleanup-tokens.js";
import { sendPasswordReset } from "../jobs/handlers/send-password-reset.js";
import { sendVerifyEmail } from "../jobs/handlers/send-verify-email.js";
import { sweepOrphanFiles } from "../jobs/handlers/sweep-orphan-files.js";
import { withTenant } from "../shared/db/tenant.js";

const HOUR = 60 * 60 * 1000;

function fakeStorage(objects: { key: string; lastModified: Date }[] = []) {
  const deleted: string[] = [];
  const storage: StorageService = {
    put: async () => {},
    getDownloadUrl: async () => "http://storage.test/file",
    delete: async (key) => {
      deleted.push(key);
    },
    list: async () => ({ objects, nextToken: undefined }),
    ping: async () => {},
  };
  return { storage, deleted };
}

describe("background jobs", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const run = randomUUID().slice(0, 8);
  const emails = { u: `u-${run}@example.com`, o: `o-${run}@example.com` };
  const sent: Mail[] = [];
  let ctx: JobContext;
  let userId = "";
  let accessToken = "";
  let refreshToken = "";
  const oldPassword = "correct-horse-battery";
  const newPassword = "a-brand-new-password";

  const jobs = () => (app.jobs as MemoryJobs).calls;
  const post = (url: string, payload: object) =>
    app.inject({ method: "POST", url: `/api/v1${url}`, payload });
  const me = (token: string) =>
    app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });
  const tokenFromMail = (mail: Mail | undefined) =>
    decodeURIComponent(
      /token=([A-Za-z0-9_%-]+)/.exec(mail?.text ?? "")?.[1] ?? "",
    );

  beforeAll(async () => {
    app = await buildApp();
    ctx = {
      prisma: app.prisma,
      storage: fakeStorage().storage,
      mailer: { send: async (mail) => void sent.push(mail) },
      log: { info() {}, warn() {}, error() {} },
    };

    const res = await post("/auth/register", {
      email: emails.u,
      password: oldPassword,
      name: "Job Tester",
    });
    userId = res.json().user.id;
    accessToken = res.json().accessToken;
    refreshToken = res.json().refreshToken;
  });

  afterAll(async () => {
    await app.prisma.user.deleteMany({
      where: { email: { in: Object.values(emails) } },
    });
    await app.close();
  });

  it("verifies an email address through the emailed link, once", async () => {
    expect(jobs()).toContainEqual({ name: "verify-email", data: { userId } });
    expect((await me(accessToken)).json().emailVerified).toBe(false);

    await sendVerifyEmail(ctx, { userId });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(emails.u);
    const token = tokenFromMail(sent[0]);

    expect((await post("/auth/verify-email", { token })).statusCode).toBe(204);
    expect((await me(accessToken)).json().emailVerified).toBe(true);
    expect((await post("/auth/verify-email", { token })).statusCode).toBe(400);

    // Already verified: no further email
    await sendVerifyEmail(ctx, { userId });
    expect(sent).toHaveLength(1);
  });

  it("answers forgot-password identically and only emails real accounts", async () => {
    const known = await post("/auth/forgot-password", { email: emails.u });
    const unknown = await post("/auth/forgot-password", { email: emails.o });
    expect(known.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(202);
    expect(known.json()).toEqual(unknown.json());

    await sendPasswordReset(ctx, { email: emails.o });
    expect(sent).toHaveLength(1); // unknown address: nothing sent

    await sendPasswordReset(ctx, { email: emails.u });
    expect(sent).toHaveLength(2);
  });

  it("resets the password and logs out every session immediately", async () => {
    const token = tokenFromMail(sent[1]);

    const weak = await post("/auth/reset-password", {
      token,
      password: "short",
    });
    expect(weak.statusCode).toBe(400);

    expect(
      (await post("/auth/reset-password", { token, password: newPassword }))
        .statusCode,
    ).toBe(204);

    expect(
      (await post("/auth/login", { email: emails.u, password: oldPassword }))
        .statusCode,
    ).toBe(401);
    expect(
      (await post("/auth/login", { email: emails.u, password: newPassword }))
        .statusCode,
    ).toBe(200);

    // The session that existed before the reset is dead, access and refresh token alike
    expect((await me(accessToken)).statusCode).toBe(401);
    expect((await post("/auth/refresh", { refreshToken })).statusCode).toBe(
      401,
    );

    // The link works only once
    expect(
      (await post("/auth/reset-password", { token, password: newPassword }))
        .statusCode,
    ).toBe(400);
  });

  it("cleans up expired tokens and keeps live ones", async () => {
    const past = new Date(Date.now() - 48 * HOUR);
    const future = new Date(Date.now() + 48 * HOUR);
    const hashes = {
      oldEmail: randomUUID(),
      newEmail: randomUUID(),
      oldRefresh: randomUUID(),
    };

    await app.prisma.emailToken.createMany({
      data: [
        {
          userId,
          type: "VERIFY_EMAIL",
          tokenHash: hashes.oldEmail,
          expiresAt: past,
        },
        {
          userId,
          type: "VERIFY_EMAIL",
          tokenHash: hashes.newEmail,
          expiresAt: future,
        },
      ],
    });
    await app.prisma.refreshToken.create({
      data: {
        userId,
        familyId: randomUUID(),
        tokenHash: hashes.oldRefresh,
        expiresAt: past,
      },
    });

    await cleanupTokens(ctx);

    const remaining = await app.prisma.emailToken.findMany({
      where: { tokenHash: { in: [hashes.oldEmail, hashes.newEmail] } },
    });
    expect(remaining.map((t) => t.tokenHash)).toEqual([hashes.newEmail]);
    expect(
      await app.prisma.refreshToken.findUnique({
        where: { tokenHash: hashes.oldRefresh },
      }),
    ).toBeNull();
  });

  it("sweeps orphaned files, but never referenced or fresh ones", async () => {
    // A real organization, course and lesson to hang a real attachment on
    const owner = (
      await post("/auth/register", {
        email: emails.o,
        password: oldPassword,
        name: "Owner",
      })
    ).json().accessToken as string;
    const api = (method: "POST" | "PATCH", url: string, payload: object) =>
      app.inject({
        method,
        url: `/api/v1${url}`,
        headers: { authorization: `Bearer ${owner}` },
        payload,
      });

    const orgId = (
      await api("POST", "/orgs", { name: "Sweep Org", slug: `sweep-${run}` })
    ).json().id;
    const courseId = (
      await api("POST", `/orgs/${orgId}/courses`, {
        title: "Sweep Course",
        slug: `sweep-${run}`,
      })
    ).json().id;
    const base = `/orgs/${orgId}/courses/${courseId}`;
    const sectionId = (
      await api("POST", `${base}/sections`, { title: "S1" })
    ).json().id;
    const lessonId = (
      await api("POST", `${base}/sections/${sectionId}/lessons`, {
        type: "TEXT",
        title: "L1",
        content: "Hello",
      })
    ).json().id;

    const attachmentId = randomUUID();
    const keptKey = `orgs/${orgId}/attachments/${attachmentId}`;
    await withTenant(app.prisma, orgId, (db) =>
      db.attachment.create({
        data: {
          id: attachmentId,
          orgId,
          courseId,
          lessonId,
          storageKey: keptKey,
          fileName: "kept.pdf",
          contentType: "application/pdf",
          sizeBytes: 1,
        },
      }),
    );

    const old = new Date(Date.now() - 48 * HOUR);
    const orphanKey = `orgs/${orgId}/attachments/${randomUUID()}`;
    const ghostKey = `orgs/${randomUUID()}/attachments/${randomUUID()}`; // organization is gone
    const freshKey = `orgs/${orgId}/attachments/${randomUUID()}`;
    const objects = [
      { key: keptKey, lastModified: old }, // referenced: must stay
      { key: orphanKey, lastModified: old }, // unreferenced and old: deleted
      { key: ghostKey, lastModified: old }, // belongs to no organization: deleted
      { key: freshKey, lastModified: new Date() }, // too new, maybe still uploading: stays
      { key: "uploads/not-ours.bin", lastModified: old }, // not our naming pattern: stays
    ];

    const dry = fakeStorage(objects);
    await sweepOrphanFiles({ ...ctx, storage: dry.storage }, { dryRun: true });
    expect(dry.deleted).toEqual([]);

    const real = fakeStorage(objects);
    await sweepOrphanFiles(
      { ...ctx, storage: real.storage },
      { dryRun: false },
    );
    expect(real.deleted.sort()).toEqual([orphanKey, ghostKey].sort());

    await app.prisma.organization.deleteMany({ where: { id: orgId } });
  });
});
