/** Temporary hosted trace for the post-layout Work ETag revalidation. */
import { createHash } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Request } from '@playwright/test';
import { unlock } from '../fixtures/unlock';

type ETag = { seq: number; writes: number; external: number; minute: number } | null;
type WorkRecord = {
  request: Request;
  requestEpoch: number;
  responseEpoch?: number;
  status?: number;
  etag?: string | null;
  conditional?: string | null;
  hash?: string | null;
  bytes?: number;
  body?: unknown;
};

function etagParts(raw: string | null | undefined): ETag {
  const fields = raw?.match(/-(\d+)-(\d+)-(\d+)-(\d+)"$/);
  return fields
    ? {
        seq: Number(fields[1]),
        writes: Number(fields[2]),
        external: Number(fields[3]),
        minute: Number(fields[4]),
      }
    : null;
}

function diffPaths(a: unknown, b: unknown, path = '$', out = new Set<string>()): string[] {
  if (out.size >= 20 || Object.is(a, b)) return [...out];
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.add(`${path}.length`);
    for (let i = 0; i < Math.min(a.length, b.length) && out.size < 20; i++)
      diffPaths(a[i], b[i], `${path}[*]`, out);
  } else if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (out.size >= 20) break;
      diffPaths((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`, out);
    }
  } else out.add(path);
  return [...out];
}

async function ownerWrite(context: BrowserContext, suffix: string): Promise<void> {
  const before = await context.request.get('/api/items/PXF-1');
  expect(before.status()).toBe(200);
  const { item } = (await before.json()) as { item: { version: number; title: string } };
  const csrf = (await context.cookies()).find((cookie) => cookie.name.startsWith('docket_csrf'))?.value ?? '';
  const response = await context.request.patch('/api/items/PXF-1', {
    data: { expected_version: item.version, title: `${item.title} (${suffix})` },
    headers: { 'x-docket-csrf': csrf, origin: 'http://127.0.0.1:7420' },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function measure(browser: Browser, label: string, targetPhase: number | null) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await context.addInitScript(() => {
      localStorage.setItem('docket.notifications', 'off');
      const ready = () => {
        const w = window as typeof window & { __traceLayout?: number };
        if (w.__traceLayout === undefined && document.querySelector('.epic-board .epiccard'))
          w.__traceLayout = performance.now();
      };
      new MutationObserver(ready).observe(document, { childList: true, subtree: true });
    });
    await unlock(context);
    await ownerWrite(context, label);
    if (targetPhase !== null) {
      const delay = (targetPhase - (Date.now() % 60_000) + 60_000) % 60_000;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    const page = await context.newPage();
    const records: WorkRecord[] = [];
    const pending: Promise<void>[] = [];
    let streamEpoch: number | null = null;
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/work') records.push({ request, requestEpoch: Date.now() });
      if (path === '/api/stream') streamEpoch = Date.now();
    });
    page.on('response', (response) => {
      if (new URL(response.url()).pathname !== '/api/work') return;
      const record = records.find((entry) => entry.request === response.request());
      if (!record) throw Error('Work response without request');
      record.responseEpoch = Date.now();
      record.status = response.status();
      pending.push(
        (async () => {
          record.conditional = await record.request.headerValue('if-none-match');
          record.etag = await response.headerValue('etag');
          if (response.status() === 200) {
            const body = await response.body();
            record.hash = createHash('sha256').update(body).digest('hex');
            record.bytes = body.length;
            record.body = JSON.parse(body.toString('utf8'));
          }
        })(),
      );
    });
    const navigationEpoch = Date.now();
    await page.goto('/work');
    await page.waitForFunction(
      () => (window as typeof window & { __traceLayout?: number }).__traceLayout !== undefined,
    );
    const layoutEpoch = await page.evaluate(
      () => performance.timeOrigin + (window as typeof window & { __traceLayout: number }).__traceLayout,
    );
    await page.waitForTimeout(2_000);
    await Promise.all(pending);
    const firstFull = records.find((record) => record.status === 200);
    const laterFull = records.filter((record) => record.status === 200).slice(1);
    const rows = records.map((record) => {
      const query = new URL(record.request.url()).searchParams;
      return {
        atMs: record.requestEpoch - navigationEpoch,
        responseMs: (record.responseEpoch ?? 0) - navigationEpoch,
        query: Object.fromEntries(
          ['level', 'layout', 'scope', 'quick', 'filter_target'].map((key) => [key, query.get(key)]),
        ),
        status: record.status,
        conditional: etagParts(record.conditional),
        conditionalMatchesFirst: !!firstFull && record.conditional === firstFull.etag,
        etag: etagParts(record.etag),
        bodySha256: record.hash,
        bodyBytes: record.bytes,
        requestBeforeFirstLayout: record.requestEpoch < layoutEpoch,
      };
    });
    const result = {
      label,
      targetPhase,
      navigationEpoch,
      firstLayoutMs: layoutEpoch - navigationEpoch,
      streamStartMs: streamEpoch === null ? null : streamEpoch - navigationEpoch,
      rows,
      laterBodyDiffPaths: firstFull?.body && laterFull[0]?.body ? diffPaths(firstFull.body, laterFull[0].body) : [],
    };
    console.log(`DKT526_ETAG_TRACE ${JSON.stringify(result)}`);
    expect(records.filter((record) => record.status === 200 && (record.responseEpoch ?? 0) <= layoutEpoch)).toHaveLength(1);
    expect(records.filter((record) => record.requestEpoch > navigationEpoch && record.requestEpoch < layoutEpoch)).toHaveLength(1);
    for (const record of laterFull) expect(record.etag, 'later 200 must have a newer ETag').not.toBe(firstFull?.etag);
    return result;
  } finally {
    await context.close();
  }
}

test('one full Work response before layout, then conditional revalidation', async ({ browser }) => {
  test.skip(!process.env.DOCKET_E2E_PERF);
  test.setTimeout(300_000);
  const plain = await measure(browser, 'plain', null);
  const target = 60_000 - Math.max(250, Math.min(1_200, plain.firstLayoutMs)) - 25;
  let boundary = await measure(browser, 'boundary-1', target);
  if (!boundary.rows.some((row) => row.status === 200 && !row.requestBeforeFirstLayout))
    boundary = await measure(browser, 'boundary-2', target);
  console.log(`DKT526_ETAG_SUMMARY ${JSON.stringify({ plainSecond: plain.rows.slice(1).map((row) => row.status), boundarySecond: boundary.rows.slice(1).map((row) => row.status) })}`);
});
