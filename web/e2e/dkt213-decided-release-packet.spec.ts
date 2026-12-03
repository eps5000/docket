import { expect, expectAxeClean, test } from './fixtures';

test('Release shows the latest decided packet beside an open packet in both themes', async ({
  page,
}) => {
  let item: Record<string, unknown> | null = null;
  await page.route('**/api/items/RCP-1', async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const data = await response.json();
    data.epic_release = { on: 'epic', release: null, gates: [] };
    data.item.packets = [
      { packet_id: 'pkt-old', round: 1, state: 'decided' },
      { packet_id: 'pkt-latest', round: 2, state: 'decided' },
      { packet_id: 'pkt-open', round: 3, state: 'open' },
    ];
    data.open_packet = {
      packet_id: 'pkt-open',
      round: 3,
      stale: false,
      to_verify: 1,
      estimate: '5 min',
      verify_target: 'docket-dev',
    };
    item = data.item;
    await route.fulfill({ response, json: data });
  });
  await page.route('**/api/review/RCP-1?round=2', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: {
        item,
        queue: [],
        rounds: [
          { round: 1, state: 'decided', outcome: 'sent_back' },
          { round: 2, state: 'decided', outcome: 'closed_with_deferred' },
          { round: 3, state: 'open', outcome: null },
        ],
        packet: {
          packet_id: 'pkt-latest',
          display_id: 'pkt-late',
          round: 2,
          state: 'decided',
          stale: false,
          built_from_commit: '',
          estimate: '5 min',
          created_by: 'codex',
          created_at: '2026-12-01T10:00:00.000Z',
          items: [
            {
              hr_item_id: 'accept',
              text: 'Accept the release',
              state: 'deferred',
              decision: {
                kind: 'defer',
                note: 'Follow up next wave',
                into: null,
                follow: null,
                keep: null,
                decision_id: null,
                result_ref: null,
                decided_at: '2026-12-02T17:45:00.000Z',
              },
            },
          ],
          how: [],
          checked: [],
          gaps: [],
          attachments: [],
        },
        unblocks: [],
      },
    });
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/items/RCP-1?tab=release');
    const review = page.locator('[data-section="epic-release-review"]');
    const decided = review.locator('[data-release-decided-packet="2"]');
    await expect(decided).toContainText('Closed with deferred checks');
    await expect(decided).toContainText('Decided by you');
    await expect(decided.locator('time')).toHaveAttribute('dateTime', '2026-12-02T17:45:00.000Z');
    await expect(decided.getByRole('link', { name: 'View packet' })).toHaveAttribute(
      'href',
      '/review/RCP-1?round=2',
    );
    await expect(review.locator('[data-release-packet="pkt-open"]')).toContainText(
      'Open packet · round 3',
    );
    await expectAxeClean(page, `Decided Release packet at ${viewport.width}px`, {
      include: '[data-section="release-tab"]',
    });
  }
});
