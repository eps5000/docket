import { mkdirSync } from 'node:fs';
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

const pictures = process.env.DKT706_CAPTURE_DIR;

test('Advisor draft survives project changes, panel tabs and reload in its own chat', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const posted: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/chats\/[^/]+\/messages$/.test(request.url()))
      posted.push(request.url());
  });
  const scope = async (name: string) => {
    await page.locator('.scopebtn').click();
    await page.getByRole('menuitemradio', { name }).click();
  };
  const open = async (project: string) => {
    const panel = page.getByRole('complementary', { name: `Advisor · ${project}` });
    if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Advisor' }).click();
    await expect(panel).toBeVisible();
    return panel;
  };
  const capture = async (name: string) => {
    if (!pictures) return;
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}` });
  };

  await page.goto('/work');
  await scope('Recipe App');
  const rcp = await open('RCP');
  const rcpBox = rcp.getByRole('textbox', { name: 'Message the advisor' });
  await rcpBox.fill('Draft for Recipe App, still unsent.');
  await capture('rcp-before-switch.png');
  await rcp.getByRole('button', { name: 'Close' }).click();
  await open('RCP');
  await expect(rcpBox).toHaveValue('Draft for Recipe App, still unsent.');
  await rcp.getByRole('tab', { name: 'Memory' }).click();
  await rcp.getByRole('tab', { name: 'Chat' }).click();
  await expect(rcpBox).toHaveValue('Draft for Recipe App, still unsent.');

  await scope('Docs Site');
  const doc = await open('DOC');
  const docBox = doc.getByRole('textbox', { name: 'Message the advisor' });
  await expect(docBox).toHaveValue('');
  await docBox.fill('A separate Docs Site draft.');
  await capture('doc-separate-draft.png');

  await scope('All projects');
  await scope('Recipe App');
  await open('RCP');
  await expect(rcpBox).toHaveValue('Draft for Recipe App, still unsent.');
  await capture('rcp-after-project-switch.png');
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => {
      document.body.dataset.theme = value;
    }, theme);
    await expectAxeClean(page, `Advisor draft after project switch ${theme}`);
    await capture(`rcp-after-project-switch-${theme}.png`);
  }

  await page.reload();
  await open('RCP');
  await expect(rcpBox).toHaveValue('Draft for Recipe App, still unsent.');
  await capture('rcp-after-reload.png');
  expect(posted).toEqual([]);
});

test('epic drafts stay with their own epic', async ({ ownerPage: page }) => {
  await page.goto('/items/RCP-2?tab=chat');
  const planner = page.getByRole('textbox', { name: 'Message the planner' });
  await planner.fill('Plan the pantry epic.');
  await page.goto('/items/RCP-1?tab=chat');
  await expect(page.getByRole('textbox', { name: 'Message the producer' })).toHaveValue('');
  await page.goto('/items/RCP-2?tab=chat');
  await expect(planner).toHaveValue('Plan the pantry epic.');
});
