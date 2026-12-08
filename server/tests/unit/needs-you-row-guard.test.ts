import { describe, expect, it } from 'vitest';
import {
  PROBLEM_KINDS,
  ownerActionSchema,
  renderResult,
  type Digest,
  type OwnerAction,
  type HandledByOthers,
} from '@docket/shared';
import {
  HANDLED_ROW_EXTRAS,
  NEEDS_YOU_ROW_TEXT_LIMIT,
  boundedHandledRow,
  boundedOwnerAction,
  type HandledKind,
} from '../../src/domain/needs-you-routing.js';

/** DKT-227 standing CI guard: every routed kind has an explicit fixture entry.
 * The `satisfies` maps fail typecheck when the schema or router adds a kind. */
const ownerFixtures = {
  review: true,
  question: true,
  agent_file: true,
  scope: true,
  triage: true,
  recovery: true,
  governance: true,
} satisfies Record<OwnerAction['kind'], true>;

const handledFixtures = {
  stale_run: true,
  failed_run: true,
  cycle: true,
  cross_epic_link: true,
  date_risk: true,
  canceled_blocker: true,
  deferred_verified_blocker: true,
  extra_backup_failed: true,
  backup_missed: true,
  orphaned_resources: true,
  unpushed_work: true,
  parked_too_long: true,
  resume_unattended: true,
  agent_files_drift: true,
  radar_conflict: true,
  wait_no_next_step: true,
  wait_owner_unasked: true,
  wait_missing_wake: true,
  dispatch_custody: true,
  dispatch_resources: true,
  idle_ticket: true,
  workflow_missing: true,
  workflow_switch_unreadable: true,
  workflow_transition_stale: true,
  promote_failed: true,
  check_in_overdue: true,
  missed_pickup: true,
  packet: true,
  question: true,
  resource_triage: true,
  backup_recovery: true,
  held_resource: true,
  overlap: true,
  undeclared_hold: true,
  resolution: true,
  decision: true,
  self_readied: true,
  planning: true,
  agent_file: true,
  person_wait_unmatched: true,
} satisfies Record<HandledKind, true>;

const longContent = `## Heading\n${'Long Markdown reason with a file body and effect. '.repeat(18)}\\n\n\`\`\`ts\nexport const x = 1;\n\`\`\``;
const unsafe = /\\n|\\r|## |```|\r|\n/;
const target = '/items/DKT-227';
const empty = { total: 0, rows: [] };
const digestWith = (
  owner: Digest['owner']['rows'] = [],
  problems: Digest['problems']['rows'] = [],
): Digest => ({
  project: 'DKT',
  cursor: '1',
  since: null,
  next_to_start: null,
  next_work: empty,
  bottlenecks: empty,
  ready: empty,
  runs: empty,
  blocked: empty,
  owner: { total: owner.length, rows: owner },
  problems: { total: problems.length, rows: problems },
  leases: empty,
  conflicts: empty,
  changed: empty,
});

describe('DKT-227 standing Needs You row guard', () => {
  it('has an explicit fixture for every owner and handled kind', () => {
    expect(Object.keys(ownerFixtures).sort()).toEqual(
      [...ownerActionSchema.shape.kind.options].sort(),
    );
    expect(Object.keys(handledFixtures).sort()).toEqual(
      [...PROBLEM_KINDS, ...HANDLED_ROW_EXTRAS].sort(),
    );
  });

  it.each(Object.keys(ownerFixtures) as OwnerAction['kind'][])(
    'bounds and links long %s owner content before Needs You and digest',
    (kind) => {
      const row = boundedOwnerAction({
        id: `ticket:${kind}`,
        kind,
        reason: longContent,
        action_text: longContent,
        sources: [`source:${kind}`],
        target,
        item_id: 'DKT-227',
      });
      const rendered = `${row.action_text} ${row.reason}`;
      expect(row.action_text.length).toBeLessThanOrEqual(200);
      expect(rendered.length).toBeLessThanOrEqual(NEEDS_YOU_ROW_TEXT_LIMIT);
      expect(rendered).not.toMatch(unsafe);
      expect(row.target).toBe(target);
      const digest = renderResult(
        'get_digest',
        digestWith([{ kind, item_id: row.item_id!, text: longContent, target }]),
      );
      const digestRow = digest.split('\n').find((line) => line.includes(` ${kind} `));
      expect(digestRow).toBeDefined();
      expect(digestRow!.length).toBeLessThanOrEqual(NEEDS_YOU_ROW_TEXT_LIMIT);
      expect(digestRow).not.toMatch(unsafe);
      expect(digestRow).toContain(target);
    },
  );

  it.each(Object.keys(handledFixtures) as HandledKind[])(
    'bounds and links long %s handled content before Needs You and digest',
    (kind) => {
      const row = boundedHandledRow({
        id: `problem:${kind}`,
        kind,
        reason: longContent,
        next_step: longContent,
        resolver: 'producer',
        target,
        item_id: 'DKT-227',
        escalated: false,
      } satisfies HandledByOthers);
      const rendered = `${row.reason} ${row.next_step}`;
      expect(rendered.length).toBeLessThanOrEqual(NEEDS_YOU_ROW_TEXT_LIMIT);
      expect(rendered).not.toMatch(unsafe);
      expect(row.target).toBe(target);
      if ((PROBLEM_KINDS as readonly string[]).includes(kind)) {
        const digest = renderResult(
          'get_digest',
          digestWith([], [{ id: row.id, kind, item_id: row.item_id, fix: longContent, target }]),
        );
        const digestRow = digest.split('\n').find((line) => line.includes(` ${kind} `));
        expect(digestRow).toBeDefined();
        expect(digestRow!.length).toBeLessThanOrEqual(NEEDS_YOU_ROW_TEXT_LIMIT);
        expect(digestRow).not.toMatch(unsafe);
        expect(digestRow).toContain(target);
      }
    },
  );
});
