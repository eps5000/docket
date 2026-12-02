import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, expectAxeClean, setTheme, test } from './fixtures';

const epicId = process.env.DOCKET_E2E_EPIC ?? 'RCP-1';

test('Release tab states and light/dark axe on the local UI', async ({ page }) => {
  await page.route(`**/api/items/${epicId}`, async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const data = await response.json();
    data.children = data.children.filter((child: { type: string }) => child.type !== 'Release');
    const holding =
      data.children.find((child: { status: string }) => child.status !== 'done') ??
      data.children[0];
    const holderId = holding?.id ?? epicId;
    const holderTitle = holding?.title ?? 'Open ticket';
    data.release = { id: null, title: null, status: null, left: [holderId], open_bugs: [] };
    data.epic_release = {
      on: 'epic',
      release: null,
      gates: [
        {
          gate: 'open_tickets',
          label: 'Every other ticket Done, canceled or moved out',
          passed: false,
          items: [holderId],
        },
        { gate: 'open_bugs', label: 'No open bugs', passed: true, items: [] },
        {
          gate: 'unsettled',
          label: 'No unsettled known gaps or partial exits',
          passed: true,
          items: [],
        },
        {
          gate: 'checklist',
          label: 'Its own checklist done',
          passed: false,
          items: ['check: Integrated journey'],
        },
        {
          gate: 'midflight_unclassified',
          label: 'Every ticket added mid-flight has a reason',
          passed: true,
          items: [],
        },
        {
          gate: 'postmortem_incomplete',
          label: 'The postmortem is set and answers every planning miss',
          passed: true,
          items: [],
        },
      ],
    };
    data.item.checklist.checks = [
      {
        id: 'coverage',
        text: 'Coverage check',
        state: 'pass',
        evidence: 'Verified in sample',
        provenance: 'agent',
        after_review: false,
        added_by: 'agent',
      },
      {
        id: 'journey',
        text: 'Integrated journey',
        state: 'todo',
        evidence: null,
        provenance: 'agent',
        after_review: true,
        added_by: 'agent',
      },
    ];
    data.item.checklist.human_review = [
      {
        id: 'accept',
        text: 'Accept the release',
        state: 'ready',
        added_by: 'agent',
        added_by_client: 'codex',
        locked: true,
        version: 1,
        last_decision: null,
        follow_up_item_id: null,
      },
    ];
    data.open_packet = {
      packet_id: 'sample-packet',
      round: 1,
      stale: false,
      to_verify: 1,
      estimate: '10 min',
      verify_target: 'docket-dev sample',
    };
    data.epic_midflight = {
      started_at: '2026-12-01T00:00:00Z',
      untriaged: 0,
      added: [
        {
          id: holderId,
          title: holderTitle,
          type: 'Implementation',
          status: 'progress',
          added_at: '2026-12-01T01:00:00Z',
          untriaged: false,
          reason: 'planning_miss',
          note: 'Added after planning',
        },
      ],
    };
    data.epic_postmortem = {
      epic: epicId,
      midflight: { planning_miss: 1 },
      coverage_gaps: 0,
      signals: {},
      lessons: [],
      answers: [],
      planning_misses: [],
      unanswered: [],
      set_by: 'agent',
      set_at: '2026-12-01T00:00:00Z',
    };
    await route.fulfill({ response, json: data });
  });
  await page.goto(`/items/${epicId}?tab=release`);
  await expect(page.locator('[data-section="release-tab"]')).toBeVisible();
  await expect(page.getByText('This epic releases on itself').first()).toBeVisible();
  await expect(page.locator('[data-release-gate="open_tickets"]')).toContainText('Holding');
  await expect(page.locator('[data-release-packet="sample-packet"]')).toContainText(
    'docket-dev sample',
  );
  await expect(page.locator('[data-section="postmortem"]')).toBeVisible();
  await expectAxeClean(page, 'DKT-166 Release tab', { include: '[data-section="release-tab"]' });
  const out = process.env.DOCKET_E2E_SCREENSHOTS;
  if (out) {
    mkdirSync(out, { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page
        .locator('[data-section="release-tab"]')
        .screenshot({ path: join(out, `dkt166-release-${theme}.png`) });
    }
  }
  await page.getByRole('tab', { name: /Checklist/ }).click();
  await expect(page.getByText('· after your review')).toBeVisible();
  await expectAxeClean(page, 'DKT-166 Checklist after-review', {
    include: '[data-section="agentrev"]',
  });
  await page.getByRole('tab', { name: /Map/ }).click();
  await expect(page.locator('[data-col="release"]')).toHaveCount(0);
  await page.getByRole('tab', { name: /Details/ }).click();
  await expect(page.locator('[data-section="postmortem"]')).toHaveCount(0);
});
