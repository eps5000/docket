import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHAPE_CHANGE_SQL } from '../../src/domain/readiness.js';

const reference = readFileSync(
  new URL('../../../skills/docket-planner/references/readiness-check.md', import.meta.url),
  'utf8',
);
const readinessSource = readFileSync(
  new URL('../../src/domain/readiness.ts', import.meta.url),
  'utf8',
);
const planningPlan = readFileSync(
  new URL('../../../skills/docket-planner/references/planning-plan.md', import.meta.url),
  'utf8',
);
const planningBreakdown = readFileSync(
  new URL('../../../skills/docket-planner/references/planning-breakdown.md', import.meta.url),
  'utf8',
);

// Keep this inventory exact: adding a verifier input to the reference requires
// a currency rule and a behavioral regression in the same change.
const checkedInputs = [
  { line: 'Outcome stated.', markers: ['$.changed.outcome_md'] },
  { line: '2-6 criteria, each finishable by this ticket.', markers: ['$.changed.acceptance'] },
  {
    line: 'Closing evidence named in agent checks.',
    markers: ['checks.updated', 'check.updated'],
  },
  {
    line: 'A Bug has a `Regression test: <test path or name>` acceptance line and a matching agent check, or an owner-approved `no automated test: <reason>; process fix: <fix>` known gap.',
    markers: ['$.changed.acceptance', 'checks.updated', 'check.updated', '$.changed.known_gaps'],
  },
  {
    line: 'Human review only for what the owner does personally.',
    markers: ['human_review.declared', 'human_review.updated', 'human_review.removed'],
  },
  { line: 'Shared changes declared.', markers: ['shared.declared'] },
  {
    line: 'Links real, with the right `satisfied_when`.',
    markers: ['link.added', 'link.updated', 'link.removed'],
  },
  {
    line: 'No `blocks` link to a ticket in another epic. Link the epics instead, or move the tickets into the same epic; report an existing link as a blocking gap for each affected ticket.',
    markers: [],
    guard: 'assertNoCrossEpicTicketLinks',
  },
  { line: 'Planning outputs present for its type.', markers: ['document.added', "'planning'"] },
  { line: 'Within about 1-2 hours or a 1,500-line PR.', markers: ['$.changed.effort'] },
  {
    line: 'No open owner question.',
    markers: ['question.asked', 'question.answered', 'question.withdrawn'],
  },
  { line: 'Known gaps listed.', markers: ['$.changed.known_gaps'] },
] as const;

describe('DKT-253 readiness reference coverage', () => {
  it('keeps the ticket map in the unpinned work plan and checks new scope against approved design', () => {
    expect(planningPlan).toContain(
      'name: "workplan.md" }` for the ticket map, waves, task contracts, file ownership and sequencing',
    );
    expect(planningPlan).toContain('It is never approval-pinned.');
    expect(planningBreakdown).toContain(
      'Update `workplan.md` with ticket IDs, task contracts, ownership and waves',
    );
    expect(reference).toContain(
      'Use the approved design as the source of truth for every requirement, constraint and outcome.',
    );
    expect(reference).toContain(
      'report any extra outcome as new scope, not a breakdown correction.',
    );
    expect(reference).toContain(
      'Work-plan edits and verifier-driven ticket corrections do not reopen design approval.',
    );
  });

  it('accounts for every ticket input the independent verifier reads', () => {
    const section = reference.split('**Each ticket.**')[1]!.split('An Exploration')[0]!;
    const bullets = [...section.matchAll(/^- (.+)$/gm)].map((match) => match[1]);
    expect(bullets).toEqual(checkedInputs.map(({ line }) => line));
    for (const input of checkedInputs) {
      for (const marker of input.markers) expect(SHAPE_CHANGE_SQL, input.line).toContain(marker);
      if ('guard' in input) expect(readinessSource, input.line).toContain(input.guard);
    }
    expect(reference).toContain(
      'An Exploration needs only its question, time box and the decision it feeds.',
    );
    expect(SHAPE_CHANGE_SQL).toContain('$.changed.title');
    expect(SHAPE_CHANGE_SQL).toContain('$.changed.description_md');
    expect(SHAPE_CHANGE_SQL).toContain('$.changed.rollout');
    expect(SHAPE_CHANGE_SQL).toContain('$.changed.epic_id');
    expect(SHAPE_CHANGE_SQL).toContain('$.changed.type');
  });
});
