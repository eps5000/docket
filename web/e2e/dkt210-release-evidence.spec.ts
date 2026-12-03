import { expect, expectAxeClean, test } from './fixtures';

const evidence =
  'https://ci.example.test/runs/very-long-evidence-reference/with-a-path-that-must-wrap-within-the-release-check-row '.repeat(
    3,
  );

test('Release checks keep their text and state above long evidence at desktop and phone widths', async ({
  page,
}) => {
  await page.route('**/api/items/RCP-1', async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const data = await response.json();
    data.epic_release = { on: 'epic', release: null, gates: [] };
    data.item.checklist.checks = [
      {
        id: 'coverage',
        text: 'Coverage confirms every release path was exercised',
        state: 'pass',
        evidence,
        provenance: 'ci',
        after_review: false,
        added_by: 'agent',
      },
      {
        id: 'journey',
        text: 'Integrated journey completes from planning through release',
        state: 'pass',
        evidence,
        provenance: 'ci',
        after_review: false,
        added_by: 'agent',
      },
    ];
    data.item.checklist.work = [
      { id: 'journey-step', text: 'Smoke journey through the release', state: 'done' },
    ];
    await route.fulfill({ response, json: data });
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/items/RCP-1?tab=release');
    const section = page.locator('[data-section="epic-release-checks"]');
    await expect(section).toBeVisible();
    for (const id of ['coverage', 'journey']) {
      const row = section.locator(`[data-release-check="${id}"]`);
      const checkText = row.locator('[data-check-text]');
      const state = row.locator('[data-check-state]');
      const checkEvidence = row.locator('[data-check-evidence]');
      await expect(checkEvidence).toHaveText(evidence.trim());
      const textBox = await checkText.boundingBox();
      const stateBox = await state.boundingBox();
      const evidenceBox = await checkEvidence.boundingBox();
      const rowBox = await row.boundingBox();
      expect(textBox && stateBox && evidenceBox && rowBox).toBeTruthy();
      expect(textBox!.width).toBeGreaterThan(viewport.width === 1440 ? 400 : 100);
      expect(stateBox!.y).toBeLessThan(textBox!.y + textBox!.height);
      expect(evidenceBox!.y).toBeGreaterThanOrEqual(
        Math.max(textBox!.y + textBox!.height, stateBox!.y + stateBox!.height),
      );
      expect(evidenceBox!.x + evidenceBox!.width).toBeLessThanOrEqual(
        rowBox!.x + rowBox!.width + 1,
      );
    }
    const step = section.getByText('Smoke journey through the release').locator('..');
    await expect(step).toContainText('Done');
    await expectAxeClean(page, `Release checks with long evidence at ${viewport.width}px`, {
      include: '[data-section="release-tab"]',
    });
  }
});
