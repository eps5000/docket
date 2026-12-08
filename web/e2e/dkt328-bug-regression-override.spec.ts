import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('the owner can explain a Bug regression override at Ready and Done', async ({
  ownerPage: page,
  agent,
}) => {
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Bug',
    title: 'Synthetic Bug with manual reproduction',
    status: 'planning',
    outcome_md: 'The defect is fixed.',
    acceptance: ['The defect no longer occurs.'],
    shared: 'none',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;

  await page.goto(`/items/${id}`);
  await page.getByRole('button', { name: 'Move to Ready' }).click();
  await expect(page.getByLabel('Owner override reason')).toBeVisible();
  await expectAxeClean(page, 'Bug Ready override', { include: '[data-section="header"]' });
  await page.getByLabel('Owner override reason').fill('Owner reviewed a manual reproduction.');
  await page.getByRole('button', { name: 'Override and move to Ready' }).click();

  await expect(page.getByRole('button', { name: 'Close Bug' })).toBeVisible();
  await page.getByRole('button', { name: 'Close Bug' }).click();
  await expect(page.getByLabel('Owner override reason')).toBeVisible();
  await expectAxeClean(page, 'Bug Done override', { include: '[data-section="header"]' });
  await page.getByLabel('Owner override reason').fill('Owner accepted the manual verification.');
  await page.getByRole('button', { name: 'Override and close Bug' }).click();
  await expect(page.getByText('Done', { exact: true })).toBeVisible();
});
