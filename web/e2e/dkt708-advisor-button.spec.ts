import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures';

useSeededContainer();

const shots = process.env.DOCKET_708_SHOTS_DIR;
if (shots) mkdirSync(shots, { recursive: true });

test('All projects Advisor chooses a project, names unread replies, and works in both themes', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/chats/ch_a_RCP/status', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        unread_count: 1,
        runner: {
          version: 'fake',
          last_seen_at: new Date().toISOString(),
          agents: [{ name: 'Codex', state: 'ready' }],
        },
      },
    });
  });
  await page.goto('/');
  const advisor = page.getByRole('button', { name: /Advisor/ });
  await expect(advisor).toBeVisible();
  await expect(advisor.locator('.sr')).toHaveText('(new reply)');

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    if (shots) await page.screenshot({ path: join(shots, `header-${theme}.png`) });
    await advisor.click();
    const menu = page.getByRole('menu', { name: 'Choose a project for Advisor' });
    await expect(menu).toBeVisible();
    const first = menu.getByRole('menuitem').first();
    const recipe = menu.getByRole('menuitem', { name: /Recipe App.*new reply/ });
    await expect(first).toBeFocused();
    if (shots) await page.screenshot({ path: join(shots, `menu-${theme}.png`) });
    await expectAxeClean(page, `Advisor project menu ${theme}`, { themes: [theme] });
    await page.keyboard.press('End');
    await page.keyboard.press('Home');
    await expect(first).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(advisor).toBeFocused();
    await expect(menu).toBeHidden();
    await advisor.click();
    await recipe.click();
    const panel = page.getByRole('complementary', { name: 'Advisor · RCP' });
    await expect(panel).toBeVisible();
    await expect(page.locator('.scopebtn')).toContainText('Recipe App');
    if (shots) await page.screenshot({ path: join(shots, `panel-${theme}.png`) });
    await expectAxeClean(page, `Advisor opened ${theme}`, { themes: [theme] });
    await panel.getByRole('button', { name: 'Close' }).click();
    await page.locator('.scopebtn').click();
    await page.getByRole('menuitemradio', { name: /All projects/ }).click();
  }
});

test('one project opens directly and no project explains what is needed', async ({
  ownerPage: page,
}) => {
  await page.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        projects: data.projects.filter((project: { key: string }) => project.key === 'RCP'),
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Advisor' }).click();
  await expect(page.getByRole('complementary', { name: 'Advisor · RCP' })).toBeVisible();

  await page.unroute('**/api/bootstrap');
  await page.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, projects: [] } });
  });
  await page.evaluate(() => sessionStorage.setItem('docket.scope', 'all'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Advisor' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Advisor needs a project first.' }),
  ).toBeVisible();
  await expect(page.getByRole('menu', { name: 'Choose a project for Advisor' })).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, 'no-project.png') });
  await expectAxeClean(page, 'Advisor with no project');
});
