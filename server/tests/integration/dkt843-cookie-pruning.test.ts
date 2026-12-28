import { maxHeaderSize } from 'node:http';
import * as cookies from 'hono/cookie';
import { expect, it, vi } from 'vitest';
import { createTestServer, parseSetCookies, PROTECTED_MODE } from './harness.js';
vi.mock('hono/cookie', { spy: true });

const threshold = Math.floor((maxHeaderSize * 7) / 16);
const foreign = ['docket_csrf_' + 'a'.repeat(24), 'docket_owner_' + 'a'.repeat(24)];
const foreignHeader = foreign.map((name) => name + '=opaque%2Fvalue').join('; ');

it('expires each foreign name once on unlock and leaves the new scoped pair usable', async () => {
  const s = createTestServer({ env: PROTECTED_MODE });
  try {
    const own = ['docket_owner', 'docket_csrf'].map((base) => s.runtime.sessions.cookieName(base));
    const res = await s.request('/api/session/unlock', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: [
          foreignHeader,
          foreignHeader,
          ...own.map((name) => name + '=old'),
          'docket_owner=legacy',
          'docket_csrf=legacy',
          'theme=dark',
          'padding=' + 'x'.repeat(threshold),
        ].join('; '),
      },
      body: JSON.stringify({ key: s.runtime.secrets.ownerKey() }),
    });
    expect(res.status).toBe(200);
    const issued = parseSetCookies(res);
    const pair = own.map((name) => name + '=' + issued[name]!.value).join('; ');
    expect((await s.request('/api/bootstrap', { headers: { cookie: pair } })).status).toBe(200);
    expect(
      res.headers
        .getSetCookie()
        .filter((line) => line.includes('Max-Age=0'))
        .map((line) => line.split('=')[0])
        .sort(),
    ).toEqual(foreign);
    for (const name of foreign) {
      expect(issued[name]).toEqual({
        value: '',
        attributes: expect.arrayContaining(['Path=/', 'Max-Age=0']),
      });
    }
  } finally {
    await s.cleanup();
  }
});

it('bounds the cookie header across successive local instances on one host', async () => {
  const jar = new Map<string, string>();
  // Start just below the trigger with 66 realistic local CSRF cookies.
  for (let i = 0; i < 66; i++) {
    const name = 'docket_csrf_' + i.toString(16).padStart(24, '0');
    jar.set(name, name + '=' + 'x'.repeat(68));
  }
  const sizes: number[] = [];
  for (let i = 0; i < 5; i++) {
    const s = createTestServer();
    try {
      const res = await s.request('/work', { headers: { cookie: [...jar.values()].join('; ') } });
      expect(res.status).toBe(200);
      for (const [name, { value, attributes }] of Object.entries(parseSetCookies(res))) {
        if (attributes.includes('Max-Age=0')) jar.delete(name);
        else jar.set(name, name + '=' + value);
      }
      expect(jar.has(s.runtime.sessions.cookieName('docket_csrf'))).toBe(true);
      sizes.push(Buffer.byteLength([...jar.values()].join('; ')));
    } finally {
      await s.cleanup();
    }
  }
  expect(sizes[0]).toBeLessThanOrEqual(threshold + 187);
  expect(sizes).toEqual(sizes.map(() => sizes[0]));
});

it('prunes by name even with a valid local cookie, without looking up foreign values', async () => {
  const s = createTestServer();
  try {
    const own = s.runtime.sessions.cookieName('docket_csrf');
    const current = parseSetCookies(await s.request('/work'))[own]!.value;
    const read = vi.mocked(cookies.getCookie).mockClear();
    // Hono deleteCookie looks up and returns the old value internally.
    const remove = vi.mocked(cookies.deleteCookie).mockClear();
    const res = await s.request('/api/bootstrap', {
      headers: {
        cookie: own + '=' + current + '; ' + foreignHeader + '; padding=' + 'x'.repeat(threshold),
      },
    });
    expect(res.status).toBe(200);
    expect(read.mock.calls.map(([, name]) => name)).toContain(own);
    for (const [, name] of [...read.mock.calls, ...remove.mock.calls]) {
      expect(name).toBeDefined();
      expect(foreign).not.toContain(name);
    }
    expect(Object.keys(parseSetCookies(res)).sort()).toEqual(foreign);
  } finally {
    vi.restoreAllMocks();
    await s.cleanup();
  }
});

it('keeps peers through the threshold and prunes both names together one byte above it', async () => {
  const s = createTestServer();
  try {
    const current = parseSetCookies(await s.request('/work'));
    const own = s.runtime.sessions.cookieName('docket_csrf');
    const base = own + '=' + current[own]!.value + '; ' + foreignHeader + '; padding=';
    for (const extra of [-1, 0, 1]) {
      const res = await s.request('/api/bootstrap', {
        headers: { cookie: base.padEnd(threshold + extra, 'x') },
      });
      expect(res.status).toBe(200);
      expect(Object.keys(parseSetCookies(res)).sort()).toEqual(extra > 0 ? foreign : []);
    }
  } finally {
    await s.cleanup();
  }
});

it('keeps a separated pair together at the response cap', async () => {
  const s = createTestServer();
  try {
    const names = Array.from(
      { length: 39 },
      (_, i) => 'docket_csrf_' + i.toString(16).padStart(24, '0'),
    );
    const cookie = [...names, foreign[0], 'docket_csrf_' + 'b'.repeat(24), foreign[1]]
      .map((name) => name + '=' + 'x'.repeat(10))
      .join('; ');
    const res = await s.request('/work', {
      headers: { cookie: cookie + '; padding=' + 'x'.repeat(threshold) },
    });
    const expired = Object.entries(parseSetCookies(res))
      .filter(([, c]) => c.attributes.includes('Max-Age=0'))
      .map(([name]) => name);
    expect(expired.length).toBeLessThanOrEqual(40);
    expect(expired.length).toBeGreaterThan(0);
    expect(expired.includes(foreign[0]!)).toBe(expired.includes(foreign[1]!));
  } finally {
    await s.cleanup();
  }
});
