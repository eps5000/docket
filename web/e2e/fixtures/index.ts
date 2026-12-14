/**
 * The end-to-end harness (tasks.md T062). Import `test` and `expect` from
 * here:
 * - `makeAxeBuilder()` / `expectAxeClean(page)`: WCAG 2.1 AA scans, both
 *   themes by default (fixtures/axe.ts);
 * - `ownerPage`: a page whose context is already unlocked (fixtures/unlock.ts);
 * - `agent`: an MCP client connected to `/mcp` with the official SDK
 *   (fixtures/mcp.ts), closed after the test;
 * - `useSeededContainer()`: reset the sample seed once per test file
 *   (fixtures/container.ts);
 * - notification helpers (fixtures/notifications.ts).
 */
import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import { axeInThemes, seriousViolations, WCAG_TAGS, type AxeSummary, type ThemeName } from './axe';
import { connectAgent, type McpAgent } from './mcp';
import { unlock } from './unlock';

type Fixtures = {
  /** An axe scan of the current page, limited to WCAG 2.1 A and AA rules. */
  makeAxeBuilder: () => AxeBuilder;
  /** A page in an unlocked browser context. */
  ownerPage: Page;
  /** An MCP agent session (name `e2e-agent`). */
  agent: McpAgent;
};

export { needsYouTitle } from './needs-you-count';
export { passNonSuccess } from './route-response';
export const test = base.extend<Fixtures>({
  // The existing Chromium journeys assert the older server's full Needs You
  // ledger. Exercise the supported response-without-owner_actions fallback;
  // kit.spec.ts covers the current routed response and both themes.
  page: async ({ page }, use, testInfo) => {
    if (testInfo.project.name === 'chromium') {
      await page.route('**/api/needs-you**', async (route) => {
        try {
          // DKT-326: the context's request pool can reuse a keep-alive socket just as the
          // server closes it ("socket hang up"); this GET is safe to send once more.
          const response = await route
            .fetch()
            .catch((error) =>
              /ECONNRESET|socket hang up/.test(String(error))
                ? route.fetch()
                : Promise.reject(error),
            );
          if (!response.ok()) return route.fulfill({ response });
          const body = await response.json();
          delete body.owner_actions;
          delete body.handled_by_others;
          const scope = new URL(route.request().url()).searchParams.get('scope');
          if (scope && scope !== 'all') {
            body.for_you_now = body.for_you_now.filter(
              (row: { project: string }) => row.project === scope,
            );
          }
          await route.fulfill({ response, json: body });
        } catch (error) {
          // Navigation or teardown may dispose a background refresh mid-fetch.
          if (
            !/Response has been disposed|Target page, context or browser has been closed|Test ended/.test(
              String(error),
            )
          )
            throw error;
        }
      });
    }
    await use(page);
  },
  makeAxeBuilder: async ({ page }, use) => {
    await use(() => new AxeBuilder({ page }).withTags(WCAG_TAGS));
  },
  ownerPage: async ({ page }, use) => {
    await unlock(page.context());
    await use(page);
  },
  // Playwright needs the destructuring pattern even with no dependencies.
  // eslint-disable-next-line no-empty-pattern
  agent: async ({}, use) => {
    const agent = await connectAgent();
    await use(agent);
    await agent.close();
  },
});

/** Scan in both themes and fail on any serious or critical violation. Logs the summary. */
export async function expectAxeClean(
  page: Page,
  label: string,
  opts: { include?: string; exclude?: string[]; themes?: readonly ThemeName[] } = {},
): Promise<AxeSummary[]> {
  const results = await axeInThemes(page, opts);
  for (const r of results) {
    console.log(
      `axe ${label} [${r.theme}]: ${r.passes} rules passed, ${r.violations} violations, ${r.serious.length} serious or critical`,
    );
  }
  expect(
    results
      .filter((r) => r.serious.length > 0)
      .map((r) => ({ theme: r.theme, serious: r.serious })),
    `axe on ${label}`,
  ).toEqual([]);
  return results;
}

export { expect, seriousViolations };
export { useSeededContainer, resetSeededContainer, ownerKey, agentToken } from './container';
export { unlock, unlockViaUi, lock, PROTECTED } from './unlock';
export { askForm, connectAgent } from './mcp';
export { setTheme, THEMES } from './axe';
export {
  grantNotifications,
  denyNotifications,
  recordNotifications,
  recordedNotifications,
  clickNotification,
} from './notifications';
