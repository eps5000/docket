import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string) => {
  const full = fileURLToPath(new URL(`../../../${path}`, import.meta.url));
  return existsSync(full) ? readFileSync(full, 'utf8') : '';
};

const notes = read('docs/templates/WORKFLOW-starter.md');
const producer = read('skills/docket-producer/SKILL.md');
const planner = read('skills/docket-planner/SKILL.md');
const worker = read('skills/docket-worker/SKILL.md');
const scope = read('skills/docket-producer/references/verifier.md');

describe('DKT-264 shipped workflow instructions', () => {
  it('makes Clarify and one planning-set approval explicit', () => {
    for (const text of [notes, producer, planner]) {
      expect(text).toMatch(/Clarify[\s\S]*ask.*owner/i);
      expect(text).toMatch(/owner.*confirm.*outcomes/i);
      expect(text).toMatch(/spec.*plan.*prototype.*(?:set|together)/i);
    }
  });

  it('points agents to computed next_action after an engine_owned refusal', () => {
    for (const text of [notes, producer, worker]) {
      expect(text).toContain('next_action');
      expect(text).toContain('engine_owned');
    }
    expect(worker).not.toMatch(/set_status \{ status: "done"/);
  });

  it('routes bugs directly to an implementer and keeps the producer out of fixes', () => {
    for (const text of [notes, producer, scope]) {
      expect(text).toMatch(/bug.*skip.*scope test/i);
      expect(text).toMatch(/producer.*write.*dispatch.*(?:fixer|implementer)/i);
    }
  });

  it('gates detailed scope guidance and orders the ambiguous case', () => {
    expect(producer).toContain('references/verifier.md');
    expect(scope).toContain('**Read when:**');
    expect(scope).toContain("**Don't read when:**");
    for (const criterion of ['letter', 'spirit', 'maintainable', 'pain', 'future options']) {
      expect(scope).toContain(criterion);
    }
    expect(scope).toMatch(/first.*letter.*spirit[\s\S]*reversible[\s\S]*owner/i);
    expect(scope).toMatch(/planning_gap.*execution_miss/);
  });

  it('uses event waiting, delta reads, and a post-Done postmortem', () => {
    expect(producer).toMatch(/docket-wait[\s\S]*known/);
    expect(notes).toMatch(/docket-wait.*get_context.*known/);
    for (const text of [notes, producer]) {
      expect(text).toMatch(/after Done.*postmortem/i);
    }
    expect(worker).toMatch(/within the approved plan.*(?:decide|ask)/i);
  });
});
