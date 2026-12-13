import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('project Advisor persists across pages, saves dated memory, and opens a linked message', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/work');
  await page.locator('.scopebtn').click();
  await page.getByRole('menuitemradio', { name: 'Recipe App' }).click();
  await page.getByRole('button', { name: /Advisor/ }).click();
  const panel = page.getByRole('complementary', { name: /Advisor · RCP/ });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.getByRole('button', { name: 'Advisor' })).toBeFocused();
  await page.getByRole('button', { name: 'Advisor' }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1441);
  await expect(panel.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  await panel.getByRole('tab', { name: 'Memory' }).click();
  await panel.getByRole('button', { name: 'Add an entry' }).click();
  await panel.getByRole('textbox', { name: 'Fact' }).fill('RCP-1 needs review');
  await panel.getByRole('textbox', { name: 'Source' }).fill('owner');
  await panel.getByLabel('Date').fill('2026-12-12');
  await panel.getByRole('button', { name: 'Save memory' }).click();
  await expect(panel.getByText(/RCP-1 needs review/)).toBeVisible();
  await panel.getByRole('button', { name: /Edit: RCP-1 needs review/ }).click();
  await panel.getByRole('textbox', { name: 'Fact' }).fill('RCP-1 review corrected');
  await panel.getByRole('textbox', { name: 'Source' }).fill('owner correction');
  await panel.getByLabel('Date').fill('2026-12-11');
  await panel.getByRole('button', { name: 'Save memory' }).click();
  await panel.getByRole('button', { name: 'Remove' }).click();
  await expect(panel.getByText('RCP-1 review corrected')).toBeHidden();
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(panel.getByText('RCP-1 review corrected')).toBeVisible();
  await expect(panel.getByText('Version 4 · 1 entries')).toBeVisible();
  await panel.getByRole('tab', { name: 'Chat' }).click();
  await panel.getByRole('tab', { name: 'Memory' }).click();
  await expect(panel.getByText('RCP-1 review corrected')).toBeVisible();
  await expect(panel.getByText('owner correction · 2026-12-11')).toBeVisible();
  await page.getByRole('link', { name: 'Roadmap' }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Memory' })).toHaveAttribute('aria-selected', 'true');
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `Advisor panel ${theme}`);
  }
  const chatResponse = await page.request.get('/api/projects/RCP/chats/advisor');
  const chatData = await chatResponse.json();
  await page.route('**/api/projects/RCP/chats/advisor', async (route) => {
    await route.fulfill({
      json: {
        ...chatData,
        messages: [
          {
            id: 'cm_source',
            chat_id: 'ch_a_RCP',
            author: 'owner',
            turn_id: null,
            kind: 'text',
            body: 'Source decision words',
            ref_json: null,
            created_at: new Date().toISOString(),
          },
          ...chatData.messages,
        ],
      },
    });
  });
  await page.evaluate(() => sessionStorage.setItem('docket.scope', 'all'));
  await page.goto('/projects/RCP/decisions?advisor=open&message=cm_source');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.locator('[data-message-id="cm_source"]')).toHaveClass(/highlight/);
  await panel.getByRole('tab', { name: 'Memory' }).click();
  await expect(panel.getByRole('tab', { name: 'Memory' })).toHaveAttribute('aria-selected', 'true');
  await panel.getByRole('button', { name: 'Close' }).click();
  const statusResponse = await page.request.get('/api/chats/ch_a_RCP/status');
  const statusData = await statusResponse.json();
  await page.route('**/api/chats/ch_a_RCP/status', (route) =>
    route.fulfill({ json: { ...statusData, unread_count: 1 } }),
  );
  await page.evaluate(() => sessionStorage.setItem('docket.scope', 'all'));
  await page.goto('/projects/RCP/decisions');
  const advisor = page.getByRole('button', { name: 'Advisor (new reply)' });
  await expect(advisor).toBeVisible();
  await expect(advisor.locator('.sr')).toHaveText('(new reply)');
  await advisor.click();
  await expect(panel).toBeVisible();
});
