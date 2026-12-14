import { expect, expectAxeClean, setTheme, test, unlock, useSeededContainer } from './fixtures';
import type { EpicHeadline } from '@docket/shared';
import { EPIC_HEADLINE_WORDS } from '../../server/src/domain/headline-words';
import { askForm } from './fixtures/mcp';

useSeededContainer();
const captureDir = process.env.DKT496_CAPTURE_DIR;

test('a known ticket stays a ticket while loading, failing, and missing', async ({ page }) => {
  await unlock(page.context());
  await page.addInitScript(() =>
    sessionStorage.setItem(
      'docket.tabs',
      JSON.stringify({
        tabs: [{ id: 'LAB-61', type: 'Implementation', title: 'Harbor export check' }],
        lastPage: '/',
      }),
    ),
  );
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    let status = 503;
    await page.route('**/api/items/LAB-61*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 450));
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: status === 404 ? 'not_found' : 'unavailable',
            message: 'The requested item is unavailable.',
          },
        }),
      });
    });
    await page.goto('/items/LAB-61');
    await expect(page.getByRole('heading', { name: 'Harbor export check' })).toBeVisible();
    await expect(page.locator('[aria-label="Loading where this epic stands"]')).toHaveCount(0);
    await expect(page.locator('[data-section="epic-header"]')).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText('The requested item is unavailable.');
    await expect(page.getByRole('alert')).not.toContainText('No connection');
    if (captureDir) await page.screenshot({ path: `${captureDir}/ticket-error-${theme}.png` });
    await expectAxeClean(page, `failed ticket ${theme}`, { themes: [theme] });
    status = 404;
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('The requested item is unavailable.');
    await expect(page.getByRole('alert')).not.toContainText('No connection');
    await expect(page.locator('[data-section="epic-header"]')).toHaveCount(0);
    await expectAxeClean(page, `missing ticket ${theme}`, { themes: [theme] });
    await page.unroute('**/api/items/LAB-61*');
  }
});

test('a ticket refresh failure shows its error above old content', async ({ page }) => {
  await unlock(page.context());
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    let fail = false;
    await page.route('**/api/items/STR-6*', async (route) => {
      if (fail)
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'unavailable', message: 'The permit record is unavailable.' },
          }),
        });
      else {
        const response = await route.fetch();
        const body = await response.json();
        body.item.type = 'Implementation';
        body.item.title = 'Harbor permit check';
        await route.fulfill({ response, json: body });
      }
    });
    await page.goto('/items/STR-6?tab=details');
    await expect(page.getByRole('heading', { name: 'Harbor permit check' })).toBeVisible();
    await page.locator('a[href="/work"]').first().click();
    fail = true;
    await page.locator('[data-open-tab="STR-6"] a').click();
    await expect(page.locator('.errstate')).toContainText('The permit record is unavailable.');
    await expect(page.getByRole('heading', { name: 'Harbor permit check' })).toBeVisible();
    await expect(page.locator('[data-section="epic-header"]')).toHaveCount(0);
    if (captureDir)
      await page.screenshot({ path: `${captureDir}/ticket-error-stale-${theme}.png` });
    await expectAxeClean(page, `stale ticket 503 ${theme}`, { themes: [theme] });
    await page.unroute('**/api/items/STR-6*');
  }
});

