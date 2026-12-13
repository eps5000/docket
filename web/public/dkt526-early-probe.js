// Throwaway DKT-526 timing probe. It runs only on the canonical default Work page.
(() => {
  if (location.pathname !== '/work') return;
  const params = new URLSearchParams(location.search);
  if ([...params.keys()].some((key) => key !== 'layout')) return;
  const layout = params.get('layout') || 'board';
  if (layout !== 'board' && layout !== 'list') return;
  try {
    if (sessionStorage.getItem('docket.scope') && sessionStorage.getItem('docket.scope') !== 'all')
      return;
    const saved = JSON.parse(localStorage.getItem('docket.workFilters') || '{}');
    if (saved && typeof saved === 'object' && saved.all) return;
  } catch {
    return;
  }

  const url = `/api/work?level=epics&scope=all&layout=${layout}&filter_target=epics&quick=active`;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const path = new URL(entry.name).pathname;
      if (path === '/api/bootstrap' || path === '/api/work' || path === '/api/needs-you') {
        console.log(
          'DKT526_RESOURCE',
          JSON.stringify({
            path,
            start: entry.startTime,
            firstByte: entry.responseStart,
            end: entry.responseEnd,
          }),
        );
      }
    }
  }).observe({ type: 'resource', buffered: true });
  const originalFetch = window.fetch.bind(window);
  const started = performance.now();
  const early = originalFetch(url, {
    headers: { accept: 'application/json', 'x-dkt526-probe': 'early' },
    credentials: 'same-origin',
  });
  console.log('DKT526_EARLY', JSON.stringify({ event: 'start', layout, at: started }));
  let used = false;
  window.fetch = (input, init) => {
    const requested = typeof input === 'string' ? input : input instanceof Request ? input.url : '';
    const parsed = new URL(requested, location.origin);
    const same = parsed.origin === location.origin && `${parsed.pathname}${parsed.search}` === url;
    const headers = new Headers(init?.headers);
    if (
      !used &&
      same &&
      (!init?.method || init.method === 'GET') &&
      !headers.has('if-none-match')
    ) {
      used = true;
      console.log('DKT526_EARLY', JSON.stringify({ event: 'used', layout, at: performance.now() }));
      return early.then((response) => response.clone());
    }
    return originalFetch(input, init);
  };
  early.then(
    (response) =>
      console.log(
        'DKT526_EARLY',
        JSON.stringify({
          event: 'response',
          layout,
          at: performance.now(),
          status: response.status,
          serverTiming: response.headers.get('server-timing'),
        }),
      ),
    () =>
      console.log(
        'DKT526_EARLY',
        JSON.stringify({ event: 'error', layout, at: performance.now() }),
      ),
  );
})();
