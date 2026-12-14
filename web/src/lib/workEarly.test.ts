import { readFileSync } from 'node:fs';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { API_ROUTES, ONBOARDING_CHANGES, WORK_LAYOUTS } from '@docket/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildUrl, fetchWork } from './api';
import { startEarlyWork } from '../workEarly';
import { readWorkParams, workQuery, workUrl } from '../routes/work/workQuery';
import { syncEarlyWorkOnOpen } from '../app/useLiveStream';

function browser(
  options: {
    path?: string;
    search?: string;
    scope?: string;
    filters?: unknown;
    authorized?: boolean;
    fetch?: typeof fetch;
  } = {},
) {
  const values = new Map<string, string>();
  if (options.scope) values.set('docket.scope', options.scope);
  const saved = new Map<string, string>();
  if (options.filters) saved.set('docket.workFilters', JSON.stringify(options.filters));
  const location = {
    origin: 'http://127.0.0.1:7420',
    pathname: options.path ?? '/work',
    search: options.search ?? '',
    hash: '',
  };
  const sent: string[] = [];
  const fetcher =
    options.fetch ??
    (async (input: RequestInfo | URL) => {
      sent.push(String(input));
      return new Response('{"layout":"board"}', { status: 200, headers: { etag: '"work-1"' } });
    });
  const window = {
    location,
    fetch: fetcher,
    sessionStorage: { getItem: (key: string) => values.get(key) ?? null },
    localStorage: { getItem: (key: string) => saved.get(key) ?? null },
    setTimeout,
    clearTimeout,
  };
  vi.stubGlobal('window', window);
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', { state: null });
  vi.stubGlobal('document', {
    querySelector: () => ({ content: options.authorized === false ? 'no' : 'yes' }),
  });
  return { window: window as unknown as Window, sent };
}

afterEach(() => {
  if (typeof window !== 'undefined') window.__docketEarlyWork?.discard();
  vi.unstubAllGlobals();
});

