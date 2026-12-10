import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const decisions = join(ROOT, 'docs', 'decisions');
const section14 = readFileSync(join(ROOT, 'docs', 'BUILD_SPEC.md'), 'utf8').split(
  '## 14. Decisions log',
)[1];

function newDecisionErrors(spec: string, names: string[]): string[] {
  const errors: string[] = [];
  const log = spec.split('## 14. Decisions log')[1] ?? '';
  const rehome =
    'remove the row from BUILD_SPEC §14; add docs/decisions/DKT-<n>.md with Decision and Applies to; leave history.md unchanged';
  if (/^\|\s*T?\d+\b/m.test(log)) errors.push(rehome);
  if (!log.includes('docs/decisions/'))
    errors.push('§14 needs a docs/decisions/ pointer; ' + rehome);
  for (const name of names) {
    if (!/^DKT-\d+(?:-[a-z0-9]+)*\.md$/.test(name))
      errors.push(`invalid decision filename: ${name}; ${rehome}`);
  }
  return errors;
}

describe('decision files (DKT-357)', () => {
  it('keeps BUILD_SPEC §14 as an index and gives each new decision a ticket-keyed file', () => {
    const names = (existsSync(decisions) ? readdirSync(decisions) : []).filter(
      (name) => name.endsWith('.md') && name !== 'README.md' && name !== 'history.md',
    );
    expect(
      newDecisionErrors(readFileSync(join(ROOT, 'docs', 'BUILD_SPEC.md'), 'utf8'), names),
    ).toEqual([]);
    expect(names).toContain('DKT-357.md');
    for (const name of names) {
      const body = readFileSync(join(decisions, name), 'utf8');
      expect(body).toContain(`# ${name.slice(0, -3)}`);
      expect(body).toMatch(/## Decision\n\s*\S/);
      expect(body).toMatch(/## Applies to\n\s*\S/);
    }
    const history = readFileSync(join(decisions, 'history.md'), 'utf8').replace(/\r\n/g, '\n');
    expect(history).toContain('| T88 **(bug, DKT-232)** |');
    expect(history).toContain('| T94 **(bug, DKT-355)** |');
    expect(
      createHash('sha256').update(history).digest('hex'),
      'history.md is frozen; move the row to docs/decisions/DKT-<n>.md',
    ).toBe('883aef93434377123ae582bb30204f434c1fecbb53d5251824b1a724cdb639b9');
    expect(section14).toContain('(decisions/history.md)');
  });

  it('rejects a new table row or a filename without a ticket key', () => {
    const spec = '## 14. Decisions log\n\nSee docs/decisions/.\n';
    const rowError = newDecisionErrors(
      `${spec}| T93 **(bug, DKT-999)** | New choice | §2 |\n`,
      [],
    )[0];
    expect(rowError).toContain('remove the row from BUILD_SPEC §14');
    expect(rowError).toContain('docs/decisions/DKT-<n>.md');
    expect(rowError).toContain('Decision and Applies to');
    expect(rowError).toContain('leave history.md unchanged');
    const nameError = newDecisionErrors(spec, ['T099.md'])[0];
    expect(nameError).toContain('docs/decisions/DKT-<n>.md');
    expect(nameError).toContain('Decision and Applies to');
  });

  it('merges two independent decision additions without a content conflict', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dkt357-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      git('init', '-b', 'main');
      mkdirSync(join(dir, 'docs', 'decisions'), { recursive: true });
      writeFileSync(join(dir, 'docs', 'decisions', 'README.md'), 'Decision index\n');
      git('add', '.');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'base');
      git('checkout', '-b', 'first');
      writeFileSync(join(dir, 'docs', 'decisions', 'DKT-901.md'), '# DKT-901\n');
      git('add', '.');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'first');
      git('checkout', 'main');
      git('checkout', '-b', 'second');
      writeFileSync(join(dir, 'docs', 'decisions', 'DKT-902.md'), '# DKT-902\n');
      git('add', '.');
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '-m',
        'second',
      );
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'merge',
        '--no-ff',
        'first',
      );
      expect(readdirSync(join(dir, 'docs', 'decisions'))).toEqual([
        'DKT-901.md',
        'DKT-902.md',
        'README.md',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
