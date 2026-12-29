import { expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('owner confirms the epic reset, children stay put, and planning can restart', async ({
  ownerPage: page,
}) => {
  await page.goto('/items/RCP-1');
  const trigger = page.getByRole('button', { name: 'More actions' });
  await expect(trigger).toBeVisible();
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Back to Planning' }).click();
  const confirm = page.getByRole('group', { name: 'Move RCP-1 back to Planning' });
  await expect(confirm.getByRole('button', { name: 'Keep item' })).toBeFocused();
  await expect(confirm).toContainText('confirm the outcomes');
  await expect(confirm).toContainText(
    'approve every planning document again, including unchanged documents',
  );
  await expect(confirm).toContainText('A verifier must check the tickets again');
  await expect(confirm).toContainText('Open questions on this epic are withdrawn');
  await expect(confirm).toContainText('planner or verifier runs');
  await expect(confirm).toContainText('children keep their statuses');
  await expect(confirm).toContainText('No child can start again until this epic is Ready');
  await expectAxeClean(page, 'DKT-233 epic confirmation', { include: '[data-back-to-planning]' });
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Back to Planning' }).click();
  await confirm.getByRole('button', { name: 'Move to Planning' }).click();
  await expect(page.locator('[data-section="epic-header"] .chip.st-planning')).toBeVisible();
  await page.getByRole('tab', { name: /^Planning/ }).click();
  await expect(
    page.getByRole('region', { name: 'Planning' }).getByRole('button', { name: 'Start planning' }),
  ).toBeVisible();
});

test('owner sees claim and packet effects on ticket pages in both themes', async ({
  ownerPage: page,
}) => {
  for (const [id, effect] of [
    ['RCP-14', 'claim ends'],
    ['RCP-12', 'open review packet is withdrawn'],
  ] as const) {
    await page.goto(`/items/${id}`);
    await page.getByRole('button', { name: 'Back to Planning' }).click();
    const confirm = page.getByRole('group', { name: `Move ${id} back to Planning` });
    await expect(confirm).toContainText(effect);
    await expectAxeClean(page, `DKT-233 ${id} confirmation`, {
      include: '[data-back-to-planning]',
    });
    await confirm.getByRole('button', { name: 'Move to Planning' }).click();
    await expect(page.locator('[data-section="header"] .chip.st-planning')).toBeVisible();
  }
});