test('a known epic has one connection strip while loading and after failure', async ({ page }) => {
  await unlock(page.context());
  await page.addInitScript(() =>
    sessionStorage.setItem(
      'docket.tabs',
      JSON.stringify({
        tabs: [{ id: 'LAB-84', type: 'Epic', title: 'Hill inventory' }],
        lastPage: '/',
      }),
    ),
  );
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    let status = 503;
    await page.route('**/api/items/LAB-84*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 450));
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: status === 404 ? 'not_found' : 'unavailable',
            message: 'The inventory record is unavailable.',
          },
        }),
      });
    });
    await page.goto('/items/LAB-84');
    const header = page.locator('[data-section="epic-header"]');
    await expect(
      header.getByRole('status', { name: 'Loading where this epic stands' }),
    ).toBeVisible();
    if (captureDir) await page.screenshot({ path: `${captureDir}/loading-${theme}.png` });
    await expect(header.getByRole('alert')).toContainText('No connection');
    await expect(header.getByRole('alert')).toContainText("Couldn't load this epic.");
    await expect(header.locator('.type.t-epic')).toContainText('Epic');
    const sentenceWeight = await header
      .locator('.epic-headline-sentence')
      .evaluate((element) => Number(getComputedStyle(element).fontWeight));
    expect(sentenceWeight).toBeGreaterThanOrEqual(600);
    await expect(header).not.toContainText('What you see below may be old.');
    await expect(page.locator('.errstate')).toHaveCount(0);
    if (captureDir) await page.screenshot({ path: `${captureDir}/error-empty-${theme}.png` });
    await expectAxeClean(page, `empty epic connection ${theme}`, { themes: [theme] });
    status = 404;
    await page.reload();
    await expect(page.locator('.errstate')).toContainText('The inventory record is unavailable.');
    await expect(header).not.toContainText('No connection');
    await page.unroute('**/api/items/LAB-84*');
  }
});

test('a failed epic refresh distinguishes connection from other errors', async ({ page }) => {
  await unlock(page.context());
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    for (const failureStatus of [503, 500]) {
      let fail = false;
      await page.route('**/api/items/STR-6*', async (route) => {
        if (fail)
          await route.fulfill({
            status: failureStatus,
            contentType: 'application/json',
            body: JSON.stringify({
              error: { code: 'unavailable', message: 'The record is unavailable.' },
            }),
          });
        else {
          const response = await route.fetch();
          const body = await response.json();
          body.item.title = 'Ridge transfer plan';
          await route.fulfill({ response, json: body });
        }
      });
      await page.goto('/items/STR-6?tab=details');
      await expect(page.getByRole('heading', { name: 'Ridge transfer plan' })).toBeVisible();
      await page.locator('a[href="/work"]').first().click();
      fail = true;
      await page.locator('[data-open-tab="STR-6"] a').click();
      const header = page.locator('[data-section="epic-header"]');
      await expect(header).toContainText('Ridge transfer plan');
      if (failureStatus === 503) {
        await expect(header.getByRole('alert')).toContainText('What you see below may be old.');
        await expect(page.locator('.errstate')).toHaveCount(0);
        if (captureDir) await page.screenshot({ path: `${captureDir}/error-stale-${theme}.png` });
      } else {
        await expect(page.locator('.errstate')).toContainText('The record is unavailable.');
        await expect(header.getByRole('alert')).toHaveCount(0);
        if (captureDir)
          await page.screenshot({ path: `${captureDir}/epic-error-500-${theme}.png` });
      }
      await expectAxeClean(page, `stale epic ${failureStatus} ${theme}`, { themes: [theme] });
      await page.unroute('**/api/items/STR-6*');
    }
  }
});

test('an epic shows the server headline and its action in place of repeated status facts', async ({
  page,
}) => {
  await unlock(page.context());
  let current: EpicHeadline = {
    state: 'gf215',
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: "Can't start: STR-19 needs your answer for the northern launch.",
    detail: 'One answer will also clear STR-28.',
    action: { label: 'Answer on STR-19', href: '/items/STR-19', primary: true },
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  };
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.item.title = 'Northern launch';
    body.headline = current;
    await route.fulfill({ response, json: body });
  });

  await page.goto('/items/STR-6');
  const header = page.locator('[data-section="epic-header"]');
  await expect(header).toContainText('Northern launch');
  await expect(header.locator('[data-epic-headline]')).toContainText(current.text);
  await expect(header.getByRole('link', { name: 'Answer on STR-19' })).toHaveAttribute(
    'href',
    '/items/STR-19',
  );
  await expect(header).not.toContainText('Open blockers:');
  await expect(header).not.toContainText('next:');

  current = {
    state: 'building',
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Being built: 5 of 12 tickets are done for the southern launch.',
    detail: 'Two agents are working on it.',
    action: { label: 'Open activity', href: '/items/STR-6?tab=activity', primary: false },
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  };
  await page.reload();
  await expect(header.locator('[data-epic-headline]')).toContainText(current.text);
  await expect(header).not.toContainText('northern launch');
});

