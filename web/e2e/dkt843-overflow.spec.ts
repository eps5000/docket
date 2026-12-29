import { spawnSync } from 'node:child_process';
import { request, maxHeaderSize } from 'node:http';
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
  // Only the CSRF name was sent. Its owner counterpart may still be stored.
  expect(
    page.cookies.some(
      (line) =>
        line.startsWith(foreign.replace('csrf', 'owner') + '=;') && line.includes('Max-Age=0'),
    ),
  ).toBe(true);
  expect(await send('GET', 16384)).toEqual({ status: 431, cookies: [] });
  await expect.poll(diagnostics).toBe(before + 2);
});

for (const mode of ['no session', 'an existing pair', 'an existing pair @protected']) {
  const existing = mode !== 'no session';
  test(`accepted bootstraps reduce pressure in Chromium and curl jars with ${mode}`, async ({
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
      value: 'x'.repeat(existing ? 13 : 54),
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
    // In protected mode each bootstrap also proves the retained session is
    // usable. curl -f rejects a 401 instead of accepting its cookie jar.
    const threshold = Math.floor((maxHeaderSize * 7) / 16);
    let browserCount = 146;
    let curlCount = 146;
    const size = (pairs: string[]) => Buffer.byteLength(pairs.join('; '));
    let browserBytes = size([...keep, ...stale].map((c) => c.name + '=' + c.value));
    let curlBytes = browserBytes;
    expect(browserBytes).toBeGreaterThan(threshold);
    for (let hop = 0; hop < 12; hop++) {
      const response = await page.goto(url.href);
      expect(response?.status()).toBe(200);
      const expired = (await response!.headerValues('set-cookie')).filter((line) =>
        line.includes('Max-Age=0'),
      );
      const expected = Math.min(
        20,
        Math.max(
          0,
          Math.ceil((browserBytes - threshold) / (stale[0]!.name.length + markerValue.length + 3)),
        ),
      );
      expect(expired.length).toBe(2 * expected);
      expect(new Set(expired.map((line) => line.split('=')[0])).size).toBe(2 * expected);
      const browserCookies = await page.context().cookies();
      browserCount -= expected;
      expect(browserCookies.filter((c) => c.value === markerValue).length).toBe(browserCount);
      browserBytes = size(browserCookies.map((c) => c.name + '=' + c.value));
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
      const next = lines.filter((line) => line.endsWith(markerValue)).length;
      // curl can send a subset of its jar. Check actual progress per hop.
      if (curlBytes > threshold) expect(next).toBeLessThan(curlCount);
      else expect(next).toBe(curlCount);
      expect(curlCount - next).toBeLessThanOrEqual(20);
      curlCount = next;
      curlBytes = size(
        lines
          .filter((line) => line.includes('\t'))
          .map((line) => line.split('\t').slice(-2).join('=')),
      );
      expect(
        lines.some((line) => line.includes('docket_csrf_') && !line.endsWith(markerValue)),
      ).toBe(true);
      if (browserBytes <= threshold && curlBytes <= threshold) break;
    }
    expect(browserBytes).toBeLessThanOrEqual(threshold);
    expect(curlBytes).toBeLessThanOrEqual(threshold);
    if (existing) {
      // Both clients retain the same pair. Exercise it on a CSRF-checked write.
      const csrf = keep.find((c) => c.name.startsWith('docket_csrf_'))!.value;
      const lock = await page.request.post('/api/session/lock', {
        headers: { 'X-Docket-CSRF': csrf },
      });
      expect(lock.status()).toBe(200);
    }
  });
}

test('curl drops the entire scope even when its request omits the CSRF half', () => {
  assertDisposable();
  const url = new URL('/api/bootstrap', baseURL);
  const owner = foreign.replace('csrf', 'owner');
  const entry = (name: string, length: number) =>
    [url.hostname, 'FALSE', '/', 'FALSE', 0, name, 'x'.repeat(length)].join('\t');
  // curl 8.5 sends these in reverse order, truncating before the CSRF half.
  const jar =
    [
      entry(foreign, 43),
      ...Array.from({ length: 76 }, (_, i) =>
        entry('docket_csrf_' + i.toString(16).padStart(24, '0'), 68),
      ),
      entry(owner, 87),
    ].join('\n') + '\n';
  const result = spawnSync('curl', ['-qfsS', '-b', '-', '-c', '-', '-o', '/dev/null', url.href], {
    input: jar,
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  expect(result.stdout.includes(owner)).toBe(false);
  expect(result.stdout.includes(foreign)).toBe(false);
});
