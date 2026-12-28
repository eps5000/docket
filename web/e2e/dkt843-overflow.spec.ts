import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { expect, test } from '@playwright/test';
import { baseURL } from './container';
import { assertDisposable } from './fixtures/container';

const marker = 'synthetic-private-cookie';
const foreign = 'docket_csrf_' + 'a'.repeat(24);

function send(method: 'GET' | 'POST', bytes: number) {
  const url = new URL('/work', baseURL);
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
