import { E2E_CONTAINER, STARTED_FLAG, baseURL, isHealthy } from './container';
import { startDisposable, stopDisposable } from './container-register';
import { releaseLocalIsolation, type LocalIsolation } from './isolation';

/**
 * Fixture: make sure a seeded Docket container answers at baseURL.
 *
 * Hosted CI starts its stack before Playwright; global setup creates nothing
 * there. Otherwise it stages one new labelled disposable container, records
 * a host receipt before start when a Docket run is supplied, then waits for
 * health. An existing local service is refused so tests cannot reset the
 * owner's docket or docket-dev service. Set DOCKET_E2E_NO_START=1 to require
 * the CI-owned stack.
 *
 * The sample seed is loaded from Phase 2 (T031) on; until then the variable
 * is passed through and ignored.
 */
export default async function globalSetup(): Promise<void> {
  const isolation = process.env.DOCKET_E2E_ISOLATION
    ? (JSON.parse(process.env.DOCKET_E2E_ISOLATION) as LocalIsolation)
    : null;
  try {
    if (await isHealthy()) {
      // Hosted CI starts and owns its stack before Playwright. A local service on
      // the default port may be the owner's Docket and is never used as a fixture.
      if (process.env.CI && process.env.DOCKET_E2E_NO_START === '1') {
        process.env.DOCKET_E2E_CONTAINER = 'docket';
        return;
      }
      throw new Error(
        'An existing local service answers at the e2e URL; choose a free disposable port',
      );
    }
    if (process.env.DOCKET_E2E_NO_START === '1') {
      throw new Error(`Nothing answers at ${baseURL}/healthz and DOCKET_E2E_NO_START=1`);
    }
    await startDisposable();
    process.env[STARTED_FLAG] = '1';
    process.env.DOCKET_E2E_CONTAINER = E2E_CONTAINER;
    const until = Date.now() + 120_000;
    while (Date.now() < until) {
      if (await isHealthy()) return;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await stopDisposable();
    delete process.env[STARTED_FLAG];
    throw new Error(`Container started but ${baseURL}/healthz fails`);
  } catch (error) {
    if (isolation) releaseLocalIsolation(isolation);
    throw error;
  }
}
