import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { expect, test } from '@playwright/test';
import { baseURL } from './container';
import { assertDisposable, ownerKey } from './fixtures/container';

const marker = 'synthetic-private-cookie';
const foreign = 'docket_csrf_' + 'a'.repeat(24);

function send(method: 'GET' | 'POST', bytes: number) {
  const url = new URL(method === 'POST' ? '/work' : '/api/bootstrap', baseURL);
  // Keep POST overhead constant across disposable ports. With Node 22's
  // default limit the measured 16,234 -> 16,238 step crosses the POST boundary.
  const headers = {
    cookie: (foreign + '=' + marker).padEnd(bytes, 'x'),
    ...(method === 'POST' && { 'Content-Length': '0', 'X-Pad': 'x'.repeat(98 - url.host.length) }),
  };
  return new Promise<{ status: number | undefined; cookies: string[] }>((resolve, reject) => {
    request(url, { method, headers, agent: false }, (res) => {
      res.resume();
      resolve({ status: res.statusCode, cookies: res.headers['set-cookie'] ?? [] });
    })
      .on('error', reject)
      .end();
  });
}

test('an accepted page can prune after POST overflow, but a rejected page needs manual clearing', async () => {
  const id = assertDisposable();
  function diagnostics() {
    const logs = spawnSync('docker', ['logs', '--tail', '100', id], { encoding: 'utf8' });
    expect(logs.status).toBe(0);
    const text = logs.stdout + logs.stderr;
    expect(text.includes(marker)).toBe(false);
    return text.split('\n').filter((line) => line.includes('431 Request Header Fields Too Large'))
      .length;
  }
  const before = diagnostics();
  expect((await send('POST', 16234)).status).not.toBe(431);
  expect(await send('POST', 16238)).toEqual({ status: 431, cookies: [] });
  const page = await send('GET', 16238);
  expect(page.status).toBe(200);
  expect(
    page.cookies.some((line) => line.startsWith(foreign + '=;') && line.includes('Max-Age=0')),
  ).toBe(true);
  expect(await send('GET', 16384)).toEqual({ status: 431, cookies: [] });
  await expect.poll(diagnostics).toBe(before + 2);
});

for (const existing of [false, true]) {
  test(`accepted bootstraps drain Chromium and curl jars with ${existing ? 'an existing pair' : 'no session'}`, async ({
    page,
  }) => {
    assertDisposable();
    const url = new URL('/api/bootstrap', baseURL);
    if (existing) {
      const res = await page.request.post('/api/session/unlock', { data: { key: ownerKey() } });
      expect(res.status()).toBe(200);
      await page
        .context()
        .addCookies(
          ['docket_owner', 'docket_csrf'].map((name) => ({ name, value: 'legacy', url: baseURL })),
        );
    }
    const keep = await page.context().cookies();
    if (existing) {
      for (const base of ['docket_owner', 'docket_csrf']) {
        expect(keep.some((c) => c.name.startsWith(base + '_'))).toBe(true);
      }
    }
    const stale = Array.from({ length: 146 }, (_, i) => ({
      name: 'docket_csrf_' + i.toString(16).padStart(24, '0'),
      value: 'x'.repeat(existing ? 5 : 54),
      url: baseURL,
    }));
    await page.context().addCookies(stale);
    let jar =
      [...keep, ...stale]
        .map(({ name, value }) => [url.hostname, 'FALSE', '/', 'FALSE', 0, name, value].join('\t'))
        .join('\n') + '\n';
    const markerValue = stale[0]!.value;
    expect((await page.context().cookies()).filter((c) => c.value === markerValue)).toHaveLength(
      146,
    );
    for (const remaining of [106, 66, 26, 0]) {
      expect((await page.goto(url.href))?.status()).toBe(200);
      const browserCookies = await page.context().cookies();
      expect(browserCookies.filter((c) => c.value === markerValue).length).toBe(remaining);
      expect(
        browserCookies.some((c) => c.name.startsWith('docket_csrf_') && c.value !== markerValue),
      ).toBe(true);
      const curl = spawnSync('curl', ['-qfsS', '-b', '-', '-c', '-', '-o', '/dev/null', url.href], {
        input: jar,
        encoding: 'utf8',
      });
      expect(curl.status).toBe(0);
      jar = curl.stdout;
      const lines = jar.split('\n');
      for (const { name, value } of keep) {
        expect(browserCookies.some((c) => c.name === name && c.value === value)).toBe(true);
        expect(lines.some((line) => line.endsWith('\t' + name + '\t' + value))).toBe(true);
      }
      expect(lines.filter((line) => line.endsWith(markerValue)).length).toBe(remaining);
      expect(
        lines.some((line) => line.includes('docket_csrf_') && !line.endsWith(markerValue)),
      ).toBe(true);
    }
  });
}
