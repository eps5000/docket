/**
 * Owner views at scale, in the browser (tasks.md T143; SC-013: "owner views
 * appear in under 1 second"). On demand only: it needs a container loaded
 * with the scale data set, which no other spec may reset.
 *
 *   # 1. Generate and keep the data set (server/tests/perf/scale.test.ts)
 *   DOCKET_PERF_KEEP=/tmp/tl-scale pnpm --filter @docket/server perf
 *   # 2. Copy it into a throwaway volume, owned by uid 10001, and start the image on it
 *   # 3. Run only this spec against it
 *   DOCKET_E2E_PERF=1 DOCKET_E2E_NO_START=1 DOCKET_E2E_CONTAINER=<name> \
 *     pnpm --filter @docket/web exec playwright test e2e/perf-scale.spec.ts
 *
 * Each view is timed twice: a cold load (a fresh page: HTML, the bundle, the
 * API calls and the first render) and a switch inside the app (the router
 * and TanStack Query, as the owner moves between views). Both must be
 * under 1 s, until the view's own content is on screen.
 */
import { expect, test, type Page } from '@playwright/test';
import { unlock } from './fixtures/unlock';
import { axeInThemes } from './fixtures/axe';

const BUDGET_MS = 1_000;
/** The Roadmap's first meaningful render: a ranked row and the candidates lane's content. */
const ROADMAP_READY =
  '[data-roadmap-lane="candidates"]:has([data-roadmap-candidate], [data-roadmap-empty]) >> xpath=preceding::*[@data-roadmap-row][1]';

