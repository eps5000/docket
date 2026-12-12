import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('an owner action error toast copies the complete message and code', async ({
  ownerPage: page,
  agent,
}) => {
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Bug',
    title: 'Synthetic copy error target',
    status: 'planning',
    outcome_md: 'Ready for an owner Done action.',
    acceptance: ['Ready for an owner Done action.'],
    shared: 'none',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;

  await page.goto(`/items/${id}`);
  await page.getByRole('button', { name: 'Move to Ready' }).click();
  await page.getByLabel('Owner override reason').fill('Synthetic error-copy journey.');
  await page.getByRole('button', { name: 'Override and move to Ready' }).click();
  const claimed = await agent.call('claim_lead', { id, agent_label: 'copy-error-test' });
  expect(claimed.isError, claimed.text).toBe(false);
  await page.reload();

  const message =
    'The decision record could not be saved: decision_records_decision_md. Keep this complete explanation when asking an agent for help.';
  const code = 'validation';
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route(`**/api/items/${id}`, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 422, json: { error: { code, message } } })
      : route.continue(),
  );
  await page.getByRole('button', { name: 'Mark Done' }).click();
  const dialog = page.getByRole('dialog', { name: `Mark ${id} Done?` });
  await dialog
    .getByRole('textbox', { name: 'Owner override reason' })
    .fill('Synthetic rejected Done action.');
  await dialog.getByRole('button', { name: 'Mark Done' }).click();

  const alert = page.getByRole('alert').filter({ hasText: message });
  await expect(alert).toBeVisible();
  const copy = alert.getByRole('button', { name: 'Copy error' });
  await expect(copy).toBeVisible();
  await copy.click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${message} (${code})`);
  await expect(alert).toContainText('Copied');

  await copy.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${message} (${code})`);
  await expectAxeClean(page, 'persistent error toast');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.waitForTimeout(3500);
  await expect(alert).toBeVisible();
  await alert.getByRole('button', { name: 'Dismiss error' }).click();
  await expect(alert).toHaveCount(0);
});
