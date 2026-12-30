/* eslint-disable @typescript-eslint/no-explicit-any */
// Usage: pnpm smoke https://api.example.com
const base = (process.argv[2] ?? process.env.SMOKE_BASE_URL ?? '').replace(/\/$/, '');
if (!base) {
  console.error('Usage: pnpm smoke https://api.example.com');
  process.exit(2);
}

const run = Date.now().toString(36);
const PASSWORD = 'Smoke-Test-Passw0rd!x9';
let failures = 0;

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const expectStatus = (res: Response, ...codes: number[]) => {
  if (!codes.includes(res.status))
    throw new Error(`expected ${codes.join(' or ')}, got ${res.status}`);
};

const call = (method: string, path: string, token?: string, body?: object) =>
  fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      ...(body && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

const json = async (res: Response) => (await res.json()) as any;

async function register(name: string) {
  const email = `smoke-${name}-${run}@example.invalid`;
  const res = await call('POST', '/auth/register', undefined, { email, password: PASSWORD, name });
  expectStatus(res, 200, 201);
  const body = await json(res);
  return { email, token: body.accessToken as string, id: body.user.id as string };
}

const state: {
  owner?: Awaited<ReturnType<typeof register>>;
  learner?: Awaited<ReturnType<typeof register>>;
  outsider?: Awaited<ReturnType<typeof register>>;
} = {};
let orgId = '';
let courseId = '';
let lessonId = '';

await step('API is ready (database, Redis and storage reachable)', async () => {
  const res = await fetch(`${base}/health/ready`);
  expectStatus(res, 200);
});

await step('security headers are present', async () => {
  const res = await fetch(`${base}/health/live`);
  const csp = res.headers.get('content-security-policy') ?? '';
  if (!csp.includes("default-src 'none'")) throw new Error('CSP missing or too loose');
  if (res.headers.get('x-content-type-options') !== 'nosniff') throw new Error('nosniff missing');
  if (base.startsWith('https://') && !res.headers.get('strict-transport-security'))
    throw new Error('HSTS missing');
});

await step('internal surfaces are not public (/metrics, /docs)', async () => {
  expectStatus(await fetch(`${base}/metrics`), 404);
  expectStatus(await fetch(`${base}/docs`), 404);
});

await step('plain HTTP redirects to HTTPS', async () => {
  if (!base.startsWith('https://')) return;
  const res = await fetch(base.replace('https://', 'http://'), { redirect: 'manual' });
  expectStatus(res, 301, 302, 307, 308);
});

await step('registration and sign-in work, and a wrong password is refused', async () => {
  state.owner = await register('owner');
  state.learner = await register('learner');
  state.outsider = await register('outsider');
  const ok = await call('POST', '/auth/login', undefined, {
    email: state.owner.email,
    password: PASSWORD,
  });
  expectStatus(ok, 200);
  const bad = await call('POST', '/auth/login', undefined, {
    email: state.owner.email,
    password: 'definitely-wrong-1',
  });
  expectStatus(bad, 401);
});

await step('an organization, a course and its content can be created', async () => {
  const owner = state.owner!.token;
  const org = await call('POST', '/orgs', owner, { name: 'Smoke Org', slug: `smoke-${run}` });
  expectStatus(org, 201);
  orgId = (await json(org)).id;

  const course = await call('POST', `/orgs/${orgId}/courses`, owner, {
    title: 'Smoke Course',
    slug: `smoke-course-${run}`,
  });
  expectStatus(course, 201);
  courseId = (await json(course)).id;

  const section = await call('POST', `/orgs/${orgId}/courses/${courseId}/sections`, owner, {
    title: 'Section',
  });
  expectStatus(section, 201);
  const lesson = await call(
    'POST',
    `/orgs/${orgId}/courses/${courseId}/sections/${(await json(section)).id}/lessons`,
    owner,
    {
      type: 'TEXT',
      title: 'Lesson',
      content: 'Hello',
    },
  );
  expectStatus(lesson, 201);
  lessonId = (await json(lesson)).id;

  expectStatus(
    await call('PATCH', `/orgs/${orgId}/courses/${courseId}/status`, owner, {
      status: 'PUBLISHED',
    }),
    200,
  );
});

await step('a learner can join, enroll, learn and see their dashboard', async () => {
  const { owner, learner } = state;
  expectStatus(
    await call('POST', `/orgs/${orgId}/members`, owner!.token, {
      email: learner!.email,
      role: 'LEARNER',
    }),
    200,
    201,
  );
  expectStatus(
    await call('POST', `/orgs/${orgId}/courses/${courseId}/enroll`, learner!.token),
    200,
    201,
  );
  expectStatus(
    await call(
      'PUT',
      `/orgs/${orgId}/courses/${courseId}/lessons/${lessonId}/progress`,
      learner!.token,
      { completed: true },
    ),
    200,
    204,
  );
  expectStatus(await call('GET', `/orgs/${orgId}/me/dashboard`, learner!.token), 200);
});

await step('administrators get analytics and an audit trail', async () => {
  const owner = state.owner!.token;
  expectStatus(await call('GET', `/orgs/${orgId}/analytics/overview`, owner), 200);
  const log = await call('GET', `/orgs/${orgId}/audit-log`, owner);
  expectStatus(log, 200);
  if ((await json(log)).items.length < 1) throw new Error('audit log is empty');
  expectStatus(await call('GET', `/orgs/${orgId}/audit-log`, state.learner!.token), 403);
});

await step('tenants are isolated: an outsider sees nothing', async () => {
  expectStatus(await call('GET', `/orgs/${orgId}/courses`, state.outsider!.token), 404);
});

if (process.env.SMOKE_STORAGE_URL) {
  await step('storage endpoint answers over TLS', async () => {
    const res = await fetch(process.env.SMOKE_STORAGE_URL as string);
    if (res.status >= 500) throw new Error(`storage returned ${res.status}`);
  });
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
console.log(
  `Left behind: 3 users (smoke-*-${run}@example.invalid) and 1 organization (smoke-${run}).`,
);
process.exit(failures === 0 ? 0 : 1);

export {};
