import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Performance check at scale (tasks.md T143; SC-013):
 * `pnpm --filter @docket/server perf`. The owner-view test also runs in CI.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@docket/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['tests/perf/**/*.test.ts'],
    testTimeout: 600_000,
    hookTimeout: 600_000,
    // Print the timing table even when everything passes.
    silent: false,
  },
});
