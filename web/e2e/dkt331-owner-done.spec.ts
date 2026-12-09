import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('owner confirms no-packet Bug Done, sees the override and can Undo', async ({
  ownerPage: page,
  agent,
}) => {
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Bug',
    title: 'Synthetic no-packet Bug',
    status: 'planning',
    outcome_md: 'The defect is resolved.',
    acceptance: ['The defect is resolved.'],
    shared: 'none',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;

  await page.goto(`/items/${id}`);
  await page.getByRole('button', { name: 'Move to Ready' }).click();
  await page.getByLabel('Owner override reason').fill('Manual reproduction accepted.');
  await page.getByRole('button', { name: 'Override and move to Ready' }).click();
  await expect(page.locator('[data-section="header"] .chip.st-ready')).toBeVisible();

  const claimed = await agent.call('claim_lead', { id, agent_label: 'bug-fixer' });
  expect(claimed.isError, claimed.text).toBe(false);
  await page.reload();
  const trigger = page.getByRole('button', { name: 'Mark Done' });
  await expect(trigger).toBeVisible();
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: `Mark ${id} Done?` });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(dialog).toContainText('bug-fixer');
  await expect(dialog).toContainText('Undo cannot revive');
  await expectAxeClean(page, 'DKT-331 Done dialog');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(page.locator('[data-section="header"] .chip.st-progress')).toBeVisible();

  await trigger.click();
  const confirm = dialog.getByRole('button', { name: 'Mark Done' });
  await expect(confirm).toBeDisabled();
  await dialog
    .getByRole('textbox', { name: 'Owner override reason' })
    .fill('Owner accepts the manual check.');
  await confirm.click();
  await expect(page.locator('[data-section="header"] .chip.st-done')).toBeVisible();
  const toast = page.locator('.toast').filter({ hasText: `Marked ${id} Done` });
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('[data-section="header"] .chip.st-progress')).toBeVisible();
});