test('the page uses the live action labels, places and button styles', async ({ page }) => {
  await unlock(page.context());
  const cases = [
    { state: 'idea', label: 'Start planning', href: '/items/STR-6', primary: true, local: true },
    { state: 'gaps', label: 'Review open points', href: '/items/STR-21', primary: true },
    { state: 'quiet', label: 'Hand over', href: '/items/STR-6?tab=activity', primary: false },
    { state: 'stale', label: 'Open review', href: '/review/STR-21', primary: false },
    { state: 'accepted', label: 'Open Update', href: '/settings', primary: true },
    { state: 'failed', label: 'See what failed', href: '/items/STR-6?tab=release', primary: false },
    {
      state: 'projpause',
      label: 'Resume Stress',
      href: '/items/STR-6',
      primary: false,
      local: true,
    },
    { state: 'many', label: 'Open task', href: '/items/STR-21', primary: true, row: 'View ticket' },
    { state: 'tq', label: 'Answer', href: '/items/STR-21', primary: true, row: 'Answer' },
  ] as const;
  let current: EpicHeadline;
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.item.title = 'Harbor routing';
    body.headline = current;
    await route.fulfill({ response, json: body });
  });
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    for (const action of cases) {
      const words = EPIC_HEADLINE_WORDS[action.state];
      current = {
        state: action.state,
        verdict: words.verdict,
        verdict_word: words.verdict_word,
        text: `Harbor routing needs the ${action.state} step.`,
        detail: '',
        action: { label: action.label, href: action.href, primary: action.primary },
        owner_rows:
          'row' in action
            ? [
                {
                  target: 'STR-21',
                  text: 'Choose the pier route.',
                  action: { label: action.row, href: '/items/STR-21' },
                  tickets: 1,
                },
              ]
            : [],
        counts: { later: 0, problems: 0, waiting_epics: 0 },
      };
      await page.goto('/items/STR-6?tab=details');
      const header = page.locator('[data-section="epic-header"]');
      if ('row' in action) {
        await expect(header.locator('.epic-headline-actions')).toHaveCount(0);
        const rowAction = header.locator('.epic-headline-owner-list a.btn');
        await expect(rowAction).toHaveText(action.row);
        await expect(rowAction).toHaveAttribute('href', '/items/STR-21');
        await expect(rowAction).toHaveClass(/primary/);
      } else if ('local' in action) {
        const button = header.locator('.epic-headline-actions button');
        await expect(button).toHaveText(action.label);
        if (action.primary) await expect(button).toHaveClass(/primary/);
        else await expect(button).not.toHaveClass(/primary/);
        const path =
          action.state === 'idea'
            ? '/api/items/STR-6/planning-request'
            : '/api/projects/STR/resume';
        await page.route(`**${path}`, (route) => route.abort());
        const request = page.waitForRequest((request) => request.url().endsWith(path));
        await button.click();
        expect((await request).method()).toBe('POST');
        await page.unroute(`**${path}`);
      } else {
        const link = header.locator('.epic-headline-actions a');
        await expect(link).toHaveText(action.label);
        await expect(link).toHaveAttribute('href', action.href);
        if (action.primary) await expect(link).toHaveClass(/primary/);
        else await expect(link).not.toHaveClass(/primary/);
      }
    }
  }
});

