import { expect, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

for (const [name, content_text] of [
  ['standalone-spec.md', '# Standalone specification'],
  [
    'standalone-prototype.html',
    '<!doctype html><html lang="en"><body><script>document.body.innerHTML = "<h1>Standalone prototype</h1>"</script></body></html>',
  ],
]) {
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
