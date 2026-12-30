import { env } from './env.js';

type Config = {
  jwtSecret: string;
  twoFactorKey: string;
  appUrl: string;
  corsOrigins: string;
  databaseUrl: string;
  databaseAppUrl: string;
  trustProxy: number;
};

const LOOKS_LIKE_A_PLACEHOLDER = /change[-_ ]?me|dev[-_]|example|password|secret123/i;

export function productionProblems(c: Config): string[] {
  const problems: string[] = [];
  if (c.jwtSecret.length < 32 || LOOKS_LIKE_A_PLACEHOLDER.test(c.jwtSecret)) {
    problems.push('JWT_ACCESS_SECRET must be a random value of at least 32 characters');
  }
  if (c.twoFactorKey.length < 32 || LOOKS_LIKE_A_PLACEHOLDER.test(c.twoFactorKey)) {
    problems.push('TWO_FACTOR_KEY must be a random value of at least 32 characters');
  }
  if (!c.appUrl.startsWith('https://')) problems.push('APP_URL must be an https:// address');
  if (/\*|localhost|127\.0\.0\.1/.test(c.corsOrigins)) {
    problems.push('CORS_ORIGINS must list your real frontend origins, never * or localhost');
  }
  if (c.trustProxy < 1) {
    problems.push(
      'TRUST_PROXY must be 1 or more behind the reverse proxy, or rate limits and audit logs see the proxy address',
    );
  }
  return problems;
}

/** Refuses to start in production with unsafe settings */
export function assertProductionConfig() {
  if (env.NODE_ENV !== 'production') return;
  const problems = productionProblems({
    jwtSecret: env.JWT_ACCESS_SECRET,
    twoFactorKey: env.TWO_FACTOR_KEY,
    appUrl: env.APP_URL,
    corsOrigins: String(env.CORS_ORIGINS),
    databaseUrl: env.DATABASE_URL,
    databaseAppUrl: env.DATABASE_APP_URL,
    trustProxy: env.TRUST_PROXY,
  });
  if (problems.length > 0) {
    throw new Error(`Unsafe production configuration:\n- ${problems.join('\n- ')}`);
  }
}
