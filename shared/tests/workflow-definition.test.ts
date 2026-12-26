import { describe, expect, it } from 'vitest';
import {
  BLOCKING_FACT_LABELS,
  DOCKET_DEFAULT,
  FACT_NAMES,
  WORKFLOW_FACT_NAMES,
} from '../src/workflow/index.js';
import type { FactExpr, WorkflowFactName } from '../src/workflow/index.js';

const epicRows = [
  ['idea', 'inbox'],
  ['requested', 'planning'],
  ['clarify', 'planning'],
  ['shaping', 'planning'],
  ['awaiting_approval', 'planning'],
  ['breakdown', 'planning'],
  ['verify', 'planning'],
  ['awaiting_approval', 'planning'],
  ['approved', 'ready'],
  ['building', 'progress'],
  ['release_checks', 'progress'],
  ['owner_review', 'review'],
  ['fixing_findings', 'review'],
  ['postmortem_pending', 'done'],
  ['released', 'done'],
  ['canceled', 'canceled'],
] as const;

const ticketRows = [
  ['drafting', 'planning'],
  ['shaped', 'planning'],
  ['triage', 'inbox'],
  ['scope_check', 'planning'],
  ['readiness_check', 'planning'],
  ['owner_scope_decision', 'planning'],
  ['claimable', 'ready'],
  ['waiting_on_dependency', 'ready'],
  // DKT-365: Ready would follow, but the estimate is missing (Build tickets only).
  ['drafting', 'planning'],
  ['working', 'progress'],
  ['parked', 'progress'],
  ['in_merge', 'progress'],
  ['reaching_review_env', 'progress'],
  ['regression_evidence', 'progress'],
  ['checkpoint', 'review'],
  ['delivered', 'done'],
  ['canceled', 'canceled'],
] as const;

function references(expr: FactExpr): WorkflowFactName[] {
  if (typeof expr === 'string') return [expr];
  if ('all' in expr) return expr.all.flatMap(references);
  if ('any' in expr) return expr.any.flatMap(references);
  return references(expr.not);
}

function compile(expr: FactExpr, bitFor: Map<WorkflowFactName, number>): (mask: number) => boolean {
  if (typeof expr === 'string') {
    const bit = bitFor.get(expr)!;
    return (mask) => (mask & (1 << bit)) !== 0;
  }
  if ('all' in expr) {
    const parts = expr.all.map((part) => compile(part, bitFor));
    return (mask) => parts.every((part) => part(mask));
  }
  if ('any' in expr) {
    const parts = expr.any.map((part) => compile(part, bitFor));
    return (mask) => parts.some((part) => part(mask));
  }
  const part = compile(expr.not, bitFor);
  return (mask) => !part(mask);
}

function matches(expr: FactExpr, facts: ReadonlySet<WorkflowFactName>): boolean {
  if (typeof expr === 'string') return facts.has(expr);
  if ('all' in expr) return expr.all.every((part) => matches(part, facts));
  if ('any' in expr) return expr.any.some((part) => matches(part, facts));
  return !matches(expr.not, facts);
}

