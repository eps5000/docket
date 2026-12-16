/**
 * When the agent that asked has ended, its open question says that the next
 * agent on the item gets the answer (DKT-656, epic DKT-306; FR-018; UI_SPEC
 * §6.3). Axe in both themes. All content is synthetic.
 */
import {
  askForm,
  connectAgent,
  expect,
  expectAxeClean,
  resetSeededContainer,
  test,
  useSeededContainer,
} from './fixtures/index';

useSeededContainer();
test.describe.configure({ timeout: 90_000 });

const FIRST = 'Who may change a shared meal plan?';
const SECOND = 'What happens to a shared plan when its maker leaves?';

test('the question stays, and says the next agent gets the answer', async ({ ownerPage: page }) => {
  await resetSeededContainer();
  await page.unroute('**/api/needs-you**');
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  await page.setViewportSize({ width: 1440, height: 900 });
  const codex = await connectAgent('codex');
  try {
    const claimed = await codex.call('claim_lead', { id: 'RCP-1', agent_label: 'e2e-656-gone' });
    expect(claimed.isError, claimed.text).toBe(false);
    const run_id = claimed.structured.run_id as string;
    for (const question of [FIRST, SECOND]) {
      const asked = await codex.call('ask_owner', {
        id: 'RCP-1',
        run_id,
        ...askForm(question),
        gap: {
          kind: 'non_action',
          category: 'product_behavior',
          choice: question,
          boundary: 'Owner decision on the meal planner',
        },
      });
      expect(asked.isError, asked.text).toBe(false);
    }
    await page.goto('/needs-you');
    await page.getByRole('button', { name: 'Answer the questions on RCP-1' }).click();
    const dialog = page.getByRole('dialog', { name: /^Questions on RCP-1 / });
    await expect(dialog.getByRole('heading', { level: 3, name: FIRST })).toBeFocused();
    await expect(dialog).not.toContainText('no longer working');

    const released = await codex.call('release_lead', {
      id: 'RCP-1',
      run_id,
      reason: 'Done for today.',
    });
    expect(released.isError, released.text).toBe(false);
    await expect(dialog).toContainText('The agent that asked is no longer working');
    await expect(dialog).toContainText('The next agent on RCP-1 gets your answer.');
    await expect(dialog.getByRole('button', { name: 'Save and next' })).toBeVisible();
    await expectAxeClean(page, 'the agent that asked has ended', { include: '.dlg' });
  } finally {
    await codex.close();
  }
});
