import { describe, expect, it } from 'vitest';
import {
  PROBLEM_KINDS,
  ownerActionSchema,
  renderResult,
  type Digest,
  type NeedsYouResponse,
  type OwnerAction,
  type HandledByOthers,
} from '@docket/shared';
import type { Db } from '../../src/db/client.js';
import { ownerRows, problemRows } from '../../src/domain/digest.js';
import {
  HANDLED_ROW_EXTRAS,
  NEEDS_YOU_ROW_TEXT_LIMIT,
  boundedHandledRow,
  boundedOwnerAction,
  routeNeedsYou,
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
  cleanup_failed: true,
  github_sync: true,
  merge_queue_failure: true,
  cycle: true,
  cross_epic_link: true,
  stalled_chain: true,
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
  append_only_bare: true,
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
  discussion_quiet: true,
  worker_restart_exhausted: true,
  start_stopped: true,
  requested_worker_lost: true,
  packet: true,
  question: true,
  resource_triage: true,
  backup_recovery: true,
  held_resource: true,
  overlap: true,
  undeclared_hold: true,
  resolution: true,
  self_readied: true,
  planning: true,
  agent_file: true,
  person_wait_unmatched: true,
} satisfies Record<HandledKind, true>;

const longContent = `## Heading\n${'Long Markdown reason with a file body and effect. '.repeat(18)}\\n\n\`\`\`ts\nexport const x = 1;\n\`\`\``;
const unsafe = /\\n|\\r|## |```|\r|\n/;
const unsafeDigestText = /\\n|\\r|## |```/;
const target = '/items/DKT-227';
const empty = { total: 0, rows: [] };
const emptyView = (): NeedsYouResponse => ({
  for_you_now: [],
  problems: [],
  deferred: [],
  planning_queue: [],
  agent_counts: {},
});
const db = { sqlite: { prepare: () => ({ all: () => [] }) } } as unknown as Db;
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

  it('bounds long packet and problem text through the real Needs You and digest producers', () => {
    const view: NeedsYouResponse = {
      ...emptyView(),
      for_you_now: [
        {
          kind: 'packet',
          item_id: 'DKT-227',
          title: 'Workflow handoff',
          project: 'DKT',
          packet_id: 'packet:DKT-227',
          round: 1,
          to_verify: 1,
          estimate: '5 min',
          stale: false,
          built_from_commit: 'abcdef0',
          submitted_at: '2026-12-08T00:00:00Z',
          judgments: [longContent],
        },
      ],
      problems: [
        {
          id: 'failed_run:DKT-227',
          kind: 'failed_run',
          item_id: 'DKT-227',
          title: 'Workflow handoff',
          reason: longContent,
          related: [],
          link_id: null,
          run_id: null,
          resource_ids: [],
        },
      ],
    };
    const routed = routeNeedsYou(view, db, 'all', '2026-12-08T01:00:00Z');
    const page = { ...view, ...routed };
    const action = routed.owner_actions!.find((row) => row.kind === 'review')!;
    const handled = routed.handled_by_others!.find((row) => row.kind === 'failed_run')!;
    expect(`${action.action_text} ${action.reason}`.length).toBeLessThanOrEqual(
      NEEDS_YOU_ROW_TEXT_LIMIT,
    );
    expect(`${action.action_text} ${action.reason}`).not.toMatch(unsafe);
    expect(action.target).toBe(target);
    expect(`${handled.reason} ${handled.next_step}`.length).toBeLessThanOrEqual(
      NEEDS_YOU_ROW_TEXT_LIMIT,
    );
    expect(`${handled.reason} ${handled.next_step}`).not.toMatch(unsafe);
    expect(handled.target).toBe(`${target}?problem=failed_run%3ADKT-227`);
    const owner = ownerRows(page, '2026-12-08T01:00:00Z');
    const problems = problemRows(page);
    expect(owner[0]?.target).toBe(target);
    expect(problems[0]?.target).toBe(handled.target);
    const text = renderResult('get_digest', digestWith(owner, problems));
    expect(text).not.toMatch(unsafeDigestText);
    expect(text).toContain(target);
    expect(text).toContain(handled.target);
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
      expect(row.action_text.length).toBeLessThanOrEqual(220);
      expect(rendered.length).toBeLessThanOrEqual(NEEDS_YOU_ROW_TEXT_LIMIT);
      expect(rendered).not.toMatch(unsafe);
      expect(row.target).toBe(target);
      const digestRows = ownerRows(
        { ...emptyView(), owner_actions: [row] },
        '2026-12-08T00:00:00Z',
      );
      expect(digestRows[0]?.target).toBe(target);
      const digest = renderResult('get_digest', digestWith(digestRows));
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
      const digestRows = problemRows({ ...emptyView(), handled_by_others: [row] });
      expect(digestRows[0]?.target).toBe(target);
      const digest = renderResult('get_digest', digestWith([], digestRows));
      const digestRow = digest.split('\n').find((line) => line.includes(` ${kind} `));
      expect(digestRow).toBeDefined();
      expect(digestRow!.length).toBeLessThanOrEqual(NEEDS_YOU_ROW_TEXT_LIMIT);
      expect(digestRow).not.toMatch(unsafe);
      expect(digestRow).toContain(target);
    },
  );
});
