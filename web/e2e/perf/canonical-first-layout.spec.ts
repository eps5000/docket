/** Canonical Work first layout on a stable 20/5,000/100,000 fixture. */
import { expect, test } from '@playwright/test';
import { unlock } from '../fixtures/unlock';
import { expectAxeClean } from '../fixtures';

const BUDGET_MS = 1_000;
const injectedWorkDelay = Number(process.env.DOCKET_PERF_INJECT_WORK_DELAY_MS ?? 0);
if (!Number.isInteger(injectedWorkDelay) || injectedWorkDelay < 0 || injectedWorkDelay > 1_000)
  throw new Error('DOCKET_PERF_INJECT_WORK_DELAY_MS must be an integer from 0 to 1000');

// The final four ETag fields are event sequence, same-connection writes,
// outside-connection writes and the current minute. The minute can change
// during a run without a data change; the first three must stay fixed.
function workVersion(etag: string | null): string {
  const fields = etag?.match(/-(\d+)-(\d+)-(\d+)-\d+"$/);
  expect(fields, 'Work must expose a versioned ETag').not.toBeNull();
  return fields!.slice(1, 4).join(':');
}

type Timing = {
  layout: number;
  navigation: number;
  workStart: number;
  workTtfb: number;
  workEnd: number;
  scriptEnd: number;
};

test('Work board and list cold first layout stays under 1 s at canonical scale', async ({
  browser,
}) => {
  test.skip(!process.env.DOCKET_E2E_PERF, 'Set DOCKET_E2E_PERF=1 against the scale data set.');
  test.setTimeout(480_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem('docket.notifications', 'off');
    const check = () => {
      const w = window as typeof window & { __workFirstLayout?: number };
      const selector = location.search.includes('layout=list')
        ? '[data-layout="list"] tbody tr'
        : '.epic-board .epiccard';
      if (document.querySelector(selector) && w.__workFirstLayout === undefined) {
        w.__workFirstLayout = performance.now();
      }
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true });
  });
  await unlock(context);
  const warm = await context.newPage();
  await warm.goto('/');
  await expect(warm.getByRole('heading', { name: /^For you now/ }).first()).toBeVisible();
  await warm.close();
  const versions = new Set<string>();
  const distributions: { name: string; samples: number[] }[] = [];
  for (const { name, path } of [
    { name: 'board', path: '/work' },
    { name: 'list', path: '/work?layout=list' },
  ]) {
    const samples: number[] = [];
    const timings: Timing[] = [];
    for (let round = 0; round < 7; round++) {
      const page = await context.newPage();
      if (injectedWorkDelay) {
        await page.route('**/api/work?**', async (route) => {
          await new Promise((resolve) => setTimeout(resolve, injectedWorkDelay));
          await route.continue();
        });
      }
      const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/work');
      await page.goto(path);
      await page.waitForFunction(
        () =>
          (window as typeof window & { __workFirstLayout?: number }).__workFirstLayout !==
          undefined,
      );
      const reply = await response;
      const timing = await page.evaluate(() => {
        const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
        const work = resources.find((entry) => new URL(entry.name).pathname === '/api/work');
        const scripts = resources.filter((entry) => entry.initiatorType === 'script');
        const navigation = performance.getEntriesByType(
          'navigation',
        )[0] as PerformanceNavigationTiming;
        return {
          layout: (window as typeof window & { __workFirstLayout: number }).__workFirstLayout,
          navigation: navigation?.responseEnd ?? -1,
          workStart: work?.startTime ?? -1,
          workTtfb: work ? work.responseStart - work.startTime : -1,
          workEnd: work?.responseEnd ?? -1,
          scriptEnd: Math.max(0, ...scripts.map((entry) => entry.responseEnd)),
        };
      });
      samples.push(timing.layout);
      timings.push(timing);
      const url = new URL(reply.url());
      expect(url.searchParams.get('level')).toBe('epics');
      expect(url.searchParams.has('first')).toBe(false);
      versions.add(workVersion(reply.headers()['etag'] ?? null));
      const work = await reply.json();
      expect(work.items).toEqual([]);
      expect(work.epics.length).toBeGreaterThan(0);
      await expectAxeClean(page, `canonical epic ${name}`);
      await page.close();
    }
    distributions.push({ name, samples });
    console.log(
      `Work ${name} runner timing (ms; navigation/work start/Work TTFB/Work end/script end): ${JSON.stringify(timings.map(({ navigation, workStart, workTtfb, workEnd, scriptEnd }) => [navigation, workStart, workTtfb, workEnd, scriptEnd].map(Math.round)))}`,
    );
  }
  await context.close();
  for (const { name, samples } of distributions) {
    console.log(
      `Work ${name} canonical cold first layout: ${samples.map(Math.round).join(', ')} ms`,
    );
  }
  expect(versions.size, 'canonical fixture must stay unchanged throughout timing').toBe(1);
  for (const { name, samples } of distributions) {
    const median = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
    expect(median, `${name} cold first layout`).toBeLessThan(BUDGET_MS);
  }
});