describe('cold Work request order', () => {
  it('starts the Work entry before the app bundle can request bootstrap', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    const early = html.indexOf('src="/work-early.js"');
    const app = html.indexOf('src="/src/main.tsx"');
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(app);
  });

  it('requires a server-issued session proof before the early entry runs', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(html).toContain('name="docket-early-work-auth" content="__DOCKET_EARLY_WORK_AUTH__"');
  });

  it('starts Work before the app asks for bootstrap, and hands the response off once', async () => {
    const { window, sent } = browser();
    startEarlyWork();
    const url = window.__docketEarlyWork?.url;
    expect(sent).toEqual([url]);
    sent.push('/api/bootstrap');
    expect(sent[0]).toContain('/api/work?');
    const first = await window.fetch(url!, { headers: { accept: 'application/json' } });
    expect(await first.text()).toBe('{"layout":"board"}');
    expect(sent).toHaveLength(2);
    await vi.waitFor(() => expect(window.__docketEarlyWork).toBeUndefined());
  });

  it('uses the page query for a saved filter and project scope', async () => {
    const { window, sent } = browser({
      search: '?layout=list',
      scope: 'RCP',
      filters: { RCP: { quick: 'blocked', has: ['has_problem'], show: [], types: ['Bug'] } },
    });
    startEarlyWork();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('scope=RCP&layout=list');
    expect(sent[0]).toContain('quick=blocked&has=has_problem&type=Bug');
    await window.fetch(sent[0]!, { headers: { accept: 'application/json' } });
    expect(sent).toHaveLength(1);
  });

  it('passes the early response through fetchWork, then retains normal ETag revalidation', async () => {
    const sent: { url: string; headers: Headers }[] = [];
    const { window } = browser({
      search: '?layout=list',
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        sent.push({ url: String(input), headers });
        return headers.has('if-none-match')
          ? new Response(null, { status: 304 })
          : new Response('{"layout":"list"}', {
              status: 200,
              headers: { etag: '"work-early-1"' },
            });
      }) as typeof fetch,
    });
    vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) =>
      window.fetch(input, init)) as typeof fetch);
    startEarlyWork();
    const q = workQuery('all', readWorkParams(new URLSearchParams('?layout=list')), {
      quick: 'active',
      has: [],
      show: [],
    });
    const first = await fetchWork(q);
    expect(sent).toHaveLength(1);
    expect(await fetchWork(q, first)).toBe(first);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.headers.get('if-none-match')).toBe('"work-early-1"');
  });

  it('drops a mismatched early request and sends the page request normally', async () => {
    let earlySignal: AbortSignal | undefined;
    const sent: string[] = [];
    const { window } = browser({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(String(input));
        if (sent.length === 1) {
          earlySignal = init?.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) =>
            earlySignal?.addEventListener('abort', () => reject(new Error('aborted'))),
          );
        }
        return new Response('{}');
      }) as typeof fetch,
    });
    startEarlyWork();
    await window.fetch(
      '/api/work?level=epics&scope=all&layout=list&filter_target=epics&quick=active',
    );
    expect(sent).toHaveLength(2);
    expect(earlySignal?.aborted).toBe(true);
    expect(window.__docketEarlyWork).toBeUndefined();
  });

  it('lets the Work body finish before bootstrap can block its transfer', async () => {
    const sent: string[] = [];
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const { window } = browser({
      fetch: (async (input: RequestInfo | URL) => {
        sent.push(String(input));
        if (String(input).startsWith('/api/work'))
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                body = controller;
              },
            }),
          );
        return new Response('{}');
      }) as typeof fetch,
    });
    startEarlyWork();
    const work = window.fetch(window.__docketEarlyWork!.url);
    const bootstrap = window.fetch('/api/bootstrap');
    expect(sent).toHaveLength(1);
    body.enqueue(new TextEncoder().encode('{}'));
    body.close();
    await Promise.all([work, bootstrap]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe('/api/bootstrap');
  });

  it('never aborts a handed-off Work body when the early-entry deadline passes', async () => {
    vi.useFakeTimers();
    try {
      let body!: ReadableStreamDefaultController<Uint8Array>;
      let signal: AbortSignal | undefined;
      const sent: string[] = [];
      const { window } = browser({
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          sent.push(String(input));
          if (String(input).startsWith('/api/work')) {
            signal = init?.signal ?? undefined;
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  body = controller;
                },
              }),
            );
          }
          return new Response('{}');
        }) as typeof fetch,
      });
      startEarlyWork();
      const response = await window.fetch(window.__docketEarlyWork!.url);
      const bootstrap = window.fetch('/api/bootstrap');
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(3_001);
      expect(signal?.aborted).toBe(false);
      await bootstrap;
      expect(sent[1]).toBe('/api/bootstrap');
      body.enqueue(new TextEncoder().encode('{}'));
      body.close();
      expect(await response.text()).toBe('{}');
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts an unused early read at the deadline and restores ordinary fetch', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const sent: string[] = [];
      const { window } = browser({
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          sent.push(String(input));
          if (sent.length === 1) {
            signal = init?.signal ?? undefined;
            return new Promise<Response>((_resolve, reject) =>
              signal?.addEventListener('abort', () => reject(new Error('aborted'))),
            );
          }
          return new Response('{}');
        }) as typeof fetch,
      });
      startEarlyWork();
      const url = window.__docketEarlyWork!.url;
      const bootstrap = window.fetch('/api/bootstrap');
      await vi.advanceTimersByTimeAsync(3_001);
      await bootstrap;
      expect(signal?.aborted).toBe(true);
      expect(window.__docketEarlyWork).toBeUndefined();
      await window.fetch(url);
      expect(sent).toEqual([url, '/api/bootstrap', url]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases bootstrap when a used, stalled Work response is discarded on navigation', async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    let signal: AbortSignal | undefined;
    const sent: string[] = [];
    const { window } = browser({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(String(input));
        if (String(input).startsWith('/api/work')) {
          signal = init?.signal ?? undefined;
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                body = controller;
              },
            }),
          );
        }
        return new Response('{}');
      }) as typeof fetch,
    });
    startEarlyWork();
    const response = await window.fetch(window.__docketEarlyWork!.url);
    const bootstrap = window.fetch('/api/bootstrap');
    expect(sent).toHaveLength(1);
    window.__docketEarlyWork!.discard();
    await bootstrap;
    expect(sent).toEqual([window.__docketEarlyWork?.url ?? sent[0], '/api/bootstrap']);
    expect(signal?.aborted).toBe(false);
    body.enqueue(new TextEncoder().encode('{}'));
    body.close();
    expect(await response.text()).toBe('{}');
  });

  it('does not prefetch on another route or without a session proof', () => {
    let page = browser({ path: '/items/RCP-1' });
    startEarlyWork();
    expect(page.sent).toHaveLength(0);
    vi.unstubAllGlobals();
    page = browser({ authorized: false });
    startEarlyWork();
    expect(page.sent).toHaveLength(0);
  });

  it('serializes Work queries exactly like the typed API route', () => {
    expect([...WORK_LAYOUTS]).toEqual(['board', 'list', 'map', 'timeline']);
    expect([...ONBOARDING_CHANGES]).toEqual(['created', 'enriched']);
    for (const search of [
      '',
      '?layout=list&epic=RCP-1&label=urgent',
      '?layout=board&onboarding=on_1&onboarding_change=created',
    ]) {
      const q = workQuery('RCP', readWorkParams(new URLSearchParams(search)), {
        quick: 'blocked',
        has: ['for_you'],
        show: [],
        types: ['Bug'],
      });
      expect(workUrl(q)).toBe(buildUrl(API_ROUTES['work.get'], undefined, q));
    }
  });

  it.each([false, true])(
    'revalidates an early Work result after stream open (intervening write: %s)',
    async (written) => {
      let revision = 1;
      const requests: { etag: string | null; status: number; bodyBytes: number }[] = [];
      const { window } = browser({
        fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
          const etag = new Headers(init?.headers).get('if-none-match');
          const unchanged = etag === `"work-${revision}"`;
          const body = unchanged ? null : JSON.stringify({ title: `Revision ${revision}` });
          const status = unchanged ? 304 : 200;
          requests.push({ etag, status, bodyBytes: body?.length ?? 0 });
          return new Response(body, { status, headers: { etag: `"work-${revision}"` } });
        }) as typeof fetch,
      });
      Object.assign(window, {
        requestAnimationFrame: (callback: FrameRequestCallback) => {
          callback(0);
          return 1;
        },
      });
      vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) =>
        window.fetch(input, init)) as typeof fetch);
      const q = workQuery('all', readWorkParams(new URLSearchParams()), {
        quick: 'active',
        has: [],
        show: [],
      });
      const key = ['docket', 'work', q] as const;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const first = await fetchWork(q);
      client.setQueryData(key, first);
      const observer = new QueryObserver(client, {
        queryKey: key,
        queryFn: () => fetchWork(q, client.getQueryData(key)),
        refetchOnMount: false,
      });
      const unsubscribe = observer.subscribe(() => {});
      try {
        if (written) revision = 2;
        window.__docketEarlyWorkNeedsSync = true;
        syncEarlyWorkOnOpen(client);
        await vi.waitFor(() => expect(requests).toHaveLength(2));
        expect(requests[1]!.etag).toBe('"work-1"');
        expect(requests[1]!.status).toBe(written ? 200 : 304);
        if (written) {
          await vi.waitFor(() =>
            expect(client.getQueryData<{ title: string }>(key)?.title).toBe('Revision 2'),
          );
        } else {
          expect(requests[1]!.bodyBytes).toBe(0);
          expect(client.getQueryData(key)).toBe(first);
        }
        syncEarlyWorkOnOpen(client); // reconnect uses Last-Event-ID; no second gap check.
        expect(requests).toHaveLength(2);
      } finally {
        unsubscribe();
        client.clear();
        delete window.__docketEarlyWorkNeedsSync;
      }
    },
  );
});