describe('Docket default workflow definition', () => {
  it('matches the runtime review environment default for an unset Workflow switch', () => {
    expect(DOCKET_DEFAULT.switches.review_env).toBe('merge');
  });
  it('invalidates known tokens for release results without a production gate', () => {
    expect(DOCKET_DEFAULT.version).toBe(23);
  });

  it('has plain-language blocker labels for every workflow fact', () => {
    expect(Object.keys(BLOCKING_FACT_LABELS).sort()).toEqual([...FACT_NAMES].sort());
    for (const name of FACT_NAMES) {
      const label = BLOCKING_FACT_LABELS[name];
      expect(label).toBeTruthy();
      for (const raw of FACT_NAMES) expect(label).not.toContain(raw);
    }
  });
  it('lists the exact epic, Build ticket and standalone rows with their stored statuses', () => {
    expect(
      DOCKET_DEFAULT.epic.map(({ substatus, status }) => [substatus, status]).reverse(),
    ).toEqual(epicRows);
    expect(
      DOCKET_DEFAULT.ticket.map(({ substatus, status }) => [substatus, status]).reverse(),
    ).toEqual(ticketRows);
    expect(
      DOCKET_DEFAULT.standalone.map(({ substatus, status }) => [substatus, status]).reverse(),
    ).toEqual(
      ticketRows
        .filter(
          ([substatus]) =>
            !['shaped', 'scope_check', 'readiness_check', 'owner_scope_decision'].includes(
              substatus,
            ),
        )
        .filter((_, index) => index !== 4),
    );
  });

  it('routes each row to the actor named by the status table', () => {
    const epicOwners = [
      'owner',
      'producer',
      { if: 'owner_question_open', then: 'owner', else: 'planner' },
      { if: 'owner_question_open', then: 'owner', else: 'planner' },
      'owner',
      'planner',
      'verifier',
      'owner',
      'implementer',
      'implementer',
      'producer',
      'owner',
      { if: 'owner_bug_findings_open', then: 'implementer', else: 'producer' },
      { if: 'owner_question_open', then: 'owner', else: 'producer' },
      null,
      {
        if: 'owner_question_open',
        then: 'owner',
        else: { if: 'terminal_cleanup_pending', then: 'producer', else: null },
      },
    ];
    const ticketOwners = [
      'planner',
      { from: 'epic' },
      'producer',
      'verifier',
      'verifier',
      'owner',
      'implementer',
      { from: 'blocker' },
      'planner',
      'implementer',
      { from: 'park' },
      'implementer',
      'implementer',
      'implementer',
      'owner',
      null,
      null,
    ];
    expect(DOCKET_DEFAULT.epic.map((step) => step.next_owner).reverse()).toEqual(epicOwners);
    expect(DOCKET_DEFAULT.ticket.map((step) => step.next_owner).reverse()).toEqual(ticketOwners);
    expect(DOCKET_DEFAULT.standalone.map((step) => step.next_owner).reverse()).toEqual(
      ticketOwners.filter((_, index) => ![1, 3, 4, 5, 8].includes(index)),
    );
  });

  it('uses only declared facts in every gate and owner condition', () => {
    const declared = new Set<string>(WORKFLOW_FACT_NAMES);
    expect(FACT_NAMES).not.toContain('legacy_consent_pending');
    for (const step of [
      ...DOCKET_DEFAULT.epic,
      ...DOCKET_DEFAULT.ticket,
      ...DOCKET_DEFAULT.standalone,
    ]) {
      for (const fact of references(step.when)) expect(declared.has(fact)).toBe(true);
      if (step.next_owner && typeof step.next_owner === 'object' && 'if' in step.next_owner) {
        expect(new Set<string>(FACT_NAMES).has(step.next_owner.if)).toBe(true);
      }
    }
    expect(FACT_NAMES).toEqual(
      expect.arrayContaining([
        'open_bugs_none',
        'midflight_reasons_set',
        'resources_cleared',
        'postmortem_recorded',
      ]),
    );
    const buildDelivery = DOCKET_DEFAULT.ticket.find((step) => step.substatus === 'delivered')!;
    expect(references(buildDelivery.when)).not.toContain('legacy_release_ticket');
    expect(references(buildDelivery.when)).not.toContain('postmortem_recorded');
    expect(
      DOCKET_DEFAULT.release.every((step) => step.phase === 'release' || step.phase === 'closed'),
    ).toBe(true);
  });

  it('has an action for every live row and no placeholders beyond id and blocking', () => {
    const actions = (
      rule: (typeof DOCKET_DEFAULT.epic)[number]['next_action'],
    ): (string | null)[] =>
      rule === null || typeof rule === 'string'
        ? [rule]
        : 'if' in rule
          ? [...actions(rule.then), ...actions(rule.else)]
          : [rule.text];
    for (const step of [
      ...DOCKET_DEFAULT.epic,
      ...DOCKET_DEFAULT.ticket,
      ...DOCKET_DEFAULT.standalone,
    ]) {
      if (step.substatus === 'released' || step.substatus === 'delivered') {
        expect(step.next_action).toBeNull();
        expect(step.next_owner).toBeNull();
      } else {
        for (const action of actions(step.next_action)) {
          if (step.substatus === 'canceled' && action === null) continue;
          expect(action).toEqual(expect.any(String));
          expect(action!.trim().length).toBeGreaterThan(0);
          expect(
            [...action!.matchAll(/\{([^{}]+)\}/g)]
              .map((match) => match[1])
              .every((name) => name === 'id' || name === 'blocking'),
          ).toBe(true);
          expect(action!.replace(/\{(?:id|blocking)\}/g, '')).not.toMatch(/[{}]/);
        }
      }
    }
  });

  // The two Bug facts affect row selection only through their OR: either an
  // open ticket or a decided round awaiting a new packet selects fixing_findings.
  // Coalesce their bits here, then test their distinct owner/action paths above
  // and in the Release contract suite. The stale-packet fact is exercised in
  // a separate row-selection case below to keep the exhaustive 2^24 bound.
  it('selects one first-match epic step for every combination of its gate facts', () => {
    const names = [...new Set(DOCKET_DEFAULT.epic.flatMap((step) => references(step.when)))].filter(
      (name) =>
        ![
          'owner_bug_findings_since_packet',
          'review_bug_closed_since_packet',
          'epic_past_planning',
          'legacy_planning_cohort',
          'legacy_planning_engine',
          'release_unsettled_none',
          'release_review_checklist_complete',
          'release_checklist_complete',
          'no_undecided_human_review',
        ].includes(name),
    );
    const winners = new Set<string>();
    expect(names.length).toBeLessThanOrEqual(24);
    const bitFor = new Map<WorkflowFactName, number>(names.map((name, bit) => [name, bit]));
    bitFor.set('owner_bug_findings_since_packet', bitFor.get('owner_bug_findings_open')!);
    bitFor.set('review_bug_closed_since_packet', bitFor.get('owner_bug_findings_open')!);
    bitFor.set('epic_past_planning', bitFor.get('grandfathered')!);
    bitFor.set('legacy_planning_cohort', bitFor.get('planning_set_submitted')!);
    bitFor.set('legacy_planning_engine', bitFor.get('planning_set_submitted')!);
    bitFor.set('release_unsettled_none', bitFor.get('open_bugs_none')!);
    bitFor.set('release_review_checklist_complete', bitFor.get('open_bugs_none')!);
    bitFor.set('release_checklist_complete', bitFor.get('open_bugs_none')!);
    bitFor.set('no_undecided_human_review', bitFor.get('open_bugs_none')!);
    const gates = DOCKET_DEFAULT.epic.map((step) => compile(step.when, bitFor));
    for (let mask = 0; mask < 2 ** names.length; mask++) {
      const index = gates.findIndex((gate) => gate(mask));
      if (index < 0) throw new Error(`No epic step for fact mask ${mask}`);
      winners.add(DOCKET_DEFAULT.epic[index]!.substatus);
    }
    expect(winners).toEqual(new Set(epicRows.map(([substatus]) => substatus)));
  }, 20_000);

  it('sends a changed reviewed build to release checks before closing', () => {
    const facts = new Set<WorkflowFactName>([
      'grandfathered',
      'owner_accepted',
      'all_build_tickets_done',
      'open_bugs_none',
      'midflight_reasons_set',
      'release_unsettled_none',
      'release_review_checklist_complete',
      'release_checklist_complete',
      'no_undecided_human_review',
      'review_bug_closed_since_packet',
    ]);
    const selected = () => DOCKET_DEFAULT.epic.find((step) => matches(step.when, facts))?.substatus;
    expect(selected()).toBe('release_checks');
    facts.delete('review_bug_closed_since_packet');
    expect(selected()).toBe('postmortem_pending');
  });

  it('requires current owner approvals for the legacy Planning engine path', () => {
    const selected = (facts: WorkflowFactName[]) =>
      DOCKET_DEFAULT.epic.find((step) => matches(step.when, new Set(facts)))?.substatus;
    expect(selected(['legacy_planning_cohort', 'verifier_pass_current'])).toBe('awaiting_approval');
    expect(
      selected([
        'legacy_planning_cohort',
        'legacy_planning_engine',
        'verifier_pass_current',
        'lead_claimed',
      ]),
    ).toBe('clarify');
    expect(selected(['legacy_planning_cohort', 'legacy_planning_engine'])).toBe('clarify');
    expect(
      selected([
        'legacy_planning_cohort',
        'legacy_planning_engine',
        'verifier_pass_current',
        'approval_current',
      ]),
    ).toBe('approved');
  });

  it('keeps a detached promotion failure outside the epic close rule', () => {
    const facts = new Set<WorkflowFactName>([
      'owner_accepted',
      'promote_failed',
      'smoke_passed',
      'open_bugs_none',
      'midflight_reasons_set',
      'postmortem_recorded',
      'resources_cleared',
      'grandfathered',
      'all_build_tickets_done',
      'release_unsettled_none',
      'release_review_checklist_complete',
      'release_checklist_complete',
      'no_undecided_human_review',
    ]);
    const first = DOCKET_DEFAULT.epic.find((step) => matches(step.when, facts));
    expect(first?.substatus).toBe('released');
  });

  it('does not deliver a merged Build ticket with missing check evidence or undecided review', () => {
    const selected = (facts: WorkflowFactName[]) =>
      DOCKET_DEFAULT.ticket.find((step) => matches(step.when, new Set(['pr_merged', ...facts])))
        ?.substatus;
    expect(selected(['reached_review_env', 'no_undecided_human_review'])).toBe(
      'reaching_review_env',
    );
    expect(selected(['reached_review_env', 'agent_checks_evidenced'])).toBe('reaching_review_env');
    expect(
      selected(['reached_review_env', 'agent_checks_evidenced', 'no_undecided_human_review']),
    ).toBe('delivered');
  });
});
