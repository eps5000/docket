import { expect, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('script-built prototype renders without reaching the Docket origin', async ({
  agent,
  ownerPage: page,
}) => {
  const html = `<!doctype html>
<html lang="en"><head><title>Interactive prototype</title></head><body>
<script>
  (async () => {
    const heading = document.createElement('h1');
    heading.textContent = 'Built by prototype script';
    document.body.append(heading);
    const button = document.createElement('button');
    button.textContent = 'Activate prototype';
    button.onclick = () => { button.textContent = 'Prototype activated'; };
    document.body.append(button);
    const outside = document.createElement('a');
    outside.href = 'https://example.invalid/dkt471-outside';
    outside.textContent = 'Leave prototype frame';
    document.body.append(outside);
    const results = {};
    results.cookie = document.cookie;
    try { results.storage = localStorage.getItem('dkt471-parent-secret'); }
    catch (error) { results.storage = error.name; }
    try { results.parent = parent.document.getElementById('dkt471-parent-marker')?.textContent; }
    catch (error) { results.parent = error.name; }
    for (const credentials of ['include', 'omit']) {
      try {
        const response = await fetch('/api/projects?dkt471-probe=' + credentials, { credentials });
        results['api_' + credentials] = response.status;
      } catch (error) { results['api_' + credentials] = error.name; }
    }
    try { top.location.href = 'https://example.invalid/dkt471-top'; results.top = 'navigated'; }
    catch (error) { results.top = error.name; }
    results.popup = window.open('https://example.invalid/dkt471-popup') === null ? 'blocked' : 'opened';
    const form = document.createElement('form');
    form.action = '/api/projects?dkt471-form=1';
    form.method = 'post';
    document.body.append(form);
    try { form.submit(); results.form = 'attempted'; }
    catch (error) { results.form = error.name; }
    document.body.dataset.security = JSON.stringify(results);
  })();
</script>
</body></html>`;
  const stored = await agent.call('put_document', {
    item_id: 'RCP-21',
    name: 'interactive-prototype.html',
    kind: 'planning',
    content_text: html,
  });
  expect(stored.isError, stored.text).toBe(false);
  const versionId = stored.structured.document_version_id as string;

  await page.goto('/items/RCP-21');
  await page.evaluate(() => {
    document.cookie = 'dkt471_parent_cookie=private; path=/';
    localStorage.setItem('dkt471-parent-secret', 'private');
    const marker = document.createElement('span');
    marker.id = 'dkt471-parent-marker';
    marker.textContent = 'private';
    document.body.append(marker);
  });
  expect(await page.evaluate(() => document.cookie)).toContain('dkt471_parent_cookie=private');
  const forbiddenRequests: string[] = [];
  page.on('request', (request) => {
    if (/dkt471-(probe|form|outside|top|popup)/.test(request.url()))
      forbiddenRequests.push(request.url());
  });

  await page.goto(`/documents/${versionId}/view?name=interactive-prototype.html`);
  const frame = page.frameLocator('iframe[title="interactive-prototype.html preview"]');
  await expect(frame.getByRole('heading', { name: 'Built by prototype script' })).toBeVisible();
  await frame.getByRole('button', { name: 'Activate prototype' }).click();
  await expect(frame.getByRole('button', { name: 'Prototype activated' })).toBeVisible();
  const iframe = page.locator('iframe[title="interactive-prototype.html preview"]');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
  const security = await frame.locator('body').getAttribute('data-security');
  expect(JSON.parse(security!)).toEqual({
    cookie: '',
    storage: 'SecurityError',
    parent: 'SecurityError',
    api_include: 'TypeError',
    api_omit: 'TypeError',
    top: 'SecurityError',
    popup: 'blocked',
    form: 'attempted',
  });
  await frame.getByRole('link', { name: 'Leave prototype frame' }).click();
  await expect(frame.getByRole('heading', { name: 'Built by prototype script' })).toBeVisible();
  expect(page.frames().some((candidate) => candidate.url().includes('dkt471-outside'))).toBe(false);
  expect(forbiddenRequests).toEqual([]);
});