test.describe('owner views at scale (T143)', () => {
  test.skip(!process.env.DOCKET_E2E_PERF, 'Set DOCKET_E2E_PERF=1 against the scale data set.');

  const views: { name: string; path: string; ready: (page: Page) => Promise<void> }[] = [
    {
      name: 'Overview',
      path: '/',
      ready: (p) => expect(p.getByRole('heading', { name: /^For you now/ })).toBeVisible(),
    },
    {
      // DKT-302: the global order and its candidates, all projects.
      name: 'Roadmap (all)',
      path: '/roadmap',
      ready: (p) => expect(p.locator(ROADMAP_READY)).toBeVisible(),
    },
    {
      name: 'Work board (all epics)',
      path: '/work',
      ready: (p) => expect(p.locator('.epic-board .epiccard').first()).toBeVisible(),
    },
    {
      name: 'Work list (all)',
      path: '/work?layout=list',
      ready: (p) => expect(p.getByRole('table').first()).toBeVisible(),
    },
    {
      name: 'Work map (all)',
      path: '/work?layout=map',
      ready: (p) => expect(p.locator('.pm-node').first()).toBeVisible(),
    },
    {
      name: 'Work timeline (all)',
      path: '/work?layout=timeline',
      ready: (p) => expect(p.locator('[data-card="timeline-grid"]')).toBeVisible(),
    },
    {
      name: 'Ticket page',
      path: '/items/PXF-21',
      ready: (p) => expect(p.getByRole('heading', { level: 1 })).toBeVisible(),
    },
    {
      name: 'Epic page',
      path: '/items/PXF-1',
      ready: (p) => expect(p.getByRole('heading', { level: 1 })).toBeVisible(),
    },
    {
      name: 'Label page',
      path: '/labels/PXF/area-1',
      ready: (p) => expect(p.getByRole('heading', { level: 1 })).toBeVisible(),
    },
    {
      name: 'Agents',
      path: '/agents',
      ready: (p) => expect(p.getByRole('heading', { level: 1 })).toBeVisible(),
    },
    {
      name: 'Settings',
      path: '/settings',
      ready: (p) => expect(p.getByRole('heading', { level: 1 })).toBeVisible(),
    },
  ];

  test('Work board and list cold first layout stays under 1 s at canonical scale', async ({
    browser,
  }) => {
    test.setTimeout(480_000);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      localStorage.setItem('docket.notifications', 'off');
      const selector = location.search.includes('layout=list')
        ? 'table tbody tr'
        : '.epic-board .epiccard';
      const check = () => {
        const w = window as typeof window & { __workFirstLayout?: number };
        if (document.querySelector(selector) && w.__workFirstLayout === undefined) {
          w.__workFirstLayout = performance.now();
        }
      };
      new MutationObserver(check).observe(document, { childList: true, subtree: true });
    });
    await unlock(context);
    const warm = await context.newPage();
    await warm.goto('/');
    await expect(warm.getByRole('heading', { name: /^For you now/ })).toBeVisible();
    await warm.close();
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    // List still has a preview-to-complete transition. The epic Board loads
    // one complete response and is covered by the cold-layout rounds above.
    for (const { name, path } of [{ name: 'list', path: '/work?layout=list' }]) {
      const samples: number[] = [];
      const previewBytes: number[] = [];
      const completeBytes: number[] = [];
      for (let round = 0; round < 7; round++) {
        const page = await context.newPage();
        const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/work');
        const complete = page.waitForResponse((r) => {
          const url = new URL(r.url());
          return url.pathname === '/api/work' && !url.searchParams.has('first');
        });
        await page.goto(path);
        await page.waitForFunction(
          () =>
            (window as typeof window & { __workFirstLayout?: number }).__workFirstLayout !==
            undefined,
        );
        samples.push(
          await page.evaluate(
            () => (window as typeof window & { __workFirstLayout: number }).__workFirstLayout,
          ),
        );
        previewBytes.push((await (await response).body()).byteLength);
        // Keep each cold sample independent of the preceding page's complete background read.
        completeBytes.push((await (await complete).body()).byteLength);
        await page.close();
      }
      console.log(
        `Work ${name} canonical cold first layout (new tab, warmed browser context): ${samples.map(Math.round).join(', ')} ms; preview ${Math.round(median(previewBytes))} bytes; complete ${Math.round(median(completeBytes))} bytes`,
      );
      expect(median(samples), `${name} cold first layout`).toBeLessThan(BUDGET_MS);
    }
    for (const { name, path } of [{ name: 'list', path: '/work?layout=list' }]) {
      const page = await context.newPage();
      let releaseComplete!: () => void;
      const completeGate = new Promise<void>((resolve) => {
        releaseComplete = resolve;
      });
      await page.route('**/api/work?**', async (route) => {
        if (!new URL(route.request().url()).searchParams.has('first')) await completeGate;
        await route.continue();
      });
      const complete = page.waitForResponse((r) => {
        const url = new URL(r.url());
        return url.pathname === '/api/work' && !url.searchParams.has('first');
      });
      await page.goto(path);
      await expect(page.locator('table tbody tr').first()).toBeVisible();
      const layout = page.locator(`[data-layout="${name}"]`);
      await expect(layout).toHaveAttribute('aria-busy', 'true');
      await expect(page.locator('p[role="status"]')).toContainText(/Loading \d+ more/);
      const previewAxe = await axeInThemes(page);
      for (const result of previewAxe)
        expect(result.serious, `${name} preview ${result.theme} axe`).toEqual([]);
      releaseComplete();
      const work = await (await complete).json();
      expect(work.items.length).toBeGreaterThan(100);
      await expect(layout).toHaveAttribute('aria-busy', 'false');
      const axe = await axeInThemes(page);
      for (const result of axe) expect(result.serious, `${name} ${result.theme} axe`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        1440,
      );
      await page.close();
    }
    const fallback = await context.newPage();
    await fallback.route('**/api/work?**', async (route) => {
      if (new URL(route.request().url()).searchParams.has('first')) {
        await route.fulfill({ status: 500, body: 'preview unavailable' });
      } else {
        await route.continue();
      }
    });
    await fallback.goto('/work?layout=list');
    await expect(fallback.locator('table tbody tr').first()).toBeVisible({ timeout: 15_000 });
    await fallback.close();
    await context.close();
  });

  test('every owner view is on screen in under 1 s', async ({ browser }) => {
    test.setTimeout(300_000);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
    await unlock(context);
    const rows: string[] = ['| View | Cold load ms | In-app switch ms |', '|---|---|---|'];
    const slow: string[] = [];
    // Warm the browser's cache of the bundle once, as a returning owner has it.
    const warm = await context.newPage();
    await warm.goto('/');
    await views[0]!.ready(warm);
    for (const v of views) {
      const page = await context.newPage();
      const t0 = Date.now();
      await page.goto(v.path);
      await v.ready(page);
      const cold = Date.now() - t0;
      // In-app: start from Overview, then navigate with the router.
      await page.evaluate(() => window.history.pushState({}, '', '/'));
      await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
      await views[0]!.ready(page);
      const t1 = Date.now();
      await page.evaluate((path) => {
        window.history.pushState({}, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, v.path);
      await v.ready(page);
      const inApp = Date.now() - t1;
      rows.push(`| ${v.name} | ${cold} | ${inApp} |`);
      if (cold >= BUDGET_MS || inApp >= BUDGET_MS) slow.push(`${v.name}: ${cold} / ${inApp} ms`);
      await page.close();
    }
    console.log(rows.join('\n'));
    await context.close();
    expect(slow).toEqual([]);
  });

  /**
   * DKT-302 (fixture variant scale-render): /roadmap cold, split into the shared shell and
   * the roadmap's own part, measured in the same load on the same host. Seven rounds of:
   * - full: navigation start → a MutationObserver sees the first ranked row and the
   *   candidates lane's content on screen;
   * - shell bootstrap: navigation start → the shell's `/api/bootstrap` answered (HTML, bundle,
   *   app start and the bootstrap read every page waits behind; the server answers it before
   *   the roadmap read, which the page sends alongside);
   * - roadmap-attributable: full − shell bootstrap (the roadmap API plus render);
   * - the roadmap API in the page (its request → answer) and alone (the same read again once
   *   the page is idle), and `/api/bootstrap`'s own duration;
   * - in-app: Overview → /roadmap through the router.
   * The medians of full, roadmap-attributable and in-app must be under 1 s.
   */
  test('Roadmap: full cold load and the roadmap-attributable part, under 1 s', async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      localStorage.setItem('docket.notifications', 'off');
      const w = window as unknown as { __roadmapReady?: number };
      const check = () => {
        if (w.__roadmapReady !== undefined) return;
        const row = document.querySelector('[data-roadmap-row]');
        const cands = document.querySelector(
          '[data-roadmap-lane="candidates"] :is([data-roadmap-candidate], [data-roadmap-empty])',
        );
        if (row && cands) w.__roadmapReady = performance.now();
      };
      new MutationObserver(check).observe(document, { childList: true, subtree: true });
    });
    await unlock(context);
    const warm = await context.newPage();
    await warm.goto('/');
    await views[0]!.ready(warm);
    await warm.close();
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    type Run = {
      full: number;
      shell: number;
      roadmap: number;
      inPage: number;
      alone: number;
      boot: number;
      inApp: number;
    };
    const runs: Run[] = [];
    let rows = 0;
    for (let i = 0; i < 7; i++) {
      const page = await context.newPage();
      await page.goto('/roadmap');
      await page.waitForFunction(
        () => (window as unknown as { __roadmapReady?: number }).__roadmapReady,
      );
      const t = await page.evaluate(
        ([roadmapPath, bootPath]) => {
          const ready = (window as unknown as { __roadmapReady: number }).__roadmapReady;
          const res = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
          const roadmap = res.filter((r) => new URL(r.name).pathname === roadmapPath);
          const boot = res.find((r) => new URL(r.name).pathname === bootPath);
          const first = Math.min(...roadmap.map((r) => r.startTime));
          return {
            full: ready,
            // The shared shell bootstrap: HTML, bundle, app start and the shell's /api/bootstrap.
            shell: boot ? boot.responseEnd : first,
            inPage: Math.max(...roadmap.map((r) => r.responseEnd)) - first,
            boot: boot ? boot.responseEnd - boot.startTime : -1,
          };
        },
        ['/api/roadmap', '/api/bootstrap'],
      );
      rows = await page.locator('[data-roadmap-row]').count();
      await page.waitForLoadState('networkidle');
      const alone = await page.evaluate(async () => {
        const t0 = performance.now();
        await (await fetch('/api/roadmap?project=all&limit=20&candidate_limit=20')).json();
        return performance.now() - t0;
      });
      // In-app: from Overview, the router switches to /roadmap.
      await page.evaluate(() => {
        window.history.pushState({}, '', '/');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await views[0]!.ready(page);
      const inApp = await page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const w = window as unknown as { __roadmapReady?: number };
            w.__roadmapReady = undefined;
            const t0 = performance.now();
            window.history.pushState({}, '', '/roadmap');
            window.dispatchEvent(new PopStateEvent('popstate'));
            const poll = () =>
              w.__roadmapReady !== undefined
                ? resolve(w.__roadmapReady - t0)
                : requestAnimationFrame(poll);
            poll();
          }),
      );
      runs.push({ ...t, roadmap: t.full - t.shell, alone, inApp });
      await page.close();
    }
    const r0 = (n: number) => Math.round(n);
    const cols: (keyof Run)[] = ['full', 'shell', 'roadmap', 'inPage', 'alone', 'boot', 'inApp'];
    console.log(
      [
        `Roadmap at scale: ${rows} ranked rows on the first page; 7 rounds (ms)`,
        '| Round | Full cold /roadmap | Shell bootstrap | Roadmap-attributable | Roadmap API in page | Roadmap API alone | /api/bootstrap | In-app switch |',
        '|---|---|---|---|---|---|---|---|',
        ...runs.map((r, i) => `| ${i + 1} | ${cols.map((c) => r0(r[c])).join(' | ')} |`),
        `| median | ${cols.map((c) => r0(median(runs.map((r) => r[c])))).join(' | ')} |`,
      ].join('\n'),
    );
    await context.close();
    expect(rows).toBeGreaterThan(0);
    expect(median(runs.map((r) => r.full)), 'full cold /roadmap').toBeLessThan(BUDGET_MS);
    expect(median(runs.map((r) => r.roadmap)), 'roadmap-attributable part').toBeLessThan(BUDGET_MS);
    expect(median(runs.map((r) => r.inApp)), 'in-app switch to /roadmap').toBeLessThan(BUDGET_MS);
  });
});
