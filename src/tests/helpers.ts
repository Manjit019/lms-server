import type { buildApp } from '../app.js';
import type { Mail } from '../infra/mail/mailer.js';
import type { StorageService } from '../infra/storage/storage.js';
import type { JobContext } from '../jobs/context.js';

export type App = Awaited<ReturnType<typeof buildApp>>;
export const PASSWORD = 'correct-horse-battery';

export async function registerUser(app: App, email: string, name = 'Test User') {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: PASSWORD, name },
  });
  const body = res.json() as {
    accessToken: string;
    refreshToken: string;
    user: { id: string };
  };
  return { id: body.user.id, accessToken: body.accessToken, refreshToken: body.refreshToken };
}

export function login(app: App, email: string, password = PASSWORD, userAgent = 'vitest') {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'user-agent': userAgent },
    payload: { email, password },
  });
}

export function api(
  app: App,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  token: string,
  payload?: object,
) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

// Builds a multipart/form-data body with one "file" field
export async function multipartBody(content: Buffer, filename: string, contentType: string) {
  const form = new FormData();

  const fileContent = new Uint8Array(content);

  form.append('file', new Blob([fileContent], { type: contentType }), filename);

  const encoded = new Response(form);

  return {
    contentType: encoded.headers.get('content-type') ?? '',
    payload: Buffer.from(await encoded.arrayBuffer()),
  };
}

export function fakeMailer() {
  const sent: Mail[] = [];
  return {
    sent,
    mailer: {
      send: async (mail: Mail) => {
        sent.push(mail);
      },
    },
  };
}

export function fakeStorage(): StorageService {
  return {
    put: async () => {},
    getDownloadUrl: async () => 'http://storage.test/file',
    delete: async () => {},
    list: async () => ({ objects: [], nextToken: undefined }),
    ping: async () => {},
    read: async () => Buffer.alloc(0),
  };
}

export function jobContext(app: App, mailer: JobContext['mailer']): JobContext {
  return {
    prisma: app.prisma,
    mailer,
    storage: fakeStorage(),
    log: { info() {}, warn() {}, error() {} },
  };
}

// Polls until `check` returns something truthy (or throws after the timeout)
export async function waitFor<T>(
  check: () => Promise<T | false | undefined | null>,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
