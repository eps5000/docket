import { expect, test, unlock, useSeededContainer } from './fixtures';

useSeededContainer();

test.beforeEach(async ({ page }) => {
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
});

for (const entry of [
  { name: 'all-project Board', path: '/work', scope: 'all', quick: 'active', layout: 'board' },
  {
    name: 'project List with remembered filter',
    path: '/work?layout=list',
    scope: 'RCP',
    quick: 'blocked',
    layout: 'list',
    saved: true,
  },
  {
    name: 'URL-filtered Board',
    path: '/work?quick=blocked',
    scope: 'all',
    quick: 'blocked',
    layout: 'board',
  },
] as const) {
  test(`${entry.name} hands the page its exact early URL with one full response`, async ({
    page,
  }) => {
    await page.addInitScript(
      ({ scope, saved }) => {
        sessionStorage.setItem('docket.scope', scope);
        if (saved)
          localStorage.setItem(
            'docket.workFilters',
            JSON.stringify({ RCP: { quick: 'blocked', has: [], show: [] } }),
          );
      },
      { scope: entry.scope, saved: 'saved' in entry && entry.saved },
    );
    const reads: { url: URL; status: number }[] = [];
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname === '/api/work') reads.push({ url, status: response.status() });
    });
    await page.goto(entry.path);
    await expect(page.locator(`[data-layout="${entry.layout}"]`)).toBeVisible();
    const primary = (url: URL) =>
      url.searchParams.get('scope') === entry.scope &&
      url.searchParams.get('layout') === entry.layout &&
      url.searchParams.get('quick') === entry.quick &&
      url.searchParams.get('level') === 'epics';
    await expect
      .poll(() => reads.filter((read) => read.status === 304 && primary(read.url)).length)
      .toBe(1);
    const full = reads.filter((read) => read.status === 200);
    expect(full.filter((read) => primary(read.url))).toHaveLength(1);
    expect(full).toHaveLength(entry.quick === 'active' ? 1 : 2);
    expect(reads.filter((read) => read.status === 304 && primary(read.url))).toHaveLength(1);
  });
}

test('a write between the early Work response and stream opening appears promptly', async ({
  page,
}) => {
  let releaseBootstrap!: () => void;
  const held = new Promise<void>((resolve) => (releaseBootstrap = resolve));
  await page.route('**/api/bootstrap', async (route) => {
    await held;
    await route.continue();
  });
  const firstWork = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/work' && response.status() === 200,
  );
  await page.goto('/work');
  const response = await firstWork;
  await response.finished();
  const before = await page.request.get('/api/items/RCP-1');
  expect(before.status()).toBe(200);
  const item = (await before.json()) as { item: { title: string; version: number } };
  const title = `${item.item.title} (stream gap)`;
  const csrf =
    (await page.context().cookies()).find((cookie) => cookie.name.startsWith('docket_csrf'))
      ?.value ?? '';
  const origin = new URL(page.url()).origin;
  const write = await page.request.patch('/api/items/RCP-1', {
    data: { expected_version: item.item.version, title },
    headers: { 'x-docket-csrf': csrf, origin },
  });
  expect(write.status(), await write.text()).toBe(200);
  releaseBootstrap();
  await expect(page.locator('[data-card="epics"]')).toContainText(title, { timeout: 1_000 });
});
