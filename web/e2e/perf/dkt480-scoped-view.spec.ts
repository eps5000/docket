/** One project-scoped first Board view, diagnostic only. */
import { expect, test } from '@playwright/test';
import { unlock } from '../fixtures/unlock';

test('project-scoped Work first layout', async ({ browser }) => {
  test.skip(!process.env.DOCKET_E2E_PERF);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    sessionStorage.setItem('docket.scope', 'RCP');
    const ready = () => {
      const w = window as typeof window & { __scopedFirstLayout?: number };
      if (w.__scopedFirstLayout === undefined && document.querySelector('.epic-board .epiccard'))
        w.__scopedFirstLayout = performance.now();
    };
    new MutationObserver(ready).observe(document, { childList: true, subtree: true });
  });
  await unlock(context);
  const page = await context.newPage();
  const response = page.waitForResponse((reply) => new URL(reply.url()).pathname === '/api/work');
  await page.goto('/work');
  await page.waitForFunction(
    () => (window as typeof window & { __scopedFirstLayout?: number }).__scopedFirstLayout !== undefined,
  );
  const ms = await page.evaluate(
    () => (window as typeof window & { __scopedFirstLayout: number }).__scopedFirstLayout,
  );
  const work = await response;
  expect(work.status()).toBe(200);
  expect(new URL(work.url()).searchParams.get('scope')).toBe('RCP');
  console.log(`DKT480_SCOPED_WORK first Board RCP ${Math.round(ms)} ms`);
  await context.close();
});
