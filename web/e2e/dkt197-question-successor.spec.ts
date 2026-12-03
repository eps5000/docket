import { baseURL } from './container';
import { agentToken } from './fixtures/container';
import { askForm, connectAgent, type McpAgent } from './fixtures/mcp';
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('lost asking session: pick, undo, re-pick and one private delivery', async ({
  ownerPage: page,
}) => {
  let asker: McpAgent | null = await connectAgent('claude');
  const successor = await connectAgent('codex');
  const other = await connectAgent('other');
  try {
    const asked = await asker.call('ask_owner', {
      id: 'RCP-17',
      ...askForm('Where should the week live?'),
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Week location',
        boundary: 'Owner chooses persistence',
      },
    });
    expect(asked.isError, asked.text).toBe(false);
    const questionId = String(asked.structured.question_id);
    const askerId = String((await asker.call('whoami')).structured.session_id);
    const successorId = String((await successor.call('whoami')).structured.session_id);

    await page.goto('/items/RCP-17');
    await page
      .locator('[data-banner="question"]')
      .getByRole('button', { name: /^Answer/ })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Send answer' }).click();
    await expect(page.locator('.answered')).toContainText('Answer not yet delivered');
    await asker.close();
    asker = null;
    await fetch(new URL('/mcp', baseURL), {
      method: 'DELETE',
      headers: { 'mcp-session-id': askerId, authorization: `Bearer ${agentToken()}` },
    });
    const claimed = await successor.call('claim_lead', {
      id: 'RCP-17',
      agent_label: 'successor agent',
      workspace: { path: '/worktrees/recipe-successor', branch: 'successor' },
    });
    expect(claimed.isError, claimed.text).toBe(false);

    const read = await page.request.get(`/api/questions/${questionId}/successor`);
    expect(read.status()).toBe(200);
    const body = await read.text();
    expect(body).not.toContain(askerId);
    expect(body).not.toContain(successorId);
    expect(JSON.parse(body).status).toBe('lost');
    await page.reload();
    const banner = page.locator('.answered');
    await expect(banner).toContainText('Asking session lost');
    await expect(banner).toContainText('claude');
    await expectAxeClean(page, 'lost session banner', { include: '.answered' });

    for (let pick = 0; pick < 2; pick++) {
      await banner.getByRole('button', { name: 'Choose successor' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('radio', { name: /codex/ })).toBeVisible();
      await expectAxeClean(page, 'successor dialog', { include: '.dlg' });
      await dialog.getByRole('radio', { name: /codex/ }).check();
      await dialog.getByRole('button', { name: /Confirm successor agent/ }).click();
      await expect(dialog).toHaveCount(0);
      if (pick === 0) {
        const toast = page.locator('.toast').filter({ hasText: 'Confirmed successor agent' });
        await toast.getByRole('button', { name: 'Undo' }).click();
        await expect(banner.getByRole('button', { name: 'Choose successor' })).toBeVisible();
      }
    }
    expect((await other.call('get_item', { id: 'RCP-17' })).structured.item).toMatchObject({
      open_question: { answer: null },
    });
    expect((await successor.call('get_item', { id: 'RCP-17' })).structured.item).toMatchObject({
      open_question: { answer: expect.stringContaining('In the URL') },
    });
    expect((await successor.call('get_item', { id: 'RCP-17' })).structured.item).toMatchObject({
      open_question: null,
    });
  } finally {
    await asker?.close();
    await successor.close();
    await other.close();
  }
});
