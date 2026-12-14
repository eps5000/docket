/** Launch the first Work read before the React bundle starts bootstrap. */
import { readWorkScope } from './lib/workScope';
import { isSettled, readStoredWorkFilter, resolveWorkFilter } from './routes/work/workFilterState';
import { readWorkParams, workQuery, workUrl } from './routes/work/workQuery';

const PARAMS = new Set([
  'layout',
  'epic',
  'label',
  'onboarding',
  'onboarding_change',
  'scope',
  'quick',
  'has',
  'show',
  'type',
  'filter',
]);
const MAX_WAIT_MS = 3_000;

/** The Work page can compare this with its own route, then discard stale work on navigation. */
export interface EarlyWork {
  url: string;
  discard(): void;
}

declare global {
  interface Window {
    __docketEarlyWork?: EarlyWork;
    /** One post-layout ETag check closes the gap before the live stream opens. */
    __docketEarlyWorkNeedsSync?: boolean;
  }
}

export function startEarlyWork(): void {
  if (typeof window === 'undefined' || location.pathname !== '/work') return;
  if (
    document.querySelector<HTMLMetaElement>('meta[name="docket-early-work-auth"]')?.content !==
    'yes'
  )
    return;
  const search = new URLSearchParams(location.search);
  if ([...search.keys()].some((key) => !PARAMS.has(key))) return;
  const params = readWorkParams(search);
  if (params.layout !== 'board' && params.layout !== 'list') return;
  const scope = readWorkScope();
  // The onboarding project is resolved against bootstrap's project list later.
  if (params.onboarding && search.get('scope') && search.get('scope') !== scope) return;
  const settled = isSettled(history.state?.usr) || location.hash !== '';
  const filter = resolveWorkFilter(search, settled, () => readStoredWorkFilter(scope)).filter;
  const url = workUrl(workQuery(scope, params, filter));

  const originalFetch = window.fetch.bind(window);
  const controller = new AbortController();
  let used = false;
  let discarded = false;
  let releaseBootstrap = () => {};
  const bootstrapReady = new Promise<void>((resolve) => {
    releaseBootstrap = resolve;
  });
  const discard = () => {
    if (discarded) return;
    discarded = true;
    window.clearTimeout(timer);
    window.fetch = originalFetch;
    if (!used) controller.abort();
    releaseBootstrap();
    delete window.__docketEarlyWork;
  };
  const early = originalFetch(url, {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
    signal: controller.signal,
  });
  void early.catch(() => {});
  let bodyComplete = false;
  const bodyReady = early
    .then((response) => response.clone().arrayBuffer())
    .then(
      () => {
        bodyComplete = true;
      },
      () => {
        bodyComplete = true;
      },
    );
  void bodyReady.then(() => {
    releaseBootstrap();
    if (used) discard();
  });
  // The deadline releases bootstrap. A handed-off response belongs to fetchWork,
  // so it must never be aborted by the early-entry timer.
  const timer = window.setTimeout(discard, MAX_WAIT_MS);
  window.__docketEarlyWork = { url, discard };
  window.fetch = (input, init) => {
    const requested =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let parsed: URL;
    try {
      parsed = new URL(requested, location.origin);
    } catch {
      return originalFetch(input, init);
    }
    if (
      parsed.origin === location.origin &&
      parsed.pathname === '/api/bootstrap' &&
      !discarded &&
      !bodyComplete
    )
      return bootstrapReady.then(() => originalFetch(input, init));
    if (parsed.origin !== location.origin || parsed.pathname !== '/api/work' || used || discarded)
      return originalFetch(input, init);
    if (location.pathname !== '/work') {
      discard();
      return originalFetch(input, init);
    }
    const same = `${parsed.pathname}${parsed.search}` === url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (!same || method !== 'GET' || headers.has('if-none-match')) {
      discard();
      return originalFetch(input, init);
    }
    used = true;
    window.__docketEarlyWorkNeedsSync = true;
    if (bodyComplete) discard();
    if (init?.signal) {
      if (init.signal.aborted) controller.abort();
      else init.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return early
      .then((response) => response)
      .catch(() => {
        discard();
        return originalFetch(input, init);
      });
  };
}

startEarlyWork();
