import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Test against the shared package's source, not its build output.
    alias: {
      '@docket/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    // The scale check runs on demand only: `pnpm perf` (vitest.perf.config.ts).
    exclude: ['tests/perf/**', '**/node_modules/**'],
    // DKT-737: CI's runner froze for about 5 s at once in every worker (job 152330798059: four
    // tests of 6-7 s in the same seconds), and a test that ran then raced its own 5 s timer.
    // A real hang still fails, after 15 s. Files with their own limit keep it.
    testTimeout: 15_000,
  },
});