test('answering a question changes the same epic headline without a reload', async ({
  agent,
  ownerPage: page,
}) => {
  const asked = await agent.call('ask_owner', {
    id: 'STR-6',
    ...askForm('Should the harbor export start before the inventory check?'),
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: 'Harbor export order',
      boundary: 'Owner decides which work starts first',
    },
  });
  expect(asked.isError, asked.text).toBe(false);
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const answered = !!(body.item.open_question?.answer ?? body.latest_answer?.answer);
    body.headline = {
      state: answered ? 'building' : 'planq',
      verdict: answered ? 'agents_on_it' : 'needs_you',
      verdict_word: answered ? 'Agents on it' : 'Needs you',
      text: answered
        ? 'The harbor export plan can move forward.'
        : 'The harbor export needs your answer.',
      detail: answered ? 'An agent has the next step.' : 'Choose the order for two work streams.',
      ...(answered ? {} : { action: { label: 'Answer', href: '/items/STR-6', primary: true } }),
      owner_rows: [],
      counts: { later: 0, problems: 0, waiting_epics: 0 },
    };
    await route.fulfill({ response, json: body });
  });
  await page.goto('/items/STR-6?tab=details');
  const headline = page.locator('[data-section="epic-header"] [data-epic-headline]');
  await expect(headline).toContainText('The harbor export needs your answer.');
  const loadedAt = await page.evaluate(() => performance.timeOrigin);
  await headline.getByRole('button', { name: 'Answer' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Should the harbor export start before the inventory check?');
  await dialog.getByRole('button', { name: 'Send answer' }).click();
  await expect(headline).toContainText('The harbor export plan can move forward.');
  await expect(headline.getByRole('button', { name: 'Answer' })).toHaveCount(0);
  await expect(headline).toBeFocused();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(loadedAt);
  await expect(page.locator('[data-section="your-answers"]')).toBeVisible();
  const readAnswer = await agent.call('get_item', { id: 'STR-6' });
  expect(readAnswer.isError, readAnswer.text).toBe(false);
});

test('every server state fits the epic page in both themes with two independent records', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await unlock(page.context());
  const records = [
    { title: 'Harbor export', done: 2, total: 7, date: 'Jan 19', target: 'STR-19' },
    { title: 'Hill inventory', done: 4, total: 9, date: 'Feb 23', target: 'STR-28' },
  ] as const;
  let current: EpicHeadline;
  let record: (typeof records)[number];
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.item.title = record.title;
    body.headline = current;
    await route.fulfill({ response, json: body });
  });

  for (const [state, words] of Object.entries(EPIC_HEADLINE_WORDS)) {
    for (const [index, theme] of (['light', 'dark'] as const).entries()) {
      record = records[index]!;
      current = {
        state: state as EpicHeadline['state'],
        verdict: words.verdict,
        verdict_word: words.verdict_word,
        text: `${record.title}: ${record.done} of ${record.total} tickets reached ${state}.`,
        detail: `Checked ${record.date} for ${record.target}.`,
        ...('action' in words
          ? {
              action: {
                label: words.action.replaceAll(/GF-\d+/g, record.target),
                href: `/items/${record.target}`,
                primary: true,
              },
            }
          : {}),
        owner_rows: [],
        counts: { later: 0, problems: 0, waiting_epics: 0 },
      };
      await setTheme(page, theme);
      await page.goto('/items/STR-6');
      const header = page.locator('[data-section="epic-header"]');
      await expect(header.locator('[data-epic-sentence]')).toHaveText(current.text);
      await expect(header).toContainText(record.title);
      await expect(header).toContainText(current.detail!);
      if (captureDir && ['many', 'canceled'].includes(state))
        await page.screenshot({ path: `${captureDir}/${state}-${theme}.png` });
      const size = await header.evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        words: (element.textContent ?? '').trim().split(/\s+/).length,
        overflow: element.scrollWidth - element.clientWidth,
      }));
      expect(size.height, `${state} ${theme} height`).toBeLessThanOrEqual(225);
      expect(size.words, `${state} ${theme} words`).toBeLessThanOrEqual(60);
      expect(size.overflow, `${state} ${theme} overflow`).toBeLessThanOrEqual(0);
      await expectAxeClean(page, `${state} epic ${theme}`, {
        include: '[data-section="epic-header"]',
        themes: [theme],
      });
    }
  }
});

