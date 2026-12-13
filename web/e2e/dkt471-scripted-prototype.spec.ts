import { expect, test, useSeededContainer } from './fixtures/index';

useSeededContainer();

test('script-built prototype renders without reaching the Docket origin', async ({
  agent,
  ownerPage: page,
}) => {
  const html = `<!doctype html>
<html lang="en"><head><title>Interactive prototype</title><link rel="prerender" href="/api/work?dkt471-prerender=1"></head><body>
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
    const apiLink = document.createElement('a');
    apiLink.href = '/api/projects?dkt471-frame-api=1';
    apiLink.textContent = 'Navigate frame to API';
    document.body.append(apiLink);
    const results = {};
    try { results.cookie = document.cookie; }
    catch (error) { results.cookie = error.name; }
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
  const speculativeStatuses: number[] = [];
  page.on('request', (request) => {
    if (/dkt471-(probe|form|outside|top|popup|frame-api)/.test(request.url()))
      forbiddenRequests.push(request.url());
  });
  page.on('response', (response) => {
    if (response.url().includes('dkt471-prerender=1')) speculativeStatuses.push(response.status());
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
    cookie: 'SecurityError',
    storage: 'SecurityError',
    parent: 'SecurityError',
    api_include: 'TypeError',
    api_omit: 'TypeError',
    top: 'SecurityError',
    popup: 'blocked',
    form: 'attempted',
  });
  await frame.getByRole('link', { name: 'Navigate frame to API' }).click();
  await page.waitForTimeout(250);
  await expect
    .poll(() => page.frames().some((candidate) => candidate.url().includes('dkt471-frame-api')))
    .toBe(false);
  expect(forbiddenRequests).toEqual([]);

  await page.reload();
  const reloadedFrame = page.frameLocator('iframe[title="interactive-prototype.html preview"]');
  await expect(
    reloadedFrame.getByRole('heading', { name: 'Built by prototype script' }),
  ).toBeVisible();
  await reloadedFrame.getByRole('link', { name: 'Leave prototype frame' }).click();
  await page.waitForTimeout(250);
  await expect
    .poll(() => page.frames().some((candidate) => candidate.url().includes('dkt471-outside')))
    .toBe(false);
  expect(forbiddenRequests).toEqual([]);
  expect(speculativeStatuses.every((status) => status === 403)).toBe(true);
});

test('PDF preview still loads through a blob URL', async ({ agent, ownerPage: page }) => {
  const stream = 'BT /F1 24 Tf 40 140 Td (PDF preview works) Tj ET';
  const objects = [
    '<</Type /Catalog /Pages 2 0 R>>',
    '<</Type /Pages /Kids [3 0 R] /Count 1>>',
    '<</Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources <</Font <</F1 4 0 R>>>> /Contents 5 0 R>>',
    '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>',
    `<</Length ${Buffer.byteLength(stream)}>>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<</Size ${offsets.length} /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  const stored = await agent.call('put_document', {
    item_id: 'RCP-21',
    name: 'prototype-companion.pdf',
    kind: 'planning',
    content_base64: Buffer.from(pdf).toString('base64'),
  });
  expect(stored.isError, stored.text).toBe(false);
  const versionId = stored.structured.document_version_id as string;
  await page.goto(`/documents/${versionId}/view?name=prototype-companion.pdf`);
  const iframe = page.locator('iframe[title="prototype-companion.pdf preview"]');
  await expect(iframe).not.toHaveAttribute('sandbox');
  await expect(iframe).toHaveAttribute('src', /^blob:/);
  const loaded = await iframe.evaluate(async (element: HTMLIFrameElement) => {
    const response = await fetch(element.src);
    return {
      type: response.headers.get('content-type'),
      prefix: (await response.text()).slice(0, 8),
    };
  });
  expect(loaded).toEqual({ type: 'application/pdf', prefix: '%PDF-1.4' });
  // The bundled headless browser disables native PDF painting. The independent
  // full-Chromium run sets this flag with --headed to verify actual pixels.
  if (process.env.DOCKET_PDF_VISUAL === '1') {
    const blank = page.locator('iframe[data-blank-pdf-reference]');
    await page.evaluate(() => {
      const reference = document.createElement('iframe');
      reference.dataset.blankPdfReference = '';
      reference.className = 'docpdf';
      reference.srcdoc = '';
      document.querySelector('.docview')?.append(reference);
    });
    await expect(blank).toBeVisible();
    const blankPixels = await blank.screenshot();
    await expect.poll(async () => (await iframe.screenshot()).equals(blankPixels)).toBe(false);
    const child = page.frames().find((candidate) => candidate.parentFrame() === page.mainFrame());
    expect(child?.url()).not.toMatch(/^chrome-error:/);
  }
});

test('SVG bytes disguised as PDF cannot run as Docket-origin script', async ({
  agent,
  ownerPage: page,
}) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><script>
    parent.document.body.dataset.dkt471SvgExecuted = 'yes';
    fetch('/api/work?dkt471-svg=1');
  </script></svg>`;
  const stored = await agent.call('put_document', {
    item_id: 'RCP-21',
    name: 'disguised.pdf',
    kind: 'planning',
    content_base64: Buffer.from(svg).toString('base64'),
  });
  expect(stored.isError, stored.text).toBe(false);
  const versionId = stored.structured.document_version_id as string;
  const svgRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('dkt471-svg=1')) svgRequests.push(request.url());
  });
  await page.goto(`/documents/${versionId}/view?name=disguised.pdf`);
  const iframe = page.locator('iframe[title="disguised.pdf preview"]');
  await expect(iframe).toHaveAttribute('src', /^blob:/);
  const mime = await iframe.evaluate(async (element: HTMLIFrameElement) =>
    (await fetch(element.src)).headers.get('content-type'),
  );
  expect(mime).toBe('application/pdf');
  await page.waitForTimeout(250);
  expect(await page.locator('body').getAttribute('data-dkt471-svg-executed')).toBeNull();
  expect(svgRequests).toEqual([]);
});
