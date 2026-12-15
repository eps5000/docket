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
import { expect, test, type Page, type Request, type Response } from '@playwright/test';
import { unlock } from './fixtures/unlock';
import { expectAxeClean } from './fixtures';

const BUDGET_MS = 1_000;
const workEtagParts = (etag: string | null) =>
  etag
    ?.match(/-(\d+)-(\d+)-(\d+)-(\d+)"$/)
    ?.slice(1)
    .map(Number) ?? null;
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

  test('Work board and list cold first and post-write layout stays under 1 s at canonical scale', async ({
    browser,
  }) => {
    test.setTimeout(480_000);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      localStorage.setItem('docket.notifications', 'off');
      const timingWindow = window as typeof window & {
        __workLongTasks?: { at: number; ms: number }[];
      };
      timingWindow.__workLongTasks = [];
      new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries())
          timingWindow.__workLongTasks!.push({ at: entry.startTime, ms: entry.duration });
      }).observe({ entryTypes: ['longtask'] });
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
    await expect(warm.getByRole('heading', { name: /^For you now/ })).toBeVisible();
    await warm.close();
    const first = new Map<string, number>();
    // DKT-774: on a loaded runner Node can see a Work response long after the browser has
    // used it. Stall that event once, so the gate must not depend on when Node sees it.
    let stallNodeResponse = true;
    const measure = async (
      path: string,
    ): Promise<{
      ms: number;
      work: { epics: { id: string; title: string }[] };
      timing: {
        navigation: number;
        workStart: number;
        workFirstByte: number;
        workEnd: number;
        workBytes: number;
        scripts: number;
        scriptCount: number;
        fontEnd: number;
        longTasks: { at: number; ms: number }[];
        workResponses: {
          status: number;
          requestBeforeLayout: boolean;
          responseBeforeLayout: boolean;
          conditionalMatchedPrior: boolean;
          queryMatchedFirst: boolean;
          etagParts: number[] | null;
        }[];
      };
    }> => {
      const page = await context.newPage();
      try {
        const records: { request: Request; response?: Response }[] = [];
        page.on('response', (reply) => {
          if (!stallNodeResponse || new URL(reply.url()).pathname !== '/api/work') return;
          stallNodeResponse = false;
          const until = Date.now() + 1_000;
          while (Date.now() < until);
        });
        page.on('request', (request) => {
          if (new URL(request.url()).pathname === '/api/work') records.push({ request });
        });
        page.on('response', (reply) => {
          if (new URL(reply.url()).pathname !== '/api/work') return;
          const record = records.find((entry) => entry.request === reply.request());
          if (record) record.response = reply;
        });
        let responseCount = 0;
        const secondResponse = page.waitForResponse(
          (reply) => {
            if (new URL(reply.url()).pathname !== '/api/work') return false;
            return ++responseCount === 2;
          },
          { timeout: 10_000 },
        );
        const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/work');
        await page.goto(path);
        await page.waitForFunction(
          () =>
            (window as typeof window & { __workFirstLayout?: number }).__workFirstLayout !==
            undefined,
        );
        const timing = await page.evaluate(() => {
          const ms = (window as typeof window & { __workFirstLayout: number }).__workFirstLayout;
          const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
          const work = resources.find((entry) => new URL(entry.name).pathname === '/api/work');
          const scripts = resources.filter((entry) => entry.initiatorType === 'script');
          const fonts = resources.filter((entry) => /\.(woff2?|ttf)(\?|$)/.test(entry.name));
          const navigation = performance.getEntriesByType(
            'navigation',
          )[0] as PerformanceNavigationTiming;
          return {
            ms,
            navigation: navigation.responseEnd,
            workStart: work?.startTime ?? -1,
            workFirstByte: work?.responseStart ?? -1,
            workEnd: work?.responseEnd ?? -1,
            workBytes: work?.decodedBodySize ?? -1,
            scripts: Math.max(0, ...scripts.map((entry) => entry.responseEnd)),
            scriptCount: scripts.length,
            fontEnd: Math.max(0, ...fonts.map((entry) => entry.responseEnd)),
            longTasks:
              (
                window as typeof window & { __workLongTasks?: { at: number; ms: number }[] }
              ).__workLongTasks?.filter((entry) => entry.at < ms) ?? [],
          };
        });
        const reply = await response;
        const layoutEpoch = await page.evaluate(
          () =>
            performance.timeOrigin +
            (window as typeof window & { __workFirstLayout: number }).__workFirstLayout,
        );
        const url = new URL(reply.url());
        expect(url.searchParams.get('level')).toBe('epics');
        expect(url.searchParams.has('first')).toBe(false);
        const work = (await reply.json()) as {
          items: unknown[];
          epics: { id: string; title: string }[];
        };
        expect(work.items).toEqual([]);
        expect(work.epics.length).toBeGreaterThan(0);
        await expectAxeClean(page, `canonical epic ${url.searchParams.get('layout') ?? 'board'}`);
        await secondResponse;
        await page.waitForTimeout(100);
        const completed = records.filter((record) => record.response);
        // DKT-774: when each Work request started and its response ended, on the browser's own
        // clock (resource timing plus timeOrigin), the clock the first layout uses. Node's
        // event times can trail the browser by a second on a loaded runner.
        await page.waitForFunction(
          (count) =>
            performance
              .getEntriesByType('resource')
              .filter((entry) => new URL(entry.name).pathname === '/api/work').length >= count,
          completed.length,
        );
        const browserTimes = await page.evaluate(() =>
          (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .filter((entry) => new URL(entry.name).pathname === '/api/work')
            .sort((x, y) => x.startTime - y.startTime)
            .map((entry) => ({
              url: entry.name,
              requestAt: performance.timeOrigin + entry.startTime,
              responseAt: performance.timeOrigin + entry.responseEnd,
            })),
        );
        expect(browserTimes.slice(0, completed.length).map((time) => time.url)).toEqual(
          completed.map((record) => record.request.url()),
        );
        const timed = completed.map((record, index) => ({
          ...record,
          requestAt: browserTimes[index]!.requestAt,
          responseAt: browserTimes[index]!.responseAt,
        }));
        expect(timed.filter((record) => record.requestAt < layoutEpoch)).toHaveLength(1);
        expect(
          timed.filter(
            (record) => record.response!.status() === 200 && record.responseAt <= layoutEpoch,
          ),
        ).toHaveLength(1);
        let priorEtag: string | null = null;
        const firstQuery = new URL(completed[0]!.request.url()).search;
        const workResponses: {
          status: number;
          requestBeforeLayout: boolean;
          responseBeforeLayout: boolean;
          conditionalMatchedPrior: boolean;
          queryMatchedFirst: boolean;
          etagParts: number[] | null;
        }[] = [];
        for (const record of timed) {
          const conditional = await record.request.headerValue('if-none-match');
          const etag = await record.response!.headerValue('etag');
          expect(etag, 'Work response must have a versioned ETag').not.toBeNull();
          const etagParts = workEtagParts(etag);
          expect(etagParts).not.toBeNull();
          const status = record.response!.status();
          const queryMatchedFirst = new URL(record.request.url()).search === firstQuery;
          expect(queryMatchedFirst, 'post-layout check must revalidate the same Work query').toBe(
            true,
          );
          if (record.requestAt >= layoutEpoch) {
            expect(conditional, 'post-layout Work check must be conditional').toBe(priorEtag);
            if (status === 304) expect(etag).toBe(priorEtag);
            else {
              expect(status).toBe(200);
              const priorParts = workEtagParts(priorEtag);
              expect(
                etagParts!.some((value, index) => value > (priorParts?.[index] ?? Infinity)),
                'later 200 needs a newer Work revision or minute',
              ).toBe(true);
            }
          }
          workResponses.push({
            status,
            requestBeforeLayout: record.requestAt < layoutEpoch,
            responseBeforeLayout: record.responseAt <= layoutEpoch,
            conditionalMatchedPrior: conditional !== null && conditional === priorEtag,
            queryMatchedFirst,
            etagParts,
          });
          priorEtag = etag;
        }
        return { ms: timing.ms, work, timing: { ...timing, workResponses } };
      } finally {
        await page.close();
      }
    };
    for (const { name, path } of [
      { name: 'board', path: '/work' },
      { name: 'list', path: '/work?layout=list' },
    ]) {
      const samples: number[] = [];
      for (let round = 0; round < 7; round++) {
        const result = await measure(path);
        samples.push(result.ms);
        if (round === 0) console.log(`Work ${name} first timing: ${JSON.stringify(result.timing)}`);
      }
      first.set(name, samples[0]!);
      const median = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
      console.log(
        `Work ${name} canonical cold first layout: ${samples.map(Math.round).join(', ')} ms; first margin ${Math.round(BUDGET_MS - samples[0]!)} ms; median margin ${Math.round(BUDGET_MS - median)} ms`,
      );
      expect(median, `${name} cold first layout`).toBeLessThan(BUDGET_MS);
    }
    // One real owner write invalidates the whole-response Work cache. The next
    // visit to each layout must display the changed epic without a warm-up read.
    const before = await context.request.get('/api/items/PXF-1');
    expect(before.status(), await before.text()).toBe(200);
    const epic = (await before.json()) as { item: { version: number; title: string } };
    const title = `${epic.item.title} (Work perf write)`;
    const origin = new URL(
      context.pages()[0]?.url() ?? process.env.DOCKET_BASE_URL ?? 'http://127.0.0.1:7420',
    ).origin;
    const csrf =
      (await context.cookies()).find((cookie) => cookie.name.startsWith('docket_csrf'))?.value ??
      '';
    const write = await context.request.patch('/api/items/PXF-1', {
      data: { expected_version: epic.item.version, title },
      headers: { 'x-docket-csrf': csrf, origin },
    });
    expect(write.status(), await write.text()).toBe(200);
    const postWrite = new Map<string, number>();
    for (const { name, path } of [
      { name: 'board', path: '/work' },
      { name: 'list', path: '/work?layout=list' },
    ]) {
      const result = await measure(path);
      postWrite.set(name, result.ms);
      expect(result.work.epics.find((e) => e.id === 'PXF-1')?.title).toBe(title);
      console.log(
        `Work ${name} first post-write layout: ${Math.round(result.ms)} ms; margin ${Math.round(BUDGET_MS - result.ms)} ms; timing ${JSON.stringify(result.timing)}`,
      );
    }
    for (const name of ['board', 'list']) {
      expect(first.get(name), `${name} first layout`).toBeLessThan(BUDGET_MS);
      expect(postWrite.get(name), `${name} first post-write layout`).toBeLessThan(BUDGET_MS);
    }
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
