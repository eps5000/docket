import { mkdirSync } from 'node:fs';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures';

useSeededContainer();

const pictures = process.env.DKT723_CAPTURE_DIR;

test('empty Advisor and epic chats have no earlier button in both themes', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const capture = async (name: string) => {
    if (!pictures) return;
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}` });
  };

  await page.goto('/work');
  await page.locator('.scopebtn').click();
  await page.getByRole('menuitemradio', { name: 'Recipe App' }).click();
  await page.getByRole('button', { name: 'Advisor' }).click();
  const advisor = page.getByRole('complementary', { name: 'Advisor · RCP' });
  await expect(advisor.getByText('Start a chat with the advisor.')).toBeVisible();
  await expect(advisor.getByRole('button', { name: 'Show earlier messages' })).toHaveCount(0);
  await expectAxeClean(page, 'empty Advisor without earlier messages');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await capture(`advisor-empty-${theme}.png`);
  }

  await page.goto('/items/RCP-2?tab=chat');
  const epic = page.locator('.chat-view-epic');
  await expect(epic.getByText('Start a chat with the planner.')).toBeVisible();
  await expect(epic.getByRole('button', { name: 'Show earlier messages' })).toHaveCount(0);
  await expectAxeClean(page, 'empty epic chat without earlier messages');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await capture(`epic-empty-${theme}.png`);
  }
});
