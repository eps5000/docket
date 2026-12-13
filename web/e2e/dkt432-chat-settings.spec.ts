import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('Settings Chats fits 1440x900, shows the install command and weekly cost, and passes axe in both themes', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/projects/DOC/chat-settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, runner: null } });
  });
  await page.route('**/api/projects/DOC/chats/cost', (route) =>
    route.fulfill({
      json: {
        weeks: [
          {
            week_start: '2026-12-07',
            advisor_usd: 0.25,
            epic_usd: 0.5,
            turns: 3,
            estimated_usd: 0.75,
          },
        ],
      },
    }),
  );
  await page.goto('/settings#chats');
  await expect(page.getByRole('tab', { name: 'Chats' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Runner not running')).toBeVisible();
  await expect(
    page.getByText(
      'powershell -NoProfile -ExecutionPolicy Bypass -File .\\tools\\docket-chats\\manage.ps1 -Action Install',
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy command' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Chat cost' })).toBeVisible();
  await expect(page.getByRole('row', { name: /2026-12-07/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1441);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `Settings Chats ${theme}`);
  }
});
