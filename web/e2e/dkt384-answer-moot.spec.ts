import { askForm, connectAgent } from './fixtures/mcp';
import { expect, expectAxeClean, resetSeededContainer, test } from './fixtures/index';

test.beforeEach(async () => {
  test.setTimeout(120_000);
  await resetSeededContainer();
});

test('released lead answer names next claimant and owner can mark it moot', async ({
  ownerPage: page,
}) => {
  const agent = await connectAgent('codex');
  try {
    const claimed = await agent.call('claim_lead', { id: 'RCP-17', agent_label: 'builder' });
    expect(claimed.isError, claimed.text).toBe(false);
    const runId = String(claimed.structured.run_id);
    const asked = await agent.call('ask_owner', {
      id: 'RCP-17',
      run_id: runId,
      ...askForm('Which nutrition basis should the card use?'),
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Nutrition basis',
        boundary: 'Owner chooses how to present nutrition',
      },
    });
    expect(asked.isError, asked.text).toBe(false);
    const questionId = String(asked.structured.question_id);

    await page.goto('/items/RCP-17');
    await page
      .locator('[data-banner="question"]')
      .getByRole('button', { name: /^Answer/ })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Send answer' }).click();
    await expect(page.locator('.answered')).toContainText('Answer not yet delivered');

    const released = await agent.call('release_lead', {
      id: 'RCP-17',
      run_id: runId,
      reason: 'Handoff.',
    });
    expect(released.isError, released.text).toBe(false);
    await page.reload();
    const banner = page.locator('.answered');
    await expect(banner).toContainText('Delivered to the next agent who claims RCP-17.');
    await expect(banner).not.toContainText('Answer not yet delivered');
    await expectAxeClean(page, 'next claimant answer banner', { include: '.answered' });
    await banner.getByRole('button', { name: 'Mark answer moot' }).click();
    const dialog = page.getByRole('dialog', { name: 'Mark answer moot' });
    await dialog.getByRole('textbox', { name: 'Reason' }).fill('The dependent task is done.');
    await expectAxeClean(page, 'moot answer dialog', { include: '.dlg' });
    await dialog.getByRole('button', { name: 'Mark moot' }).click();
    await expect(banner).toHaveCount(0);
    const item = await page.request.get('/api/items/RCP-17');
    expect(await item.json()).toMatchObject({
      answer_unread: false,
      item: { open_question: null },
    });
    const status = await page.request.get(`/api/questions/${questionId}/successor`);
    expect(await status.json()).toMatchObject({ status: 'withdrawn' });
  } finally {
    await agent.close();
  }
});
