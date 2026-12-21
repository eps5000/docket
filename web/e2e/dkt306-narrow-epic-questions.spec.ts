import {
  test,
  expect,
  expectAxeClean,
  askForm,
  connectAgent,
  resetSeededContainer,
  useSeededContainer,
} from './fixtures/index';
import type { Page } from '@playwright/test';
import type { McpAgent } from './fixtures/mcp';

useSeededContainer();
test.describe.configure({ timeout: 180_000 });
const KEY = process.env.DOCKET_E2E_HOST_CAPABILITY ?? 'docket-e2e-host-capability-only-435';
const WORDS = [
  'Which week should a shared plan open on?',
  'Who may change a shared meal plan?',
  'Should deleted recipes be restorable for thirty days?',
  'Which paper sizes must a printed week plan fit?',
];
const RULE = 'Deleted recipes can be restored for thirty days.';
async function ok(a: McpAgent, n: string, args: Record<string, unknown>) {
  const r = await a.call(n, args);
  expect(r.isError, `${n}: ${r.text}`).toBe(false);
  return r.structured;
}
async function host(page: Page, path: string, data: object, lease?: string) {
  const r = await page.request.post(path, {
    data,
    headers: {
      'x-docket-host-capability': KEY,
      ...(lease ? { 'x-docket-turn-lease': lease } : {}),
    },
  });
  expect(r.status(), await r.text()).toBe(200);
  return r.json();
}
async function startTurn(page: Page, a: McpAgent) {
  await host(page, '/agent/chats/runner-heartbeat', {
    version: 'continuous',
    agents: [{ name: 'codex', state: 'configured' }],
  });
  await page.goto('/items/RCP-1?tab=chat');
  const sent = page.waitForResponse(
    (r) => r.url().endsWith('/api/chats/ch_e_RCP-1/messages') && r.request().method() === 'POST',
  );
  const input = page.getByRole('textbox', { name: /Message the (planner|producer)/ });
  await input.fill('Please ask four decisions for the meal plan.');
  await input.press('Enter');
  const id = String((await (await sent).json()).turn.id);
  const claim = await host(page, `/agent/chats/turns/${id}/claim`, {
    idempotency_key: `continuous-${id}`,
  });
  await host(
    page,
    `/agent/chats/turns/${id}/session`,
    { mcp_session_id: a.sessionId, agent_session_id: `continuous-${id}`, agent: 'codex' },
    String(claim.lease_token),
  );
}
async function set(page: Page) {
  const r = await page.request.get('/api/items/RCP-1/questions');
  expect(r.status()).toBe(200);
  return (await r.json()).set as {
    questions: { id: string; text: string; state: string; answer: { reach: string } | null }[];
  };
}
async function menu(page: Page, ids: string[]) {
  const d = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
  const options = d.getByRole('combobox', { name: 'Go to' }).locator('option');
  await expect(options).toHaveCount(5);
  for (let i = 0; i < 4; i++) {
    await expect(options.nth(i)).toHaveAttribute('value', ids[i]!);
    await expect(options.nth(i)).toContainText(WORDS[i]!);
  }
  const layout = await page.evaluate(() => ({
    innerWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    offenders: [...document.querySelectorAll('*')]
      .map((el) => ({
        tag: el.tagName,
        cls: String((el as HTMLElement).className).slice(0, 100),
        text: (el.textContent ?? '').slice(0, 45),
        right: Math.round(el.getBoundingClientRect().right),
        width: Math.round(el.getBoundingClientRect().width),
      }))
      .filter((x) => x.right > innerWidth + 2)
      .sort((a, b) => b.right - a.right)
      .slice(0, 8),
  }));
  console.log('LAYOUT', JSON.stringify(layout));
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
}
async function controlsFit(page: Page) {
  const bounds = await page.evaluate(() =>
    ['.crumbs', '.tabs', '.tabrow .extra'].map((selector) => {
      const element = document.querySelector(selector)!;
      const rect = element.getBoundingClientRect();
      return { selector, left: rect.left, right: rect.right, viewport: innerWidth };
    }),
  );
  for (const bound of bounds) {
    expect(bound.left, bound.selector).toBeGreaterThanOrEqual(0);
    expect(bound.right, bound.selector).toBeLessThanOrEqual(bound.viewport + 1);
  }
  const tabs = page.getByRole('tablist', { name: 'Epic views' });
  const allTabs = tabs.getByRole('tab');
  await allTabs.first().focus();
  for (let i = 0; i < (await allTabs.count()); i++) {
    await expect(allTabs.nth(i)).toBeFocused();
    await expect(allTabs.nth(i)).toBeInViewport();
    const ring = await allTabs.nth(i).evaluate((el) => {
      const style = getComputedStyle(el);
      const tab = el.getBoundingClientRect();
      const scrollport = el.parentElement!.getBoundingClientRect();
      return {
        visible: el.matches(':focus-visible'),
        width: parseFloat(style.outlineWidth),
        offset: parseFloat(style.outlineOffset),
        left: tab.left,
        right: tab.right,
        stripLeft: scrollport.left,
        stripRight: scrollport.right,
        label: el.textContent,
        top: tab.top >= scrollport.top,
        bottom: tab.bottom <= scrollport.bottom,
      };
    });
    expect(ring.left, ring.label ?? 'tab').toBeGreaterThanOrEqual(ring.stripLeft);
    expect(ring.right, ring.label ?? 'tab').toBeLessThanOrEqual(ring.stripRight);
    expect(ring.visible).toBe(true);
    expect(ring.width).toBeGreaterThanOrEqual(2);
    expect(ring.offset + ring.width).toBeLessThanOrEqual(0);
    expect(ring.top && ring.bottom).toBe(true);
    await page.keyboard.press('ArrowRight');
  }
  await tabs.getByRole('tab', { name: 'Chat' }).focus();
  await page.keyboard.press('Enter');
  const extra = page.getByRole('button', { name: '+ New item in this epic' });
  await extra.focus();
  await expect(extra).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
}
test('continuous mixed questions from chat and epic at 375px', async ({ ownerPage: page }) => {
  await resetSeededContainer();
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.setViewportSize({ width: 375, height: 812 });
  const a = await connectAgent('codex');
  try {
    const run = String(
      (await ok(a, 'claim_lead', { id: 'RCP-1', agent_label: 'continuous-verifier' })).run_id,
    );
    const made = await ok(a, 'create_item', {
      project: 'RCP',
      type: 'Task',
      title: 'Print a week plan',
      epic: 'RCP-1',
      status: 'planning',
    });
    const tied = String((made.item as { id: string }).id);
    await ok(a, 'link_items', { from: 'RCP-17', to: tied, type: 'blocks' });
    await startTurn(page, a);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const q = await ok(a, 'ask_owner', {
        id: i === 0 ? 'RCP-17' : 'RCP-1',
        ...(i === 0 ? {} : { run_id: run }),
        ...askForm(WORDS[i]!),
        reach: i === 0 ? 'ticket' : i === 2 ? 'project' : 'epic',
        ...(i === 2 ? { rule: { text: RULE } } : {}),
      });
      ids.push(String(q.question_id));
    }
    expect((await set(page)).questions.map((q) => q.id)).toEqual(ids);
    await page.goto('/items/RCP-1?tab=chat');
    const card = page
      .getByRole('region', { name: 'Chat messages' })
      .locator('[data-card-kind="questions"]');
    await expect(card).toHaveCount(1);
    const chatButton = card.getByRole('button', { name: 'Answer the questions on RCP-1' });
    await chatButton.focus();
    await page.keyboard.press('Enter');
    await menu(page, ids);
    let d = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
    await expect(d.getByRole('heading', { name: WORDS[0], exact: true })).toBeFocused();
    await expectAxeClean(page, '375px chat questions', { include: '.dlg' });
    await page.keyboard.press('Escape');
    await expect(d).toHaveCount(0);
    await controlsFit(page);
    await expectAxeClean(page, '375px epic page', { include: '.itempage' });
    await page.goto('/items/RCP-1');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expectAxeClean(page, '1440px epic page', { include: '.itempage' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    await page.setViewportSize({ width: 375, height: 812 });
    const header = page.locator('.epic-headline-page');
    const more = header.getByRole('button', { name: 'Show all' });
    if (await more.isVisible()) await more.click();
    const epicButton = header
      .getByTestId('epic-owner-row')
      .filter({ hasText: 'questions for you' })
      .getByRole('button', { name: 'Answer' });
    await epicButton.focus();
    await page.keyboard.press('Enter');
    await menu(page, ids);
    d = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
    await expect(d.getByRole('heading', { name: WORDS[0], exact: true })).toBeFocused();
    await expectAxeClean(page, '375px epic questions', { include: '.dlg' });
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const words of WORDS)
      await expect(d.getByText(words, { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1440,
    );
    await expectAxeClean(page, '1440px epic questions', { include: '.dlg' });
    await page.setViewportSize({ width: 375, height: 812 });
    await menu(page, ids);
    const save = d.getByRole('button', { name: 'Save and next' });
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(d.getByRole('heading', { name: WORDS[1], exact: true })).toBeFocused();
    await d.getByRole('radio', { name: /None of these/ }).focus();
    await page.keyboard.press('Space');
    await d.getByLabel('What do you want instead? (optional)').focus();
    await page.keyboard.type('Ask the other household members.');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(d.getByRole('heading', { name: WORDS[2], exact: true })).toBeFocused();
    await expect(d.locator('.qw-rule')).toContainText(RULE);
    await d
      .getByRole('group', { name: 'Your choice' })
      .getByRole('radio', { name: /In the URL/ })
      .focus();
    await page.keyboard.press('Space');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(d.getByRole('heading', { name: WORDS[3], exact: true })).toBeFocused();
    await d.getByRole('button', { name: 'Answer later…' }).focus();
    await page.keyboard.press('Enter');
    const picker = d.getByRole('combobox', { name: 'Ask me again when this ticket is next' });
    await expect(picker).toBeFocused();
    await expect(picker.locator('option')).toHaveText([`${tied} Print a week plan`]);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    // The keyboard event starts an async save; wait for Docket's persisted state.
    await expect
      .poll(async () => (await set(page)).questions.find((q) => q.id === ids[3])?.state)
      .toBe('waiting');
    const after = await set(page);
    expect(after.questions.slice(0, 3).map((q) => q.answer?.reach)).toEqual([
      'ticket',
      'epic',
      'project',
    ]);
    console.log(
      'MIXED',
      JSON.stringify({
        ids,
        tied,
        states: after.questions.map((q) => q.state),
        reaches: after.questions.map((q) => q.answer?.reach),
      }),
    );
    await page.keyboard.press('Escape');
    const b = await connectAgent('claude');
    try {
      await ok(b, 'claim_lead', { id: 'RCP-17', agent_label: 'continuous-blocker' });
    } finally {
      await b.close();
    }
    const needed = await set(page);
    expect(needed.questions.find((q) => q.id === ids[3])?.state).toBe('needed');
    console.log(
      'REACTIVATED',
      JSON.stringify({ id: ids[3], state: needed.questions.find((q) => q.id === ids[3])?.state }),
    );
  } finally {
    await a.close();
  }
});