test('a two-line question, document links and a waiting epic fit the header in both themes', async ({
  agent,
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const asked = await agent.call('ask_owner', {
    id: 'STR-6',
    ...askForm(
      'Should the northern launch wait for the ridge inventory and the harbor permit review?',
    ),
    gap: {
      kind: 'non_action',
      category: 'product_behavior',
      choice: 'Launch order',
      boundary: 'Owner chooses the order',
    },
  });
  expect(asked.isError, asked.text).toBe(false);
  const records = [
    {
      theme: 'light',
      title: 'Choose the evening archive label and marker colors for every dock in the harbor',
      target: 'STR-19',
    },
    {
      theme: 'dark',
      title: 'Choose the morning harbor label and marker colors for every dock in the inlet',
      target: 'STR-28',
    },
  ] as const;
  let record: (typeof records)[number] = records[0];
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.item.title = record.title;
    body.documents = [
      { name: 'Launch spec', document_version_id: 'dv_launch_spec', role: 'spec' },
      { name: 'Launch plan', document_version_id: 'dv_launch_plan', role: 'plan' },
      { name: 'Launch prototype', document_version_id: 'dv_launch_prototype', role: 'prototype' },
    ];
    body.headline = {
      state: 'planq',
      verdict: 'needs_you',
      verdict_word: 'Needs you',
      text: 'Planning needs your answer.',
      detail: `“Which marker should identify the evening archive when ${record.target} is closed, the ordinary label is too narrow, the color is unavailable, and the card must stay clear from the far end of the pier?”`,
      action: { label: 'Answer', href: '/items/STR-6', primary: true },
      owner_rows: [],
      counts: { later: 0, problems: 0, waiting_epics: 1 },
      entries: {
        later: [],
        problems: [],
        waiting_epics: [{ target: record.target, title: 'Harbor permit' }],
      },
    };
    await route.fulfill({ response, json: body });
  });
  for (const recordCase of records) {
    record = recordCase;
    await setTheme(page, record.theme);
    await page.goto('/items/STR-6?tab=details');
    const header = page.locator('[data-section="epic-header"]');
    await expect(header).toContainText(record.title);
    await expect(header.locator('.epic-headline-documents')).toContainText('Open first:');
    await expect(header.locator('.epic-headline-counts')).toContainText('1 epic waits for this');
    const detail = header.locator('.epic-headline-detail');
    const lines = await detail.evaluate((element) => {
      const style = getComputedStyle(element);
      return element.getBoundingClientRect().height / Number.parseFloat(style.lineHeight);
    });
    expect(lines, `${record.theme} question lines`).toBeGreaterThan(1.5);
    expect(lines, `${record.theme} question lines`).toBeLessThan(2.5);
    expect(
      (await header.boundingBox())!.height,
      `${record.theme} header height`,
    ).toBeLessThanOrEqual(225);
    const countTarget = header.locator('.epic-headline-count-button');
    expect((await countTarget.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    if (captureDir)
      await page.screenshot({ path: `${captureDir}/answer-pick-compact-${record.theme}.png` });
    await expectAxeClean(page, `compact epic header ${record.theme}`, {
      include: '[data-section="epic-header"]',
      themes: [record.theme],
    });
  }
});

test('three owner rows keep the epic tabs in view in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await unlock(page.context());
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.item.title = 'Ridge inventory';
    body.item.status = 'progress';
    body.children = Array.from({ length: 9 }, (_, index) => ({
      ...body.item,
      id: `STR-${40 + index}`,
      title: `Ridge batch ${index + 1}`,
      type: 'Implementation',
      status: index < 4 ? 'done' : 'ready',
    }));
    body.headline = {
      state: 'many',
      verdict: 'needs_you',
      verdict_word: 'Needs you',
      text: '3 ridge tasks need your answer.',
      detail: '',
      action: { label: 'Open task', href: '/items/STR-21', primary: true },
      owner_rows: [21, 22, 23, 24].map((number) => ({
        target: `STR-${number}`,
        text: `Check inventory batch ${number} before transfer.`,
        action: { label: 'Answer', href: `/items/STR-${number}` },
        tickets: 1,
      })),
      counts: { later: 2, problems: 1, waiting_epics: 0 },
    };
    await route.fulfill({ response, json: body });
  });
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.goto('/items/STR-6?tab=details');
    const header = page.locator('[data-section="epic-header"]');
    await expect(header.locator('[data-testid="epic-owner-row"]')).toHaveCount(3);
    await expect(header).toContainText('4 of 9 tickets done');
    if (captureDir) await page.screenshot({ path: `${captureDir}/many-rows-${theme}.png` });
    await expect(header.getByRole('link', { name: 'Open task' })).toHaveCount(0);
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(350);
    const tabs = await page.getByRole('tablist', { name: 'Epic views' }).boundingBox();
    expect(tabs!.y + tabs!.height).toBeLessThanOrEqual(900);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    await expectAxeClean(page, `three owner rows ${theme}`, { themes: [theme] });
    await header.getByRole('button', { name: 'Show all' }).click();
    await expect(header.locator('[data-testid="epic-owner-row"]')).toHaveCount(4);
  }
});

