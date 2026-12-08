/**
 * The Roadmap page in a real browser (DKT-302 task 2; DKT-292 FR-001, FR-002,
 * FR-004, FR-006; UI_SPEC §6.1f). The same journeys, in order, for every arm
 * of the pilot (frozen fixture `dkt-302-s3-frozen-v1`, variant ids in each
 * title): read global and filtered, pointer reorder and promote (a slot and the
 * end), Undo, a conflict, the keyboard path, paused and empty states, narrow
 * widths, the 1440×900 fit and axe in both themes. The pointer is a real mouse
 * (`page.mouse`), so it exercises the hook's window listeners and hit test, not
 * a stand-in.
 *
 * The sample seed has no committed epics and one Inbox epic (STR-6), which is
 * the empty state the first test reads. `seedRoadmap` then builds the fixture's
 * shape through the owner routes: four committed epics across two projects, one
 * of them promoted from Inbox, and two candidates. The journeys are tagged `@protected`: the
 * gestures are the owner's, so they run against `DOCKET_PROTECTED_MODE=on`
 * (decision 32), where the unlock helper gives the browser its owner session. The first test,
 * the empty state, is untagged so the shards (local trust) run this spec too, as CI's coverage gate
 * requires of every planned spec.
 */
import { request, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { layoutReport } from '../../docker/smoke/ui-sweep.mjs';
import { baseURL } from './container';
import {
  agentToken,
  expect,
  expectAxeClean,
  ownerKey,
  PROTECTED,
  setTheme,
  test,
  unlock,
  useSeededContainer,
} from './fixtures';

useSeededContainer();
test.describe.configure({ mode: 'serial' });

// ---- The owner's API, for the fixture and for "another owner" ----

interface OwnerApi {
  api: APIRequestContext;
  get<T>(path: string): Promise<T>;
  send<T>(method: 'post' | 'patch', path: string, data: unknown): Promise<T>;
  dispose(): Promise<void>;
}

async function ownerApi(): Promise<OwnerApi> {
  const api = await request.newContext({ baseURL });
  if (PROTECTED) {
    const res = await api.post('/api/session/unlock', { data: { key: ownerKey() } });
    expect(res.status(), await res.text()).toBe(200);
  }
  const boot = await api.get('/api/bootstrap');
  const cookie = boot.headers()['x-docket-csrf-cookie'] ?? 'docket_csrf';
  const token = (await api.storageState()).cookies.find((c) => c.name === cookie)?.value ?? '';
  const headers = { 'x-docket-csrf': token, origin: baseURL };
  return {
    api,
    async get<T>(path: string) {
      const res = await api.get(path);
      expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
    async send<T>(method: 'post' | 'patch', path: string, data: unknown) {
      const res = await api[method](path, { data, headers });
      expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
    dispose: () => api.dispose(),
  };
}

interface Read {
  revision: number;
  ranked: { total: number; rows: { id: string; rank: number }[]; next_cursor: string | null };
  candidates: { total: number; rows: { id: string }[] };
}
const readRoadmap = (o: OwnerApi, query = '?limit=100') => o.get<Read>(`/api/roadmap${query}`);
const order = async (o: OwnerApi) => (await readRoadmap(o)).ranked.rows.map((r) => r.id);

/** The fixture's ids, set by `seedRoadmap` (the server numbers new items). */
const F = { a: '', b: '', c: '', d: '', e: '', cand1: 'STR-6', cand2: '' };

/** Four committed epics (RCP, STR, RCP promoted from Inbox, STR) and two candidates. */
async function seedRoadmap(): Promise<void> {
  const o = await ownerApi();
  try {
    const epic = async (project: string, title: string, planning: boolean) => {
      const made = await o.send<{ item: { id: string; version: number } }>('post', '/api/items', {
        project,
        type: 'Epic',
        title,
      });
      if (planning) {
        await o.send('patch', `/api/items/${made.item.id}`, {
          expected_version: made.item.version,
          status: 'planning',
        });
      }
      return made.item.id;
    };
    F.a = await epic('RCP', 'Roadmap alpha', true);
    F.b = await epic('STR', 'Roadmap bravo', true);
    F.c = await epic('RCP', 'Roadmap charlie', false);
    await o.send('post', '/api/roadmap/promote', {
      expected_revision: (await readRoadmap(o)).revision,
      epic_id: F.c,
    });
    F.d = await epic('STR', 'Roadmap delta', true);
    F.cand2 = await epic('RCP', 'Roadmap echo', false);
    expect(await order(o)).toEqual([F.a, F.b, F.c, F.d]);
  } finally {
    await o.dispose();
  }
}

/** Another owner moves an epic, so the revision the page read is stale. Returns what it did. */
async function elsewhereMoves(id: string, beforeId: string): Promise<string[]> {
  const o = await ownerApi();
  try {
    await o.send('post', '/api/roadmap/reorder', {
      expected_revision: (await readRoadmap(o)).revision,
      epic_id: id,
      before_id: beforeId,
    });
    return await order(o);
  } finally {
    await o.dispose();
  }
}

async function currentOrder(): Promise<string[]> {
  const o = await ownerApi();
  try {
    return await order(o);
  } finally {
    await o.dispose();
  }
}

// ---- The page ----

/** Put the fixture's four epics back in their order, as any earlier test may have moved them. */
async function restoreOrder(): Promise<void> {
  const want = [F.a, F.b, F.c, F.d];
  const o = await ownerApi();
  try {
    const move = async (epic_id: string, anchor: { before_id: string } | { after_id: string }) =>
      o.send('post', '/api/roadmap/reorder', {
        expected_revision: (await readRoadmap(o)).revision,
        epic_id,
        ...anchor,
      });
    const now = await order(o);
    if (now.join() === want.join()) return;
    if (now[0] !== want[0]) await move(want[0]!, { before_id: now[0]! });
    for (const [i, id] of want.entries()) {
      if (i > 0) await move(id, { after_id: want[i - 1]! });
    }
    expect(await order(o)).toEqual(want);
  } finally {
    await o.dispose();
  }
}

test.beforeEach(async ({ page }) => {
  if (F.a) await restoreOrder();
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
});

const rowOf = (page: Page, id: string) => page.locator(`[data-roadmap-row="${id}"]`);
const candOf = (page: Page, id: string) => page.locator(`[data-roadmap-candidate="${id}"]`);
const handleOf = (row: Locator, id: string) => row.getByRole('button', { name: `Drag ${id}` });
const live = (page: Page) => page.locator('[data-roadmap-live]');
const undo = (page: Page) => page.getByRole('button', { name: 'Undo' }).last();
const shownOrder = (page: Page) =>
  page
    .locator('[data-roadmap-row]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-roadmap-row')));
const rankText = (page: Page, id: string) => rowOf(page, id).locator('[data-roadmap-rank]');

/**
 * The page follows live updates, so it rarely holds a stale revision for long. To meet the race the
 * owner can lose by a moment, the next write goes out naming the revision before the current one;
 * the server answers it for what it is, a real 409.
 */
async function staleOnce(page: Page): Promise<void> {
  await page.route(
    '**/api/roadmap/reorder',
    async (route) => {
      const body = route.request().postDataJSON() as { expected_revision: number };
      await route.continue({
        postData: JSON.stringify({ ...body, expected_revision: body.expected_revision - 1 }),
      });
    },
    { times: 1 },
  );
}

/** Elements of the Roadmap itself (not the screen-reader-only lines) that reach past the window. */
async function contentSpill(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = document.querySelector('[data-roadmap-page]')!;
    const width = document.documentElement.clientWidth;
    return [...root.querySelectorAll('*')]
      .filter((el) => !el.classList.contains('sr') && el.getBoundingClientRect().right > width + 1)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`)
      .slice(0, 5);
  });
}

async function openRoadmap(page: Page, query = ''): Promise<void> {
  await page.goto(`/roadmap${query}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /^Committed/ })).toBeVisible();
}

