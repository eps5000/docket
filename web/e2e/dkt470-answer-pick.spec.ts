import { baseURL } from './container';
import { agentToken } from './fixtures/container';
import { askForm, connectAgent, type McpAgent } from './fixtures/mcp';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures';

useSeededContainer();

const captureDir = process.env.DKT679_CAPTURE_DIR;

test('a real lost ticket answer offers its epic lead and clears after the owner chooses', async ({
  ownerPage: page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  let asker: McpAgent | null = await connectAgent('cedar-asker');
  const successor = await connectAgent('cedar-producer');
  try {
    const asked = await asker.call('ask_owner', {
      id: 'RCP-17',
      ...askForm('Which cedar recipe route should the planner use?'),
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Cedar recipe route',
        boundary: 'Owner chooses the route',
      },
    });
    expect(asked.isError, asked.text).toBe(false);
    const questionId = String(asked.structured.question_id);
    const askerId = String((await asker.call('whoami')).structured.session_id);
    await page.goto('/items/RCP-17');
    await page
      .locator('[data-banner="question"]')
      .getByRole('button', { name: /^Answer/ })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Send answer' }).click();
    await asker.close();
    asker = null;
    await fetch(new URL('/mcp', baseURL), {
      method: 'DELETE',
      headers: { 'mcp-session-id': askerId, authorization: `Bearer ${agentToken()}` },
    });
    const claim = await successor.call('claim_lead', {
      id: 'RCP-1',
      agent_label: 'cedar producer',
      workspace: { path: '/worktrees/cedar-producer', branch: 'cedar-producer' },
    });
    expect(claim.isError, claim.text).toBe(false);

    const needs = await page.request.get('/api/needs-you?scope=RCP');
    expect(needs.status()).toBe(200);
    expect((await needs.json()).owner_actions).toContainEqual(
      expect.objectContaining({ sources: expect.arrayContaining([questionId]) }),
    );
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.goto('/items/RCP-1');
      const headline = page.locator('[data-section="epic-header"] [data-epic-headline]');
      await expect(headline).toContainText(
        'The agent that asked you is gone. Who should get your answer?',
      );
      await expectAxeClean(page, `lost ticket answer headline ${theme}`, {
        include: '[data-section="epic-header"]',
        themes: [theme],
      });
      if (captureDir)
        await page.screenshot({ path: `${captureDir}/answer-pick-header-${theme}.png` });
      await headline.getByRole('button', { name: 'Choose' }).click();
      const dialog = page.getByRole('dialog', { name: 'Choose a successor session' });
      await expect(dialog.getByRole('radio', { name: /cedar/ })).toBeVisible();
      await expectAxeClean(page, `lost ticket answer choice ${theme}`, {
        include: '.dlg',
        themes: [theme],
      });
      if (captureDir)
        await page.screenshot({ path: `${captureDir}/answer-pick-choice-${theme}.png` });
      if (theme === 'light') await dialog.getByRole('button', { name: 'Cancel' }).click();
      else {
        const loadedAt = await page.evaluate(() => performance.timeOrigin);
        await dialog.getByRole('radio', { name: /cedar/ }).check();
        await dialog.getByRole('button', { name: /Confirm/ }).click();
        await expect(dialog).toHaveCount(0);
        await expect(headline.getByRole('button', { name: 'Choose' })).toHaveCount(0);
        await expect(headline).toBeFocused();
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(loadedAt);
      }
    }
    const needsAfter = await page.request.get('/api/needs-you?scope=RCP');
    expect((await needsAfter.json()).owner_actions ?? []).not.toContainEqual(
      expect.objectContaining({ sources: expect.arrayContaining([questionId]) }),
    );
    const delivered = await successor.call('get_item', { id: 'RCP-17' });
    expect(delivered.isError, delivered.text).toBe(false);
    expect(delivered.structured.item).toMatchObject({
      open_question: { answer: expect.any(String) },
    });
  } finally {
    await asker?.close();
    await successor.close();
  }
});