test('a canceled epic keeps Archive in More actions in both themes', async ({ page }) => {
  await unlock(page.context());
  await page.route('**/api/items/STR-6*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.item.title = 'East pier transfer';
    body.item.status = 'canceled';
    body.children = [
      { ...body.item, id: 'STR-51', title: 'Pier access', type: 'Implementation', status: 'done' },
      {
        ...body.item,
        id: 'STR-52',
        title: 'Gate check',
        type: 'Implementation',
        status: 'canceled',
      },
    ];
    body.headline = {
      state: 'canceled',
      verdict: 'done',
      verdict_word: 'Closed',
      text: 'The east pier transfer was canceled.',
      detail: '',
      owner_rows: [],
      counts: { later: 0, problems: 0, waiting_epics: 0 },
    };
    await route.fulfill({ response, json: body });
  });
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.goto('/items/STR-6?tab=details');
    const header = page.locator('[data-section="epic-header"]');
    await expect(header).toContainText('1 of 1 tickets done');
    await header.getByRole('button', { name: 'More actions' }).click();
    await expect(header.getByRole('menuitem', { name: 'Archive' })).toBeVisible();
    await expect(header.getByRole('menuitem', { name: /Cancel item/ })).toHaveCount(0);
    if (captureDir) await page.screenshot({ path: `${captureDir}/canceled-${theme}.png` });
    await expectAxeClean(page, `canceled menu ${theme}`, { themes: [theme] });
  }
});

test('the epic title and priority change in the header with Undo', async ({ ownerPage: page }) => {
  await page.goto('/items/STR-6');
  const header = page.locator('[data-section="epic-header"]');
  await expect(header.getByRole('button', { name: 'Edit title' })).toBeVisible();
  const originalTitle = await header.getByRole('heading', { level: 1 }).textContent();
  const priority = header.getByRole('combobox', { name: 'Priority' });
  const originalPriority = await priority.inputValue();
  const nextPriority = originalPriority === '1' ? '2' : '1';

  await header.getByRole('button', { name: 'Edit title' }).click();
  await header.getByRole('textbox', { name: 'Edit title' }).fill('Ridge transfer plan');
  await header.getByRole('textbox', { name: 'Edit title' }).press('Enter');
  await expect(header.getByRole('heading', { name: 'Ridge transfer plan' })).toBeVisible();
  await page
    .locator('.toast')
    .filter({ hasText: 'Saved. Agents see it' })
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect(header.getByRole('heading', { name: originalTitle! })).toBeVisible();

  await priority.selectOption(nextPriority);
  await expect(priority).toHaveValue(nextPriority);
  await page
    .locator('.toast')
    .filter({ hasText: `Priority set to P${nextPriority}` })
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect(priority).toHaveValue(originalPriority);
});
