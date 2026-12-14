import {
  connectAgent,
  expect,
  expectAxeClean,
  test,
  unlock,
  useSeededContainer,
} from './fixtures/index';

useSeededContainer();

test('epic actions and agent panel use the menu and Activity in both themes', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/items/RCP-1');
  const header = page.locator('[data-section="epic-header"]');
  const trigger = header.getByRole('button', { name: 'More actions' });
  await expect(header.getByRole('button', { name: 'Back to Planning' })).toHaveCount(0);
  await expect(page.locator('[data-agent-bar]')).toHaveCount(0);
  await trigger.click();
  const menu = page.getByRole('menu', { name: 'More actions' });
  await expect(menu.getByRole('menuitem', { name: 'Back to Planning' })).toBeFocused();
  await expect(menu.getByRole('menuitem', { name: 'Cancel item…' })).toBeVisible();
  await expectAxeClean(page, 'DKT-470 epic menu');
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Cancel item…' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();

  await trigger.click();
  await menu.getByRole('menuitem', { name: 'Cancel item…' }).click();
  await expect(menu).toHaveCount(0);
  const cancel = page.getByRole('group', { name: 'Cancel RCP-1' });
  await expect(cancel.getByRole('button', { name: 'Keep item' })).toBeFocused();
  await expectAxeClean(page, 'DKT-470 epic cancel confirmation');
  await cancel.getByRole('button', { name: 'Keep item' }).click();
  await expect(trigger).toBeFocused();

  const agent = await connectAgent('codex');
  try {
    const claim = await agent.call('claim_lead', {
      id: 'RCP-1',
      agent_label: 'epic-menu-producer',
      producer: 'codex-producer',
    });
    expect(claim.isError, claim.text).toBe(false);
    await page.reload();
    await expect(header.getByRole('link', { name: 'Agents on it' })).toHaveCount(0);
    await page.goto('/items/RCP-1?tab=activity#agent-panel');
    await expect(page).toHaveURL(/\/items\/RCP-1\?tab=activity#agent-panel$/);
    const panel = page.getByRole('region', { name: 'Lead agent' });
    await expect(panel).toBeVisible();
    await expect(panel).toHaveCount(1);
    await expect(page.locator('[data-agent-bar]')).toHaveCount(1);
    await expectAxeClean(page, 'DKT-470 epic Activity');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  } finally {
    await agent.close();
  }
});

test('the epic menu opens and its action responds to touch', async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: process.env.DOCKET_BASE_URL ?? 'http://127.0.0.1:7420',
    viewport: { width: 1440, height: 900 },
    hasTouch: true,
  });
  try {
    await unlock(context);
    const page = await context.newPage();
    await page.goto('/items/RCP-1');
    await page.getByRole('button', { name: 'More actions' }).tap();
    await page.getByRole('menuitem', { name: 'Back to Planning' }).tap();
    const confirm = page.getByRole('group', { name: 'Move RCP-1 back to Planning' });
    await expect(confirm.getByRole('button', { name: 'Keep item' })).toBeVisible();
    await confirm.getByRole('button', { name: 'Keep item' }).tap();
    await expect(confirm).toHaveCount(0);
  } finally {
    await context.close();
  }
});
