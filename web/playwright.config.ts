import { defineConfig, devices } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createLocalIsolation, releaseLocalIsolation } from './e2e/isolation';

const ci = !!process.env.CI;
// CI owns a prestarted container. Local Playwright runs reserve their own
// identities and ports before the config or any test module reads the URL.
if (!ci && process.env.DOCKET_E2E_NO_START !== '1' && !process.env.DOCKET_E2E_ISOLATION) {
  const isolation = await createLocalIsolation(fileURLToPath(new URL('..', import.meta.url)));
  process.once('exit', () => {
    try {
      releaseLocalIsolation(isolation);
    } catch {
      // Teardown reports its own error; process exit must not mask it.
    }
  });
  process.env.DOCKET_E2E_ISOLATION = JSON.stringify(isolation);
  process.env.DOCKET_E2E_PROJECT = isolation.project;
  process.env.DOCKET_E2E_CONTAINER = isolation.container;
  process.env.DOCKET_E2E_VOLUME = isolation.volume;
  process.env.DOCKET_E2E_WORKTREE = isolation.worktreePath;
  process.env.DOCKET_E2E_STARTED_AT = isolation.startedAt;
  process.env.DOCKET_HOST_PORT ??= String(isolation.port);
  process.env.DOCKET_BASE_URL ??= `http://127.0.0.1:${process.env.DOCKET_HOST_PORT}`;
  process.env.DOCKET_KIT_PORT ??= String(isolation.kitPort);
}

const baseURL = process.env.DOCKET_BASE_URL ?? 'http://127.0.0.1:7420';
/** The kit gallery is dev and test builds only, so its spec runs against a Vite dev server. */
const kitPort = Number(process.env.DOCKET_KIT_PORT ?? 5179);
const kitURL = `http://127.0.0.1:${kitPort}`;
/**
 * Decision 32: the default run is local trust. `DOCKET_E2E_PROTECTED=1` runs
 * only the `@protected` specs, against an instance with DOCKET_PROTECTED_MODE=on.
 */
const protectedRun = process.env.DOCKET_E2E_PROTECTED === '1';
/** CI's shards without kit.spec.ts set this to 0, so they don't start the Vite server. */
const kitServer = process.env.DOCKET_E2E_KIT !== '0';
if (kitServer) {
  process.env.DOCKET_E2E_KIT_REQUEST_KEY ??= `req_${randomBytes(24).toString('base64url')}`;
}

/**
 * End-to-end tests run against the container, never a dev server (the
 * `chromium` project). The global setup starts the seeded container if
 * nothing answers at baseURL (see e2e/global-setup.ts); CI starts it
 * explicitly before running.
 *
 * Spec files reset the container's sample seed (fixtures/container.ts), so
 * files sharing a container run one at a time: `workers: 1`. CI gets its
 * parallelism from shards, each a runner with its own container and data
 * (.github/workflows/ci.yml, owner decision 51).
 *
 * The `kit` project runs web/e2e/kit.spec.ts against `vite` (dev mode), the
 * only place `/dev/kit` exists; production images never route it.
 */
export default defineConfig({
  testDir: './e2e',
  ...(!ci && process.env.DOCKET_E2E_PROJECT
    ? { outputDir: `../test-results/${process.env.DOCKET_E2E_PROJECT}` }
    : {}),
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: 1,
  fullyParallel: false,
  reporter: ci ? [['list'], ['html', { open: 'never' }]] : [['list']],
  ...(protectedRun ? { grep: /@protected/ } : { grepInvert: /@protected/ }),
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: /kit\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'], baseURL, viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'kit',
      testMatch: /kit\.spec\.ts$/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: kitURL,
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  ...(kitServer
    ? {
        webServer: {
          command: 'node ./e2e/kit-server.mjs',
          url: `${kitURL}/dev/kit`,
          env: { DOCKET_KIT_PORT: String(kitPort) },
          reuseExistingServer: !ci,
          timeout: 120_000,
          stdout: 'ignore' as const,
          stderr: 'pipe' as const,
        },
      }
    : {}),
});
