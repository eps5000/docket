/**
 * Review 1 of DKT-657: every read of a review packet's discussion state goes
 * through `src/domain/packet-talk.ts`, which answers "not discussed" while
 * several questions are off. This source guard fails when any other server file
 * names the packets table and a discussion column in one SQL string, or reads a
 * discussion column off a packet object, so a new read can't skip the switch.
 * Questions keep their own columns (DKT-608): `q.` and `question.` reads are theirs.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..', 'src');
const HELPER = 'domain/packet-talk.ts';
/** The schema declares the columns; migrations create them. */
const SKIP = new Set(['db/schema.ts']);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'migrations' ? [] : files(path);
    return name.endsWith('.ts') ? [path] : [];
  });
}

const COLUMN = /discussion_(?:at|text|told_at)/;
/** A string or template literal (one level of template nesting is enough here). */
const LITERAL =
  /`(?:[^`\\]|\\.|\$\{(?:[^`}]|`[^`]*`)*\})*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
/** A discussion column read off something that isn't a question. */
const PACKET_READ = /\b(?!q\b|question\b)[A-Za-z_]\w*\??\.discussion_(?:at|text|told_at)\b/;

describe('packet discussion reads go through packet-talk.ts', () => {
  const sources = files(SRC)
    .map((path) => ({
      path: relative(SRC, path).replace(/\\/g, '/'),
      text: readFileSync(path, 'utf8'),
    }))
    .filter((f) => f.path !== HELPER && !SKIP.has(f.path));

  it('finds the server sources', () => {
    expect(sources.length).toBeGreaterThan(100);
  });

  it('no other SQL names packets with a discussion column', () => {
    const offenders = sources.flatMap((f) =>
      (f.text.match(LITERAL) ?? [])
        .filter((lit) => /\bpackets\b/.test(lit) && COLUMN.test(lit))
        .map((lit) => `${f.path}: ${lit.slice(0, 80).replace(/\s+/g, ' ')}`),
    );
    expect(offenders).toEqual([]);
  });

  it('no other file reads a discussion column off a packet', () => {
    const offenders = sources.flatMap((f) =>
      f.text
        .split('\n')
        .map((line, i) => ({ line, n: i + 1 }))
        .filter(
          ({ line }) =>
            PACKET_READ.test(line) && !line.trim().startsWith('*') && !line.trim().startsWith('//'),
        )
        // Questions' own state (DKT-608) lives under questions/; discuss.ts holds both.
        .filter(
          () => !f.path.startsWith('domain/questions/') || f.path === 'domain/questions/discuss.ts',
        )
        .map(({ line, n }) => `${f.path}:${n}: ${line.trim()}`),
    );
    expect(offenders).toEqual([]);
  });
});
