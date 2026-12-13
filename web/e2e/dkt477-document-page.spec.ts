import { expect, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

for (const [name, content_text] of [
  ['standalone-spec.md', '# Standalone specification'],
  [
    'standalone-prototype.html',
    '<!doctype html><html lang="en"><body><script>document.body.innerHTML = "<h1>Standalone prototype</h1>"</script></body></html>',
  ],
] as const) {
  test(`a version-only link previews ${name}`, async ({ agent, ownerPage: page }) => {
    const stored = await agent.call('put_document', {
      item_id: 'RCP-21',
      name,
      kind: 'planning',
      content_text,
    });
    expect(stored.isError, stored.text).toBe(false);
    const versionId = stored.structured.document_version_id as string;

    await page.goto(`/documents/${versionId}/view`);
    if (name.endsWith('.md')) {
      await expect(page.getByRole('heading', { name: 'Standalone specification' })).toBeVisible();
    } else {
      const frame = page.locator('iframe[title="standalone-prototype.html preview"]');
      await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
      await expect(
        page
          .frameLocator('iframe[title="standalone-prototype.html preview"]')
          .getByRole('heading', {
            name: 'Standalone prototype',
          }),
      ).toBeVisible();
    }
    await expect(page.getByRole('heading', { name })).toBeVisible();
  });
}

test('a version-only PDF link uses a forced PDF blob', async ({ agent, ownerPage: page }) => {
  const stored = await agent.call('put_document', {
    item_id: 'RCP-21',
    name: 'standalone.pdf',
    kind: 'planning',
    content_base64: Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64'),
  });
  expect(stored.isError, stored.text).toBe(false);
  await page.goto(`/documents/${stored.structured.document_version_id as string}/view`);
  const frame = page.locator('iframe[title="standalone.pdf preview"]');
  await expect(frame).not.toHaveAttribute('sandbox');
  await expect(frame).toHaveAttribute('src', /^blob:/);
  expect(
    await frame.evaluate(async (element: HTMLIFrameElement) =>
      (await fetch(element.src)).headers.get('content-type'),
    ),
  ).toBe('application/pdf');
});

test('an unknown version shows a not-found message', async ({ ownerPage: page }) => {
  await page.goto('/documents/dv_missing/view');
  await expect(page.getByRole('alert')).toContainText('Document not found. Check the link.');
  await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(0);
});
