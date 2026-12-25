import { expect, it } from 'vitest';

const url = new URL('../../../tools/docket-sync/lib/usage-paths.mjs', import.meta.url);
const { canonicalize, compare, readings, isWithin } = await import(/* @vite-ignore */ url.href);

const work = 'c:/fixture/work';
const hide = 'c:/fixture/hide';
const unc = '\\\\server\\share';

it('does not reuse the registered cwd when a skipped prefix was rewritten in place', () => {
  expect(work.length).toBe(hide.length);
  expect(isWithin(work, work)).toBe(true);
  expect(isWithin(hide, work)).toBe(false);
  expect(isWithin(null, work)).toBe(false);
});

it('requires the repo-ID embedded path to identify the same registration', () => {
  expect(isWithin(work, work, undefined, 'C:\\fixture\\WORK\\.')).toBe(true);
  for (const seed of [hide, work + '/sub', 'c:/fixture', null, undefined, '']) {
    expect(isWithin(work, work, undefined, seed)).toBe(false);
  }
});

it.each(['work/../hide', 'work\\../hide', 'WoRk/./..\\HIDE', 'work/../hide///', 'work-more'])(
  'rejects traversal or sibling %s',
  (suffix) => {
    expect(isWithin('c:/fixture/' + suffix, work)).toBe(false);
  },
);

it.each([
  ['/server/share/private', unc],
  ['/server/share/private', '/server/share'],
  ['/work/private', '/work\\'],
  ['/work/private', '/work'],
  ['/work', '/work'],
  ['/work', '/work/'],
  ['/work/private', '/WORK'],
  ['/work/private', '/wo\\rk'],
  [unc + '\\private', unc],
])('withholds %s for a legacy registration %s', (cwd, row) => {
  expect(isWithin(cwd, row)).toBe(false);
  expect(readings(row)).toEqual([]);
});

it('retains original POSIX spelling and root boundaries', () => {
  expect(isWithin('/work/private', '/work', 'posix')).toBe(true);
  expect(isWithin('/work/private', '/work\\', 'posix')).toBe(false);
  expect(isWithin('/work\\/private', '/work\\', 'posix')).toBe(true);
  expect(isWithin('/work/private', '/WORK', 'posix')).toBe(false);
  expect(isWithin('/work/../hide', '/work', 'posix')).toBe(false);
  expect(isWithin('/work', '/', 'posix')).toBe(true);
  expect(canonicalize('/x/../Work\\//.', 'posix')).toEqual({
    platform: 'posix',
    root: '/',
    parts: ['Work\\'],
  });
});

it('keeps Windows volumes distinct and normalizes within a volume', () => {
  expect(isWithin('C:\\Fixture/WORK\\sub//', work)).toBe(true);
  expect(isWithin('D:/fixture/work', work)).toBe(false);
  expect(isWithin('//SERVER/share/dir', unc, 'win32')).toBe(true);
  expect(isWithin('//server/other/dir', unc, 'win32')).toBe(false);
  expect(isWithin('/server/share/private', unc, 'win32')).toBe(false);
  expect(isWithin('C:/dir', 'C:/')).toBe(true);
  expect(readings(work)).toEqual([{ platform: 'win32', root: 'c:', parts: ['fixture', 'work'] }]);
  expect(readings(work, 'posix')).toEqual([]);
});

it('has no host-relative fallback or unknown provenance default', () => {
  for (const path of [
    null,
    {},
    1,
    '',
    'C:',
    'C:dir',
    'dir',
    '/x\0',
    '//?/C:/dir',
    '//./pipe/name',
    '\\root',
  ]) {
    expect(readings(path, 'win32')).toEqual([]);
    expect(isWithin(work, path)).toBe(false);
  }
  expect(readings('/x\0', 'posix')).toEqual([]);
  expect(readings(work, 'unknown')).toEqual([]);
  expect(readings(work, null)).toEqual([]);
});

// Independent oracle. Reduce the component stack independently after
// rendering separators. No node:path or production normalization in the oracle.
it('checks every reading on generated current cwd and repo seed pairs', () => {
  let state = 820;
  function pick<T>(values: T[]): T {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return values[Math.floor((state / 2 ** 32) * values.length)]!;
  }
  for (const tag of ['win32', 'posix', undefined]) {
    for (let i = 0; i < 2000; i++) {
      const posix = tag === 'posix' || (!tag && pick([true, false]));
      function generate() {
        const parts: string[] = [];
        let raw = posix ? '/' : 'C:/';
        for (let n = 0; n < 5; n++) {
          const name = pick(['a', 'A', 'b', '.', '..', 'work']);
          raw += name + pick(['/', '//', '\\', '\\/']);
        }
        raw += pick(['', '/', '\\', '.', '..', 'A']);
        // POSIX keeps every backslash in its component.
        const words = posix ? raw.split('/') : raw.slice(3).toLowerCase().split(/[\\/]/);
        for (const word of words) {
          if (word === '..') parts.pop();
          else if (word && word !== '.') parts.push(word);
        }
        return { raw, parts };
      }
      const row = generate(),
        current = pick([row, generate()]),
        seed = pick([row, generate()]);
      const within = !(posix && !tag) && row.parts.every((part, j) => current.parts[j] === part);
      const same = JSON.stringify(row.parts) === JSON.stringify(seed.parts);
      if (
        isWithin(current.raw, row.raw, tag) !== within ||
        isWithin(current.raw, row.raw, tag, seed.raw) !== (within && same)
      ) {
        throw new Error(JSON.stringify({ i, tag, row, current, seed, within, same }));
      }
    }
  }
});

it('serializes the entire result identically across input orders', () => {
  const rows = [work, hide, '/work', unc, 'D:/fixture', 'C:\\fixture\\WORK'];
  function snapshot(inputs: string[]) {
    const forms = inputs.flatMap((row) =>
      ['posix', 'win32', undefined].map((tag) => ({
        row,
        tag,
        forms: readings(row, tag),
        placed: isWithin(work, row, tag),
      })),
    );
    const canonical = forms.flatMap((x) => x.forms).sort(compare);
    forms.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    return JSON.stringify({ canonical, forms });
  }
  expect(compare(canonicalize(work, 'win32'), canonicalize(work.toUpperCase(), 'win32'))).toBe(0);
  for (let i = 0; i < rows.length; i++) {
    expect(snapshot([...rows.slice(i), ...rows.slice(0, i)].reverse())).toBe(snapshot(rows));
  }
});

it.each([
  ['posix', '/fixture/work', '/fixture/hide'],
  ['win32', work, hide],
  ['win32', unc + '/work', unc + '/hide'],
])('checks fresh observations and seed identity with tagged %s row %s', (tag, row, other) => {
  expect(isWithin(row, row, tag)).toBe(true);
  expect(isWithin(other, row, tag)).toBe(false);
  expect(isWithin(row, row, tag, row)).toBe(true);
  expect(isWithin(row, row, tag, other)).toBe(false);
});