/** A point in a row: its upper or lower half, clear of the buttons on the right. */
async function point(
  target: Locator,
  half: 'upper' | 'lower' | 'below',
): Promise<{ x: number; y: number }> {
  const box = (await target.boundingBox())!;
  const x = box.x + box.width * 0.45;
  if (half === 'below') return { x, y: box.y + box.height + 24 };
  return { x, y: box.y + box.height * (half === 'upper' ? 0.25 : 0.75) };
}

/** Press a handle, carry it to `to` in steps, and (by default) release. */
async function dragTo(
  page: Page,
  handle: Locator,
  to: { x: number; y: number },
  { drop = true }: { drop?: boolean } = {},
): Promise<void> {
  await handle.scrollIntoViewIfNeeded();
  const box = (await handle.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 3, from.y + 10, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  if (drop) await page.mouse.up();
}

// ---- Journeys ----

test.describe('Roadmap journeys', () => {
  test('empty-none-paused: with nothing committed the page says so, and is accessible in both themes', async ({
    page,
  }) => {
    await openRoadmap(page);
    await expect(page.getByText('No committed epics yet.', { exact: false })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Committed · 0' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Candidates · 1' })).toBeVisible();
    await expect(candOf(page, F.cand1)).toBeVisible();
    await expect(page.locator('[data-roadmap-next]')).toContainText(
      'None. No committed epic needs a producer.',
    );
    await expectAxeClean(page, 'Roadmap, nothing committed');
  });

  test('global-read and filtered-read: global positions survive a project filter @protected', async ({
    page,
  }) => {
    await seedRoadmap();
    await openRoadmap(page, '?project=all');
    expect(await shownOrder(page)).toEqual([F.a, F.b, F.c, F.d]);
    await expect(page.getByRole('heading', { level: 2, name: 'Committed · 4' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Candidates · 2' })).toBeVisible();
    for (const [i, id] of [F.a, F.b, F.c, F.d].entries()) {
      await expect(rankText(page, id)).toHaveText(String(i + 1));
    }
    await expect(rowOf(page, F.a)).toContainText('Roadmap alpha');
    await expect(rowOf(page, F.a)).toContainText('Planning');
    await expect(rowOf(page, F.c)).toContainText('Committed · Planning not started');
    await expect(rowOf(page, F.a)).toContainText('No open epic blockers');
    await expect(rowOf(page, F.a)).toContainText('No tickets yet');
    await expect(page.locator('[data-roadmap-next]')).toContainText('Next to start');
    // Filter by project, with the filter control: positions stay global.
    await page.getByLabel('Project', { exact: true }).selectOption('RCP');
    await expect(page).toHaveURL(/project=RCP/);
    await expect.poll(() => shownOrder(page)).toEqual([F.a, F.c]);
    await expect(rankText(page, F.a)).toHaveText('1');
    await expect(rankText(page, F.c)).toHaveText('3');
    await expect(candOf(page, F.cand2)).toBeVisible();
    await expect(candOf(page, F.cand1)).toHaveCount(0);
    await page.getByLabel('Project', { exact: true }).selectOption('STR');
    await expect.poll(() => shownOrder(page)).toEqual([F.b, F.d]);
    await expect(rankText(page, F.b)).toHaveText('2');
    await expect(rankText(page, F.d)).toHaveText('4');
    await expect(candOf(page, F.cand1)).toBeVisible();
  });

  test('independent-lanes: each list pages on its own cursor and keeps focus @protected', async ({
    page,
  }) => {
    await openRoadmap(page, '?project=all&limit=1');
    expect(await shownOrder(page)).toEqual([F.a]);
    await expect(candOf(page, F.cand1)).toBeVisible();
    const committed = page.getByRole('navigation', { name: 'Committed pages' });
    const candidates = page.getByRole('navigation', { name: 'Candidates pages' });
    await expect(committed).toContainText('1–1 of 4');
    await expect(candidates).toContainText('1–1 of 2');
    await page.getByRole('button', { name: 'Next committed page' }).click();
    await expect.poll(() => shownOrder(page)).toEqual([F.b]);
    // The candidates list did not move with it.
    await expect(candOf(page, F.cand1)).toBeVisible();
    await expect(committed).toContainText('2–2 of 4');
    await page.getByRole('button', { name: 'Next candidates page' }).click();
    await expect(candOf(page, F.cand2)).toBeVisible();
    await expect(candidates).toContainText('2–2 of 2');
    expect(await shownOrder(page)).toEqual([F.b]);
    await page.getByRole('button', { name: 'Previous committed page' }).click();
    await expect.poll(() => shownOrder(page)).toEqual([F.a]);
    await expect(candOf(page, F.cand2)).toBeVisible();
  });

  test('pointer-reorder and undo-pointer: drag a handle over the lower half of a row, announce, keep focus, Undo @protected', async ({
    page,
  }) => {
    await openRoadmap(page);
    const handle = handleOf(rowOf(page, F.a), F.a);
    await dragTo(page, handle, await point(rowOf(page, F.b), 'upper'), { drop: false });
    // Mid-drag: the drop target is marked and the pick-up was announced in words.
    await expect(page.locator('[data-roadmap-page]')).toHaveAttribute(
      'data-roadmap-drag',
      'ranked',
    );
    await expect(live(page)).toContainText(`Picked up ${F.a}`);
    await page.mouse.move(
      ...(Object.values(await point(rowOf(page, F.b), 'lower')) as [number, number]),
      {
        steps: 4,
      },
    );
    await expect(rowOf(page, F.b)).toHaveAttribute('data-roadmap-drop', 'after');
    await page.mouse.up();
    await expect(live(page)).toHaveText(`${F.a} moved to global position 2.`);
    await expect.poll(() => shownOrder(page)).toEqual([F.b, F.a, F.c, F.d]);
    await expect(rankText(page, F.a)).toHaveText('2');
    await expect(rowOf(page, F.a)).toBeFocused();
    await expect(undo(page)).toBeVisible();
    expect(await currentOrder()).toEqual([F.b, F.a, F.c, F.d]);
    await undo(page).click();
    await expect(live(page)).toHaveText(`Undone. ${F.a} is back at global position 1.`);
    await expect.poll(() => shownOrder(page)).toEqual([F.a, F.b, F.c, F.d]);
    await expect(rowOf(page, F.a)).toBeFocused();
    expect(await currentOrder()).toEqual([F.a, F.b, F.c, F.d]);
  });

  test('same-place-noop and Escape: dropping on itself, or pressing Escape, writes nothing @protected', async ({
    page,
  }) => {
    await openRoadmap(page);
    await dragTo(page, handleOf(rowOf(page, F.b), F.b), await point(rowOf(page, F.b), 'upper'));
    await expect(live(page)).toContainText(`Nothing moved. ${F.b} stays at global position 2.`);
    await dragTo(page, handleOf(rowOf(page, F.b), F.b), await point(rowOf(page, F.d), 'lower'), {
      drop: false,
    });
    await expect(page.locator('[data-roadmap-page]')).toHaveAttribute(
      'data-roadmap-drag',
      'ranked',
    );
    await page.keyboard.press('Escape');
    await expect(live(page)).toContainText(`Move canceled. ${F.b} stays at global position 2.`);
    await page.mouse.up();
    await expect(page.locator('[data-roadmap-page]')).not.toHaveAttribute(
      'data-roadmap-drag',
      /.*/,
    );
    await expect(undo(page)).toHaveCount(0);
    expect(await currentOrder()).toEqual([F.a, F.b, F.c, F.d]);
  });

  test('pointer-promote-slot, pointer-promote-append and undo-pointer: candidates keep Inbox status and take the dropped place @protected', async ({
    page,
  }) => {
    await openRoadmap(page);
    // A slot: the upper half of a committed row puts the candidate just before it.
    await dragTo(
      page,
      handleOf(candOf(page, F.cand1), F.cand1),
      await point(rowOf(page, F.c), 'upper'),
    );
    await expect(live(page)).toHaveText(`${F.cand1} added to the roadmap at global position 3.`);
    await expect.poll(() => shownOrder(page)).toEqual([F.a, F.b, F.cand1, F.c, F.d]);
    await expect(candOf(page, F.cand1)).toHaveCount(0);
    await expect(rankText(page, F.cand1)).toHaveText('3');
    await expect(rowOf(page, F.cand1)).toContainText('Committed · Planning not started');
    await expect(rowOf(page, F.cand1)).toBeFocused();
    await undo(page).click();
    await expect(live(page)).toHaveText(`Undone. ${F.cand1} is back in the candidates.`);
    await expect(candOf(page, F.cand1)).toBeVisible();
    expect(await currentOrder()).toEqual([F.a, F.b, F.c, F.d]);

    // The end: the zone under the last row, on the last page, sends no anchor.
    const target = await point(rowOf(page, F.d), 'below');
    await dragTo(page, handleOf(candOf(page, F.cand2), F.cand2), target, { drop: false });
    await expect(page.locator('[data-roadmap-page]')).toHaveAttribute('data-roadmap-append', 'on');
    await expect(page.locator('[data-roadmap-page]')).toHaveAttribute('data-roadmap-over-end', '');
    await page.mouse.up();
    await expect(live(page)).toHaveText(`${F.cand2} added to the roadmap at global position 5.`);
    await expect.poll(() => shownOrder(page)).toEqual([F.a, F.b, F.c, F.d, F.cand2]);
    await undo(page).click();
    await expect(live(page)).toHaveText(`Undone. ${F.cand2} is back in the candidates.`);
    expect(await currentOrder()).toEqual([F.a, F.b, F.c, F.d]);
  });

  test('conflict-pointer: a drop after another owner moved on refreshes, keeps the row and focus, and writes nothing @protected', async ({
    page,
  }) => {
    await openRoadmap(page);
    const handle = handleOf(rowOf(page, F.a), F.a);
    await dragTo(page, handle, await point(rowOf(page, F.b), 'lower'), { drop: false });
    // The other owner wins the race while the drag is in progress.
    const theirs = await elsewhereMoves(F.d, F.a);
    expect(theirs).toEqual([F.d, F.a, F.b, F.c]);
    await page.mouse.up();
    await expect(live(page)).toHaveText(
      'The order changed. Review the current list and try again.',
    );
    await expect.poll(() => shownOrder(page)).toEqual(theirs);
    await expect(rowOf(page, F.a)).toBeVisible();
    await expect(handle).toBeFocused();
    await expect(undo(page)).toHaveCount(0);
    expect(await currentOrder()).toEqual(theirs);
    // Retrying from the current list works: explicit, one write.
    await dragTo(page, handle, await point(rowOf(page, F.b), 'lower'));
    await expect(live(page)).toHaveText(`${F.a} moved to global position 3.`);
    expect(await currentOrder()).toEqual([F.d, F.b, F.a, F.c]);
  });

  test('keyboard-earlier-later and focus-live: the same owner API from buttons, announced, focused, with Undo @protected', async ({
    page,
  }) => {
    await openRoadmap(page);
    const row = rowOf(page, F.b);
    await row.getByRole('button', { name: new RegExp(`^Move earlier ${F.b}`) }).focus();
    await page.keyboard.press('Enter');
    await expect(live(page)).toHaveText(`${F.b} moved to global position 1.`);
    await expect(rowOf(page, F.b)).toBeFocused();
    await expect(undo(page)).toBeVisible();
    await rowOf(page, F.b)
      .getByRole('button', { name: new RegExp(`^Move later ${F.b}`) })
      .click();
    await expect(live(page)).toHaveText(`${F.b} moved to global position 2.`);
    await expect(rowOf(page, F.b)).toBeFocused();
    await undo(page).click();
    await expect(live(page)).toHaveText(`Undone. ${F.b} is back at global position 1.`);
    // disabled-explanation: the first row can't move earlier, and says why.
    const first = (await shownOrder(page))[0]!;
    const earlier = rowOf(page, first).getByRole('button', { name: new RegExp(`^Move earlier`) });
    await expect(earlier).toHaveAttribute('aria-disabled', 'true');
    const why = await earlier.getAttribute('aria-describedby');
    await expect(page.locator(`#${why}`)).toHaveText(`${first} is already first.`);
  });

  test('keyboard-destination, keyboard-promote and filtered-move-global-anchor: pickers send global anchors @protected', async ({
    page,
  }) => {
    const start = await currentOrder();
    await openRoadmap(page, '?project=STR');
    await expect.poll(() => shownOrder(page)).toEqual(start.filter((id) => id.startsWith('STR')));
    // Move the last STR epic before the first STR epic from the picker, under the filter.
    const [firstStr, lastStr] = [
      start.find((id) => id.startsWith('STR'))!,
      start.filter((id) => id.startsWith('STR')).at(-1)!,
    ];
    const globalBefore = start.indexOf(firstStr) + 1;
    await rowOf(page, lastStr)
      .getByRole('button', { name: /^Move to/ })
      .click();
    const picker = page.getByRole('group', { name: `Move ${lastStr}` });
    await expect(picker.getByRole('combobox', { name: 'Destination' })).toBeFocused();
    await picker.getByRole('combobox', { name: 'Destination' }).selectOption(`before:${firstStr}`);
    await picker.getByRole('button', { name: 'Move here' }).click();
    await expect(live(page)).toHaveText(`${lastStr} moved to global position ${globalBefore}.`);
    await expect(rowOf(page, lastStr)).toBeFocused();
    await expect(picker).toHaveCount(0);
    await undo(page).click();
    await expect(live(page)).toContainText('Undone.');
    expect(await currentOrder()).toEqual(start);

    // Add to roadmap… for a candidate, with the keyboard only.
    await openRoadmap(page, '?project=all');
    await candOf(page, F.cand2)
      .getByRole('button', { name: /^Add to roadmap/ })
      .focus();
    await page.keyboard.press('Enter');
    const add = page.getByRole('group', { name: `Add ${F.cand2} to the roadmap` });
    await expect(add.getByRole('combobox', { name: 'Destination' })).toBeFocused();
    await expect(add.getByRole('combobox', { name: 'Destination' })).toHaveValue('end');
    await add.getByRole('combobox', { name: 'Destination' }).selectOption(`before:${F.b}`);
    await add.getByRole('button', { name: 'Add here' }).click();
    await expect(live(page)).toHaveText(`${F.cand2} added to the roadmap at global position 2.`);
    await expect(rowOf(page, F.cand2)).toBeFocused();
    await undo(page).click();
    await expect(live(page)).toHaveText(`Undone. ${F.cand2} is back in the candidates.`);
    expect(await currentOrder()).toEqual(start);
  });

  test('conflict-keyboard: submitting a destination from a stale revision refreshes and explains, and the retry works @protected', async ({
    page,
  }) => {
    await openRoadmap(page);
    await rowOf(page, F.a)
      .getByRole('button', { name: /^Move to/ })
      .click();
    const picker = page.getByRole('group', { name: `Move ${F.a}` });
    const select = picker.getByRole('combobox', { name: 'Destination' });
    await expect(select).toBeFocused();
    await expect.poll(() => select.locator('option').count()).toBeGreaterThan(2);
    await select.selectOption(`after:${F.c}`);
    const start = await currentOrder();
    const theirs = await elsewhereMoves(F.d, start[0]!);
    await staleOnce(page);
    await picker.getByRole('button', { name: 'Move here' }).click();
    await expect(live(page)).toHaveText(
      'The order changed. Review the current list and try again.',
    );
    expect(await currentOrder()).toEqual(theirs);
    await expect.poll(() => shownOrder(page)).toEqual(theirs);
    await rowOf(page, F.a)
      .getByRole('button', { name: /^Move to/ })
      .click();
    const again = page.getByRole('group', { name: `Move ${F.a}` });
    await expect
      .poll(() => again.getByRole('combobox', { name: 'Destination' }).locator('option').count())
      .toBeGreaterThan(2);
    await again.getByRole('combobox', { name: 'Destination' }).selectOption(`after:${F.c}`);
    await again.getByRole('button', { name: 'Move here' }).click();
    await expect(live(page)).toContainText(`${F.a} moved to global position`);
    await expect(rowOf(page, F.a)).toBeFocused();
  });

  test('owner-only: an agent bearer and a foreign Origin change nothing, the owner browser does @protected', async () => {
    const o = await ownerApi();
    try {
      const before = await readRoadmap(o);
      const body = {
        expected_revision: before.revision,
        epic_id: before.ranked.rows[0]!.id,
        after_id: before.ranked.rows[1]!.id,
      };
      const agent = await request.newContext({
        baseURL,
        extraHTTPHeaders: { authorization: `Bearer ${agentToken()}` },
      });
      const viaAgent = await agent.post('/api/roadmap/reorder', { data: body });
      expect(viaAgent.status()).toBeGreaterThanOrEqual(400);
      await agent.dispose();
      const foreign = await o.api.post('/api/roadmap/reorder', {
        data: body,
        headers: { origin: 'http://evil.example', 'x-docket-csrf': 'nope' },
      });
      expect(foreign.status()).toBeGreaterThanOrEqual(400);
      const after = await readRoadmap(o);
      expect(after.revision).toBe(before.revision);
      expect(after.ranked.rows.map((r) => r.id)).toEqual(before.ranked.rows.map((r) => r.id));
    } finally {
      await o.dispose();
    }
  });

  test('empty-none-paused: a paused project is said in words, and its rows stay movable @protected', async ({
    page,
  }) => {
    const o = await ownerApi();
    try {
      await o.send('post', '/api/projects/STR/pause', { reason: 'Roadmap journey' });
    } finally {
      await o.dispose();
    }
    try {
      await openRoadmap(page, '?project=STR');
      await expect(page.locator('[data-roadmap-paused]')).toContainText('is paused');
      await expect(rowOf(page, F.b)).toContainText('Project paused');
      await expect(
        rowOf(page, F.b).getByRole('button', { name: new RegExp(`^Move later ${F.b}`) }),
      ).not.toHaveAttribute('aria-disabled', 'true');
      await expectAxeClean(page, 'Roadmap, paused project');
    } finally {
      const back = await ownerApi();
      try {
        await back.send('post', '/api/projects/STR/resume', {});
      } finally {
        await back.dispose();
      }
    }
  });

  test('axe-themes: rows, the picker, a conflict and the dragging state are clean in light and dark @protected', async ({
    page,
  }) => {
    await openRoadmap(page);
    await expectAxeClean(page, 'Roadmap, committed and candidates');
    await rowOf(page, F.a)
      .getByRole('button', { name: /^Move to/ })
      .click();
    await expect(page.getByRole('group', { name: `Move ${F.a}` })).toBeVisible();
    await expectAxeClean(page, 'Roadmap, destination picker open');
    await page.keyboard.press('Escape');
    await expect(rowOf(page, F.a).getByRole('button', { name: /^Move to/ })).toBeFocused();
    // A conflict message on screen.
    await rowOf(page, F.b)
      .getByRole('button', { name: /^Move earlier/ })
      .focus();
    await elsewhereMoves(F.d, (await currentOrder())[0]!);
    await staleOnce(page);
    await page.keyboard.press('Enter');
    await expect(live(page)).toHaveText(
      'The order changed. Review the current list and try again.',
    );
    await expectAxeClean(page, 'Roadmap, after a conflict');
    // Mid-drag: handles, the drop bar and the end zone.
    const first = (await shownOrder(page))[0]!;
    const second = (await shownOrder(page))[1]!;
    await dragTo(
      page,
      handleOf(candOf(page, F.cand2), F.cand2),
      await point(rowOf(page, second), 'lower'),
      {
        drop: false,
      },
    );
    await expect(rowOf(page, second)).toHaveAttribute('data-roadmap-drop', 'after');
    await expectAxeClean(page, 'Roadmap, while dragging');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(first).toBeTruthy();
  });

  for (const width of [700, 375]) {
    test(`narrow-stack: at ${width}px the details stack, every move is a button, and nothing spills sideways @protected`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openRoadmap(page);
      const ids = await shownOrder(page);
      const row = rowOf(page, ids[1]!);
      const box = (await row.boundingBox())!;
      const main = (await row.locator('.rm-main').boundingBox())!;
      const actions = (await row.locator('.rm-actions').boundingBox())!;
      // Stacked: the buttons are under the details, not beside them.
      expect(actions.y).toBeGreaterThanOrEqual(main.y + main.height - 1);
      expect(box.width).toBeLessThanOrEqual(width);
      // The Roadmap's own content stays inside the window. (The shell below 1024 px is out of
      // V1 scope: its header icon buttons reach a few px past a 375 px window; known gap.)
      expect(await contentSpill(page), 'Roadmap content past the window edge').toEqual([]);
      const report = await layoutReport(page);
      expect(
        report.overflow.filter((o: string) => !/header\.top|Search or jump|iconbtn/.test(o)),
        'elements outside their container, other than the shell header',
      ).toEqual([]);
      // The keyboard still does everything: move with buttons only.
      await row.getByRole('button', { name: /^Move earlier/ }).scrollIntoViewIfNeeded();
      await row.getByRole('button', { name: /^Move earlier/ }).click();
      await expect(live(page)).toContainText(`${ids[1]} moved to global position 1.`);
      await undo(page).click();
      await expect(live(page)).toContainText('Undone.');
      await expectAxeClean(page, `Roadmap, ${width}px`);
    });
  }

  test('fit-1440: the populated page fits 1440×900 in both themes, with a screenshot @protected', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openRoadmap(page);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await expect(page.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeInViewport();
      await expect(page.locator('[data-roadmap-next]')).toBeInViewport();
      for (const id of await shownOrder(page)) {
        const row = rowOf(page, id!);
        await expect(row).toBeInViewport();
        await expect(row.getByRole('button', { name: /^Move to/ })).toBeInViewport();
      }
      const report = await layoutReport(page);
      expect(report.sideways).toBe(0);
      expect(report.overflow).toEqual([]);
      const scroll = await page.evaluate(() => {
        const main = document.querySelector('#main') ?? document.scrollingElement!;
        return { client: main.clientHeight, scroll: main.scrollHeight, window: innerHeight };
      });
      console.log(`fit-1440 ${theme}: ${JSON.stringify(scroll)}; overflow ${report.overflowCount}`);
      await testInfo.attach(`roadmap-1440x900-${theme}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    }
  });
});
