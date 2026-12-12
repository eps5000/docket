import { execFileSync } from 'node:child_process';
import { askForm, connectAgent } from './fixtures/mcp';
import { CONTAINER } from './fixtures/container';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('epic and No epic show ticket actions above tabs in both themes at 1440x900', async ({
  ownerPage: page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  // Make the sample's loose ticket an old, unattended in-progress item. The
  // server computes its real idle-ticket problem from records, not a stub.
  const script =
    "const D=require('better-sqlite3');const db=new D('/data/docket.db');" +
    "db.prepare(\"UPDATE items SET status='progress', updated_at='2020-01-01T00:00:00.000Z' WHERE id='RCP-20'\").run();" +
    "db.prepare(\"UPDATE events SET at='2020-01-01T00:00:00.000Z' WHERE item_id='RCP-20'\").run();db.close();";
  execFileSync('docker', ['exec', '-w', '/app/server', CONTAINER, 'node', '-e', script]);
  const agent = await connectAgent('dkt401-fixture');
  try {
    const asked = await agent.call('ask_owner', {
      id: 'RCP-20',
      ...askForm('Should offline mode keep the last recipe?'),
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Offline recipe persistence',
        boundary: 'Owner chooses whether offline mode remembers the recipe',
      },
    });
    expect(asked.isError, asked.text).toBe(false);
    // The new question is an activity event; age the fixture record again so
    // the unattended ticket remains a real computed Needs you problem.
    execFileSync('docker', ['exec', '-w', '/app/server', CONTAINER, 'node', '-e', script]);
    const seeded = (await (await page.request.get('/api/projects/RCP/no-epic')).json()) as {
      rollup: { rows: { kind: string; item_id: string }[] };
    };
    expect(seeded.rollup.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'question', item_id: 'RCP-20' }),
        expect.objectContaining({ kind: 'problem', item_id: 'RCP-20' }),
      ]),
    );
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.goto('/items/RCP-1');
      const section = page.getByRole('region', { name: 'Across its tickets' });
      await expect(section).toBeVisible();
      const tabRow = page.getByRole('tab', { name: /^Map/ });
      const tabBox = await tabRow.boundingBox();
      expect(tabBox).not.toBeNull();
      expect(tabBox!.y + tabBox!.height).toBeLessThanOrEqual(900);
      await expect(section.getByRole('link', { name: /Open packet/ }).first()).toHaveAttribute(
        'href',
        /review/,
      );
      await expectAxeClean(page, 'Epic roll-up', { themes: [theme] });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        1440,
      );
      await section
        .getByRole('link', { name: /Open packet/ })
        .first()
        .click();
      await expect(page).toHaveURL(/\/review\/RCP-/);

      await page.goto('/items/RCP-14');
      await expect(page.locator('a.epiclink')).toHaveAttribute(
        'href',
        '/items/RCP-1#across-tickets',
      );

      await page.goto('/projects/RCP/no-epic');
      await expect(page.getByRole('heading', { name: 'No epic' })).toBeVisible();
      const loose = page.getByRole('region', { name: 'Across its tickets' });
      await expect(loose.getByText('Offline mode spike').first()).toBeVisible();
      await expectAxeClean(page, 'No epic roll-up', { themes: [theme] });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        1440,
      );
      await loose.getByRole('link', { name: 'Answer' }).click();
      await expect(page).toHaveURL(/\/items\/RCP-20$/);
      await page
        .locator('[data-banner="question"]')
        .getByRole('button', { name: /^Answer/ })
        .click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Should offline mode keep the last recipe?');
      await dialog.getByRole('button', { name: 'Cancel' }).click();

      await page.goto('/projects/RCP/no-epic');
      await page
        .getByRole('region', { name: 'Across its tickets' })
        .getByRole('link', { name: 'Open problem' })
        .click();
      await expect(page).toHaveURL(/\/items\/RCP-20\?problem=idle_ticket%3ARCP-20$/);
      await expect(page.locator('[data-problem="idle_ticket"]')).toBeVisible();
    }
  } finally {
    await agent.close();
  }
});
