import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { App } from './helpers.js';

type Spec = { paths: Record<string, Record<string, { security?: unknown[] }>> };

// Routes that are meant to be reachable without signing in
const PUBLIC = [/\/public\//];

describe('API contract', () => {
  let app: App;
  let spec: Spec;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    spec = app.swagger() as unknown as Spec;
  });
  afterAll(async () => {
    await app.close();
  });

  it('documents the main entry points', () => {
    for (const path of [
      '/api/v1/auth/login',
      '/api/v1/auth/login/2fa',
      '/api/v1/orgs/{orgId}/courses/',
      '/api/v1/orgs/{orgId}/analytics/overview',
      '/api/v1/orgs/{orgId}/live-sessions/{sessionId}/join',
      '/api/v1/orgs/{orgId}/audit-log',
    ]) {
      expect(spec.paths[path], path).toBeDefined();
    }
  });

  it('requires authentication on every organization route that is not explicitly public', () => {
    const open = Object.entries(spec.paths).flatMap(([path, operations]) =>
      path.startsWith('/api/v1/orgs/') && !PUBLIC.some((re) => re.test(path))
        ? Object.entries(operations)
            .filter(([, operation]) => !operation.security?.length)
            .map(([method]) => `${method.toUpperCase()} ${path}`)
        : [],
    );
    // If this lists a route, either add `security: [{ bearerAuth: [] }]` to its schema, or add a pattern to PUBLIC on purpose
    expect(open).toEqual([]);
  });
});
