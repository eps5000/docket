/**
 * Reviews 1 and 2 of DKT-657: every read of a review packet's discussion state
 * goes through `src/domain/packet-talk.ts`, which answers "not discussed" while
 * several questions are off. This source guard is a tripwire against the
 * ordinary ways round it:
 *
 * (a) Outside packet-talk.ts, no server file names `discussion_at`,
 *     `discussion_text` or `discussion_told_at` in any form (property,
 *     destructured name, string, bracket key, comment), except the question
 *     files that own those columns on `questions` (DKT-608), listed by name;
 *     a listed file may not also query packets.
 * (b) No whole-row read of packets (`SELECT *`, `packets.*`, `p.*`) outside
 *     packet-talk.ts, except the one packet reader in packets.ts, which strips
 *     the three columns before a row leaves it (tested in
 *     tests/integration/dkt306-discuss-review.test.ts).
 *
 * Known gap: a column name built at run time (`'discussion' + '_at'`) or a
 * write context's generic `w.get('packets', id)` row passed on whole still gets
 * past it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..', 'src');
const HELPER = 'domain/packet-talk.ts';
/** The one packet reader: its single whole-row SELECT, stripped by packet-talk.ts. */
const READER = 'domain/packets.ts';
/** Files that own the same columns on `questions` (DKT-608), or declare them. */
const QUESTION_FILES = new Set([
  'db/schema.ts',
  'domain/questions/discuss.ts',
  'domain/questions/entries.ts',
  'domain/questions/later.ts',
  'domain/questions/rules.ts',
  'domain/questions/set.ts',
  'domain/questions/shown.ts',
  'domain/questions/state.ts',
]);

interface Source {
  path: string;
  text: string;
}

const COLUMN = /discussion_(?:at|text|told_at)/;
/** A string or template literal (one level of template nesting is enough here). */
const LITERAL =
  /`(?:[^`\\]|\\.|\$\{(?:[^`}]|`[^`]*`)*\})*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
const SQL_ON_PACKETS = /\b(?:FROM|JOIN|UPDATE|INTO)\s+packets\b/i;
const ROW_ON_PACKETS = /\b(?:get|require|update|insert|remove|delete)\(\s*['"`]packets['"`]/;

/** Literals that read whole packet rows. */
function wholeRows(text: string): string[] {
  return (text.match(LITERAL) ?? []).filter((lit) => {
    if (!/\b(?:FROM|JOIN)\s+packets\b/i.test(lit)) return false;
    if (/SELECT\s+\*/i.test(lit) || /\bpackets\.\*/.test(lit)) return true;
    const aliases = [...lit.matchAll(/\b(?:FROM|JOIN)\s+packets\s+(?:AS\s+)?(\w+)/gi)]
      .map((m) => m[1]!)
      .filter((a) => !/^(WHERE|JOIN|ON|ORDER|GROUP|LIMIT|INNER|LEFT)$/i.test(a));
    return aliases.some((a) => new RegExp(`\\b${a}\\.\\*`).test(lit));
  });
}

/** Everything the guard refuses in these sources. */
function offences(sources: readonly Source[]): string[] {
  const out: string[] = [];
  for (const { path, text } of sources) {
    if (path === HELPER) continue;
    if (QUESTION_FILES.has(path)) {
      const queries = (text.match(LITERAL) ?? []).some((lit) => SQL_ON_PACKETS.test(lit));
      if (queries || ROW_ON_PACKETS.test(text))
        out.push(`${path}: names a discussion column and queries packets`);
    } else {
      text.split('\n').forEach((line, i) => {
        if (COLUMN.test(line)) out.push(`${path}:${i + 1}: ${line.trim()}`);
      });
    }
    const rows = wholeRows(text);
    const allowed = path === READER ? 1 : 0;
    if (rows.length > allowed)
      out.push(
        ...rows.map(
          (lit) => `${path}: whole packet rows: ${lit.slice(0, 70).replace(/\s+/g, ' ')}`,
        ),
      );
  }
  return out;
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'migrations' ? [] : files(path);
    return name.endsWith('.ts') ? [path] : [];
  });
}

const sources: Source[] = files(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8'),
}));

/** The ways round it the guard must catch (review 2). */
const PROBES: Record<string, Source> = {
  destructured: {
    path: 'domain/probe-destructured.ts',
    text: `export const talkOf = (db: Db, id: string) => {
  const { discussion_at } = db.sqlite.prepare('SELECT * FROM packets WHERE id = ?').get(id) as { discussion_at: string | null };
  return discussion_at;
};`,
  },
  bracket: {
    path: 'domain/probe-bracket.ts',
    text: `export const talkOf = (w: WriteContext, id: string) =>
  (w.get('packets', id) as Record<string, unknown>)['discussion_at'] !== null;`,
  },
  wholeRowAlias: {
    path: 'domain/probe-alias.ts',
    text: `export const rows = (db: Db) =>
  db.sqlite.prepare("SELECT p.*, i.title FROM packets p JOIN items i ON i.id = p.item_id").all();`,
  },
  questionFileOnPackets: {
    path: 'domain/questions/state.ts',
    text: `const talk = (db: Db, id: string) =>
  db.sqlite.prepare('SELECT state FROM packets WHERE id = ?').get(id) as { state: string };
export const asked = (q: { discussion_at: string | null }) => q.discussion_at !== null;`,
  },
  secondReader: {
    path: READER,
    text: `const a = (db: Db) => db.sqlite.prepare('SELECT * FROM packets').all();
const b = (db: Db) => db.sqlite.prepare('SELECT * FROM packets WHERE id = ?').get('x');`,
  },
};

describe('packet discussion reads go through packet-talk.ts', () => {
  it('finds the server sources and the helper', () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.some((s) => s.path === HELPER)).toBe(true);
  });

  it('no server file reads a packet’s talk, or whole packet rows, outside it', () => {
    expect(offences(sources)).toEqual([]);
  });

  it.each(Object.entries(PROBES))('catches the %s way round it', (_name, probe) => {
    expect(offences([probe]).length).toBeGreaterThan(0);
  });
});
