import { expect, expectAxeClean, setTheme, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

const item = 'RCP-21';
const documents = ['plan.md', 'spec.md', 'notes.txt', 'diagram.svg', 'preview.pdf'];

test.beforeEach(async ({ agent }) => {
  const contents = [
    {
      name: 'plan.md',
      content_text: `# Wide plan\n\n${'A readable planning paragraph with several decisions.\n\n'.repeat(80)}`,
    },
    { name: 'spec.md', content_text: '# Wide spec\n\nThe specification remains readable.' },
    { name: 'notes.txt', content_text: 'A plain text preview with a long line. '.repeat(30) },
    {
      name: 'diagram.svg',
      content_base64: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#73a6b7"/></svg>',
      ).toString('base64'),
    },
    {
      name: 'preview.pdf',
      content_base64: Buffer.from(
        '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF',
      ).toString('base64'),
    },
  ];
  for (const document of contents) {
    const result = await agent.call('put_document', { item_id: item, kind: 'other', ...document });
    expect(result.isError, `${document.name}: ${result.text}`).toBe(false);
  }
});

test('desktop viewer is roughly 75vw, scrolls, and returns focus on Close and Escape', async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/items/${item}`);
  const trigger = page.getByRole('button', { name: 'plan.md' });
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('region', { name: 'plan.md preview' })).toContainText('Wide plan');
  const width = await dialog.evaluate((element) => element.getBoundingClientRect().width);
  expect(width).toBeGreaterThan(900);
  expect(width).toBeLessThanOrEqual(960);
  await expect(dialog.getByRole('link', { name: 'Download' })).toHaveAttribute(
    'download',
    'plan.md',
  );
  expect(await dialog.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
    true,
  );
  await dialog.evaluate((element) => {
    element.scrollTop = 100;
  });
  expect(await dialog.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expectAxeClean(page, 'wide document dialog', { include: '[role="dialog"]' });
  await dialog.locator('footer').getByRole('button', { name: 'Close' }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 2000, height: 900 });
  await trigger.click();
  expect(await dialog.evaluate((element) => element.getBoundingClientRect().width)).toBe(1280);
});

test('narrow and 200% zoom equivalent layouts keep all previews and controls in view', async ({
  ownerPage: page,
}) => {
  await page.goto(`/items/${item}`);
  await expect(page.getByRole('button', { name: 'plan.md' })).toBeVisible();
  for (const width of [414, 640]) {
    await page.setViewportSize({ width, height: 720 });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      const baselinePageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      for (const name of documents) {
        const trigger = page.getByRole('button', { name });
        await trigger.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('link', { name: 'Download' })).toBeVisible();
        await expect(dialog.locator('footer').getByRole('button', { name: 'Close' })).toBeVisible();
        const layout = await page.evaluate(() => {
          const dialog = document.querySelector('.docdialog')!;
          const body = dialog.querySelector('.body')!;
          const preview = dialog.querySelector('.docview')!;
          const rect = dialog.getBoundingClientRect();
          return {
            pageWidth: document.documentElement.scrollWidth,
            viewport: window.innerWidth,
            left: rect.left,
            right: rect.right,
            previewWidth: preview.getBoundingClientRect().width,
            bodyWidth: body.getBoundingClientRect().width,
          };
        });
        if (name === 'plan.md') {
          console.log(
            `${width}px ${theme} page scrollWidth: baseline ${baselinePageWidth}px, dialog ${layout.pageWidth}px`,
          );
        }
        expect(
          layout.pageWidth,
          `${name} at ${width}px in ${theme} added page-level horizontal overflow (baseline ${baselinePageWidth}px)`,
        ).toBeLessThanOrEqual(Math.max(layout.viewport, baselinePageWidth));
        expect(layout.left).toBeGreaterThanOrEqual(15);
        expect(layout.right).toBeLessThanOrEqual(layout.viewport - 15);
        expect(layout.previewWidth).toBeLessThanOrEqual(layout.bodyWidth);
        if (name === 'diagram.svg') {
          await expect(dialog.locator('img.docimg')).toHaveJSProperty('complete', true);
          await expect(dialog.locator('img.docimg')).toHaveJSProperty('naturalWidth', 1600);
        } else if (name === 'preview.pdf') {
          await expect(dialog.locator('iframe.docpdf')).toBeVisible();
          await expect(dialog.locator('iframe.docpdf')).toHaveAttribute('src', /^blob:/);
          await expect(dialog.locator('iframe.docpdf')).not.toHaveAttribute('sandbox');
        } else {
          await expect(
            dialog.locator('[data-preview="markdown"], [data-preview="text"]'),
          ).toBeVisible();
        }
        await dialog.locator('footer').getByRole('button', { name: 'Close' }).click();
        await expect(trigger).toBeFocused();
      }
    }
  }
});
