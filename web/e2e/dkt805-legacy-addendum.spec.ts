/** DKT-805 owner presentation on a decided legacy packet. Server consent is covered by the contract test. */
import { join } from 'node:path';
import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures';

useSeededContainer();

test('measured legacy addendum is unchecked, accessible, and Cancel sends no request', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let writes = 0;
  await page.route('**/api/review/RCP-12**', async (route) => {
    if (route.request().method() !== 'GET') {
      writes++;
      return route.abort();
    }
    const response = await route.fetch();
    const data = await response.json();
    data.item.status = 'review';
    data.packet.state = 'decided';
    data.packet.failed_check_waivers = {
      token: 'legacy-addendum-snapshot',
      decision_version: 0,
      current: true,
      checks: [
        {
          check_id: 'chk_DKT635',
          check_text: 'Short pauses under 250 ms',
          check_version: 4,
          fail_evidence: 'Measured 0.79 s and 0.97 s.',
          gap_index: 0,
          gap_text: 'Target missed; follow-up DKT-635. (Failed check chk_DKT635)',
          source: 'legacy_candidate',
          valid: true,
          consent: 'pending',
          decided_at: null,
          decided_by: null,
        },
        {
          check_id: 'chk_DKT645',
          check_text: 'Warm first words under 10 s',
          check_version: 3,
          fail_evidence: 'Measured 26.9 s and 25.1 s.',
          gap_index: 1,
          gap_text: 'Target missed; follow-up DKT-645. (Failed check chk_DKT645)',
          source: 'legacy_candidate',
          valid: true,
          consent: 'pending',
          decided_at: null,
          decided_by: null,
        },
      ],
    };
    await route.fulfill({ response, json: data });
  });
  await page.goto('/review/RCP-12');
  await expect(page.getByRole('heading', { name: 'Measured failed checks' })).toBeVisible();
  const boxes = page.locator('[data-failed-check-waivers] input[type="checkbox"]');
  await expect(boxes).toHaveCount(2);
  await expect(boxes.nth(0)).not.toBeChecked();
  await expect(boxes.nth(1)).not.toBeChecked();
  await expect(page.getByText('Measured 0.79 s and 0.97 s.')).toBeVisible();
  await expect(page.getByText('Measured 26.9 s and 25.1 s.')).toBeVisible();
  await expectAxeClean(page, 'decided legacy addendum');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    if (process.env.DOCKET_E2E_SCREENSHOTS)
      await page.screenshot({
        path: join(process.env.DOCKET_E2E_SCREENSHOTS, `dkt805-addendum-${theme}.png`),
        fullPage: true,
      });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.getByRole('button', { name: 'Confirm selected failures' }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm measured failures' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectAxeClean(page, 'legacy addendum confirmation', { include: '[role="dialog"]' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toBe(0);
  await page.getByRole('button', { name: 'Decline selected failures' }).click();
  await expect(
    page
      .getByRole('dialog', { name: 'Decline failed-check consent' })
      .getByRole('button', { name: 'Cancel' }),
  ).toBeFocused();
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(writes).toBe(0);
});

test('open legacy review keeps ordinary review controls and hides addendum choices', async ({
  ownerPage: page,
}) => {
  await page.route('**/api/review/RCP-12**', async (route) => {
    if (route.request().method() !== 'GET') return route.abort();
    const response = await route.fetch();
    const data = await response.json();
    data.packet.state = 'open';
    data.packet.failed_check_waivers = {
      token: 'legacy-open-snapshot',
      decision_version: 0,
      current: false,
      checks: [
        {
          check_id: 'chk_DKT635',
          check_text: 'Short pauses under 250 ms',
          check_version: 4,
          fail_evidence: 'Measured 0.79 s and 0.97 s.',
          gap_index: 0,
          gap_text: 'Target missed. (Failed check chk_DKT635)',
          source: 'legacy_candidate',
          valid: true,
          consent: 'pending',
          decided_at: null,
          decided_by: null,
        },
      ],
    };
    await route.fulfill({ response, json: data });
  });
  await page.goto('/review/RCP-12');
  await expect(page.locator('[data-failed-check-waivers]')).toHaveCount(0);
  await expect(page.locator('[data-action="submit-decision"]')).toBeVisible();
});
