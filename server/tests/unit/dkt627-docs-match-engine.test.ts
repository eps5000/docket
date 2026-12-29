import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { ENGINE_OWNED } from '../../src/domain/workflow/transitions.js';

const skills = fileURLToPath(new URL('../../../skills/', import.meta.url));

// A command without a source status must be safe for epic work unless the
// instruction explicitly limits it to standalone work. Check every target,
// including structured examples, and distinguish refusals from directions.
function instructions(markdown: string) {
  const findings: { line: number; text: string }[] = [];
  const targets = new Set([...ENGINE_OWNED].map((move) => move.split('->')[1]));
  const pattern =
    /\bset_status[\s`"']+(?:\{[^}]*?\bstatus\s*:\s*["']?)?(\w+)\b|\b(?:owner|agent|producer|planner|you)\s+(?:makes?|moves?|sets?)\s+(?:(?:the|their|an?|this)\s+)?epic\s+(?:to\s+)?(\w+)\b/gi;
  for (const match of markdown.matchAll(pattern)) {
    const target = (match[1] ?? match[2]).toLowerCase();
    if (!targets.has(target)) continue;
    const before = markdown.slice(0, match.index);
    const after = markdown.slice(match.index + match[0].length);
    const prefix = before.split(/[.!?]\s|\n\n/).at(-1)!;
    if (/\b(?:never|do not|don't|cannot|standalone|legacy release)\b/i.test(prefix)) continue;
    if (/^[`"'}\s]*(?:is|will be) (?:refused|rejected)/i.test(after)) continue;
    findings.push({ line: before.split('\n').length, text: match[0] });
  }
  return findings;
}

interface Exception {
  file: string;
  text: string;
  ticket: `DKT-${number}`;
}

// One occurrence per entry. Remove the entry in the same PR that fixes it.
const exceptions: Exception[] = [];

function disagreements(files: Map<string, string>, allowed: Exception[]) {
  const remaining = [...allowed];
  const errors: string[] = [];
  for (const [file, markdown] of files) {
    for (const { line, text } of instructions(markdown)) {
      const index = remaining.findIndex((entry) => entry.file === file && entry.text === text);
      if (index < 0) errors.push(`${file}:${line} directs an engine-owned move: ${text}`);
      else remaining.splice(index, 1);
    }
  }
  for (const { file, text, ticket } of remaining) {
    errors.push(`Delete obsolete exception for ${ticket} in ${file}: ${text}`);
  }
  return errors;
}

it('bundled skills and references never instruct agents to make engine-owned moves', () => {
  const files = new Map<string, string>();
  for (const file of readdirSync(skills, { recursive: true })) {
    if (file.endsWith('.md'))
      files.set(file.replaceAll('\\', '/'), readFileSync(join(skills, file), 'utf8'));
  }
  expect(files.size).toBeGreaterThan(0);
  expect(disagreements(files, exceptions)).toEqual([]);
});

it('expires exact exceptions and rejects additional occurrences', () => {
  const file = 'example.md';
  const text = 'set_status done';
  const allowed: Exception[] = [{ file, text, ticket: 'DKT-627' }];
  const check = (body: string) => disagreements(new Map([[file, body]]), allowed);
  expect(check(text)).toEqual([]);
  expect(check(text + '\n' + text)).toHaveLength(1);
  expect(check('Follow next_action.')).toEqual([
    expect.stringContaining('Delete obsolete exception'),
  ]);
});

it('checks structured calls and prose while allowing standalone and refusal guidance', () => {
  expect(instructions('Use set_status { id, status: "review" }')).toHaveLength(1);
  expect(instructions('The producer moves the epic to Ready.')).toHaveLength(1);
  expect(instructions('For standalone tickets use set_status ready.')).toEqual([]);
  expect(instructions('`set_status done` is refused.')).toEqual([]);
  expect(instructions('Use set_status canceled.')).toEqual([]);
});
