import { config } from 'dotenv';
import { defineConfig } from 'vitest/config';

config({ path: '.env.test' });

export default defineConfig({
  test: {
    include: ['src/tests/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**', 'coverage/**'],
    setupFiles: ['src/tests/setup.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    isolate: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**', 'src/server.ts', 'src/worker.ts', 'src/tests/**'],
      reporter: ['text-summary', 'lcov'],
    },
  },
});
