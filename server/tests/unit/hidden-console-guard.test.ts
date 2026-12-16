/**
 * The hidden-console guard (DKT-782). On Windows a process started with
 * `detached: true` gets no console. Any console program it then starts (node,
 * git, gh, a shell) opens a new, visible console window that takes the focus
 * from whatever the owner is doing, and the window stays open while that
 * program runs. A test fixture did this on every run of the box tests.
 *
 * So, in every tracked script:
 *
 * 1. Child-process options that can be detached on Windows also set
 *    `windowsHide: true`.
 * 2. A file that starts such a process may itself run detached, so every
 *    child-process call in that file sets `windowsHide: true` too.
 *
 * `detached: process.platform !== 'win32'` (or `!WINDOWS`, or `false`) is never
 * detached on Windows, and needs nothing.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SELF = 'server/tests/unit/hidden-console-guard.test.ts';

/** Values that keep `detached` off on Windows. */
const OFF_ON_WINDOWS =
  /^(false|process\.platform\s*!==\s*['"]win32['"]|!\s*[\w$.]+|['"]win32['"]\s*!==\s*process\.platform)$/;
/** Keys that only child-process options have, so `{ detached: somePath }` elsewhere isn't one. */
const SPAWN_KEYS = /\b(stdio|windowsHide|shell|cwd|env|killSignal)\s*:/;
const CALL = /(?<![\w$])(spawn|spawnSync|execFile|execFileSync|fork)\s*\(/g;
const HIDDEN = /\bwindowsHide\s*:\s*true\b/;

/** Index just past the string, template or comment that starts at i, or i when none does. */
function skip(text: string, i: number): number {
  const c = text[i];
  if (c === '/' && text[i + 1] === '/') {
    const end = text.indexOf('\n', i);
    return end < 0 ? text.length : end;
  }
  if (c === '/' && text[i + 1] === '*') {
    const end = text.indexOf('*/', i + 2);
    return end < 0 ? text.length : end + 2;
  }
  if (c === '"' || c === "'" || c === '`') {
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === c) return j + 1;
    }
    return text.length;
  }
  return i;
}

/** For each opening bracket, the index of its closing one. */
function pairs(text: string): Map<number, number> {
  const out = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const next = skip(text, i);
    if (next !== i) {
      i = next - 1;
      continue;
    }
    const c = text.charAt(i);
    if ('({['.includes(c)) open.push(i);
    else if (')}]'.includes(c)) {
      const start = open.pop();
      if (start !== undefined) out.set(start, i);
    }
  }
  return out;
}

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

/** The problems in one file's text, as "line N: why". */
export function hiddenConsoleProblems(text: string): string[] {
  if (!/\bdetached\s*:/.test(text)) return [];
  const brackets = pairs(text);
  const problems: string[] = [];
  let detachedFile = false;
  for (const m of text.matchAll(/\bdetached\s*:\s*/g)) {
    const at = m.index;
    // The innermost object literal around this key.
    let start = -1;
    let end = -1;
    for (const [open, close] of brackets) {
      if (text[open] === '{' && open < at && close > at && open > start) {
        start = open;
        end = close;
      }
    }
    if (start < 0) continue;
    const object = text.slice(start, end + 1);
    if (!SPAWN_KEYS.test(object.replace(/\bdetached\s*:/, ''))) continue;
    const rest = text.slice(at + m[0].length, end);
    const value = (rest.split(/,|\n/)[0] ?? '').trim();
    if (OFF_ON_WINDOWS.test(value)) continue;
    detachedFile = true;
    if (!HIDDEN.test(object)) {
      problems.push(`line ${lineOf(text, at)}: detached on Windows without windowsHide: true`);
    }
  }
  if (!detachedFile) return problems;
  for (const m of text.matchAll(CALL)) {
    const open = m.index + m[0].length - 1;
    const close = brackets.get(open);
    if (close === undefined) continue;
    const before = text.slice(Math.max(0, m.index - 20), m.index);
    if (/(function|import)\s*$/.test(before)) continue;
    if (!HIDDEN.test(text.slice(open, close))) {
      problems.push(
        `line ${lineOf(text, m.index)}: ${m[1]} without windowsHide: true in a file that starts detached processes`,
      );
    }
  }
  return problems;
}

describe('hidden-console guard (DKT-782)', () => {
  it('flags a detached spawn, and the plain spawns beside it, until each one hides its window', () => {
    const bad = [
      "import { spawn } from 'node:child_process';",
      "spawn(process.execPath, ['a'], { stdio: 'ignore', detached: true });",
      "spawn(process.execPath, ['b'], { stdio: 'inherit' });",
      "const options = { stdio: 'ignore', detached: process.platform === 'win32' };",
    ].join('\n');
    expect(hiddenConsoleProblems(bad)).toEqual([
      'line 2: detached on Windows without windowsHide: true',
      'line 4: detached on Windows without windowsHide: true',
      'line 2: spawn without windowsHide: true in a file that starts detached processes',
      'line 3: spawn without windowsHide: true in a file that starts detached processes',
    ]);
    const good = bad.replaceAll("stdio: '", "windowsHide: true, stdio: '");
    expect(hiddenConsoleProblems(good)).toEqual([]);
  });

  it('leaves alone options that are never detached on Windows, and objects that are not spawn options', () => {
    const fine = [
      "spawn(cmd, args, { stdio: 'pipe', detached: process.platform !== 'win32' });",
      'spawn(cmd, args, { cwd: dir, detached: !WINDOWS });',
      "execFileSync('git', ['status']);",
      'const paths = { main: one, detached: join(dir, "wt") };',
    ].join('\n');
    expect(hiddenConsoleProblems(fine)).toEqual([]);
  });

  it('holds for every tracked script', () => {
    const files = execFileSync(
      'git',
      ['ls-files', '--', '*.js', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.mts', '*.cts'],
      { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
    )
      .split('\n')
      .filter((file) => file && file !== SELF && !file.includes('node_modules/'));
    const problems = files.flatMap((file) =>
      hiddenConsoleProblems(readFileSync(join(ROOT, file), 'utf8')).map((p) => `${file} ${p}`),
    );
    expect(problems).toEqual([]);
  });
});
