import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { releaseGates } from '../../src/domain/release.js';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { legacyRelease } from '../release-helpers.js';
import {
  addProject,
  declareNone,
  emptyPostmortem,
  forceStatus,
  startDomain,
  type Domain,
} from '../us1-helpers.js';
import { decide, packetArgs } from '../us3-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ env: { DOCKET_ENGINE_WRITES: '' }, seed: false });
  addProject(d, 'TST');
});
afterEach(() => d.cleanup());

function releasePath(legacy = false) {
  const maker = d.agent('claude', { label: 'maker' });
  const epic = d.write(maker, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Epic',
      title: 'Review release',
      priority: 2,
      status: 'planning',
    }),
  ).id;
  declareNone(d, epic);
  emptyPostmortem(d, epic);
  forceStatus(d, epic, 'progress');
  const id = legacy ? legacyRelease(d.server.runtime.write, epic, { status: 'ready' }) : epic;
  if (legacy) declareNone(d, id);
  else forceStatus(d, id, 'ready');
  const run_id = d.write(maker, (w, s) => s.runs.claim(w, { id, agent_label: 'producer' })).run_id;
  const producer = d.agent('claude', { label: 'producer', run_id });
  forceStatus(d, id, 'progress');
  return { epic, id, producer };
}

const target = 'Verify target: docket-dev http://127.0.0.1:7421 version abc1234.';

function setReviewEnvironment(content_md: string) {
  d.write(OWNER_ACTOR, (w) =>
    saveWorkflowEdit(w, {
      project: 'TST',
      content_md,
      note: null,
      author: 'owner',
      how: 'You saved',
    }),
  );
}

describe('DKT-155 after-review release gates', () => {
  it('requires a non-DKT project’s named review environment', () => {
    setReviewEnvironment('## Switches\n- Review environment: shared Dev');
    const { id, producer } = releasePath();
    d.write(producer, (w, s) => s.humanReview.declare(w, { id, items: ['Judge staged release'] }));
    for (const how of [
      ['Verify target: docket-dev http://127.0.0.1:7421 version abc1234.'],
      ['Verify target: shared Dev http://127.0.0.1:7421.'],
    ]) {
      expect(
        d.fails(producer, (w, s) => s.packets.submit(w, packetArgs(id, { how })), 'validation')
          .message,
      ).toContain('shared Dev');
    }
    expect(
      d.write(producer, (w, s) =>
        s.packets.submit(
          w,
          packetArgs(id, {
            how: ['Verify target: shared Dev http://127.0.0.1:7421 version abc1234.'],
          }),
        ),
      ).item.status,
    ).toBe('review');
  });

  it('matches a configured name as whole words with normalized whitespace', () => {
    setReviewEnvironment('## Switches\n- Review environment: Dev');
    const { id, producer } = releasePath();
    d.write(producer, (w, s) => s.humanReview.declare(w, { id, items: ['Judge staged release'] }));
    expect(
      d.fails(
        producer,
        (w, s) => s.packets.submit(w, packetArgs(id, { how: [target] })),
        'validation',
      ).message,
    ).toContain('Dev');
    setReviewEnvironment('## Switches\n- Review environment: shared Dev');
    expect(
      d.write(producer, (w, s) =>
        s.packets.submit(
          w,
          packetArgs(id, {
            how: ['Verify target: shared  Dev http://127.0.0.1:7421 version abc1234.'],
          }),
        ),
      ).item.status,
    ).toBe('review');
  });

  for (const notes of [
    null,
    '## Switches\n- Review environment:',
    '## Switches\n- Review environment: merge',
  ]) {
    it(`${notes === null ? 'unset notes' : notes.endsWith('merge') ? 'explicit merge' : 'unreadable switch'} keeps the legacy target`, () => {
      if (notes !== null) setReviewEnvironment(notes);
      const { id, producer } = releasePath();
      d.write(producer, (w, s) =>
        s.humanReview.declare(w, { id, items: ['Judge staged release'] }),
      );
      expect(
        d.fails(
          producer,
          (w, s) =>
            s.packets.submit(
              w,
              packetArgs(id, {
                how: ['Verify target: shared Dev http://127.0.0.1:7421 version abc1234.'],
              }),
            ),
          'validation',
        ).message,
      ).toContain('docket-dev');
      expect(
        d.write(producer, (w, s) =>
          s.packets.submit(
            w,
            packetArgs(id, {
              how: ['Verify target: http://127.0.0.1:7421 docket-dev version abc1234.'],
            }),
          ),
        ).item.status,
      ).toBe('review');
    });
  }
  for (const legacy of [false, true]) {
    it(`${legacy ? 'legacy Release' : 'epic'} reaches Review with later checks and steps open, but not Done`, () => {
      const { epic, id, producer } = releasePath(legacy);
      d.write(producer, (w, s) =>
        s.checklist.setPlan(w, { id, mode: 'patch', steps: [{ text: 'Deploy after acceptance' }] }),
      );
      const checks = d.write(producer, (w, s) =>
        s.checklist.setChecks(w, {
          id,
          mode: 'patch',
          checks: [
            {
              text: 'CI passed',
              state: 'pass',
              evidence: 'CI run on review build',
              provenance: 'agent',
            },
            {
              text: 'Review environment check after review',
              after_review: true,
              provenance: 'agent',
            },
          ],
        }),
      ).checks;
      const later = checks[1]!;
      expect(later).toMatchObject({ state: 'todo', after_review: true });
      d.write(producer, (w, s) =>
        s.humanReview.declare(w, { id, items: ['Judge staged release'] }),
      );
      expect(
        releaseGates(
          d.server.runtime.db,
          d.server.runtime.config,
          { id, epic_id: legacy ? epic : null, type: legacy ? 'Release' : 'Epic' },
          undefined,
          'review',
        ),
      ).toEqual([]);
      const submitted = d.write(producer, (w, s) =>
        s.packets.submit(w, packetArgs(id, { how: [target] })),
      );
      expect(submitted.item.status).toBe('review');
      expect(d.services.views.itemDetail(d.read(), { id }).open_packet?.verify_target).toBe(
        'docket-dev http://127.0.0.1:7421 version abc1234.',
      );
      expect(d.services.views.itemDetail(d.read(), { id }).item.checklist.checks[1]).toMatchObject({
        after_review: true,
        state: 'todo',
      });
      const hr = d.row<{ id: string }>('SELECT id FROM hr_items WHERE item_id = ?', id);
      expect(decide(d, id, 1, [{ hr_item_id: hr.id, kind: 'approve' }]).outcome).toBe('progress');
      expect(
        d.fails(producer, (w, s) => s.items.setStatus(w, { id, status: 'done' }), 'release_gates')
          .message,
      ).toContain('Review environment check after review');
      if (legacy) {
        expect(
          d.fails(
            producer,
            (w, s) => s.checklist.updateCheck(w, { id, check_id: later.id, state: 'skipped' }),
            'validation',
          ).message,
        ).toContain('reason');
        expect(
          d.fails(
            producer,
            (w, s) =>
              s.checklist.setChecks(w, {
                id,
                mode: 'patch',
                checks: [{ id: later.id, state: 'skipped', provenance: 'agent' }],
              }),
            'validation',
          ).message,
        ).toContain('reason');
        d.write(producer, (w, s) =>
          s.checklist.updateCheck(w, {
            id,
            check_id: later.id,
            state: 'fail',
            evidence: 'Earlier failed smoke',
          }),
        );
        expect(
          d.fails(
            producer,
            (w, s) => s.checklist.updateCheck(w, { id, check_id: later.id, state: 'skipped' }),
            'validation',
          ).message,
        ).toContain('reason');
      }
      d.write(producer, (w, s) =>
        s.checklist.updateCheck(w, {
          id,
          check_id: later.id,
          state: legacy ? 'skipped' : 'pass',
          evidence: legacy
            ? 'Staging only; review-environment smoke deferred with reason'
            : 'Review environment check passed after approval',
        }),
      );
      expect(
        d.fails(producer, (w, s) => s.items.setStatus(w, { id, status: 'done' }), 'release_gates')
          .message,
      ).toContain('Deploy after acceptance');
      const step = d.row<{ id: string }>('SELECT id FROM work_steps WHERE item_id = ?', id);
      d.write(producer, (w, s) =>
        s.checklist.updateStep(w, { id, step_id: step.id, state: 'done' }),
      );
      d.write(producer, (w, s) => s.items.setStatus(w, { id, status: 'done' }));
      expect(d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', id).status).toBe(
        'done',
      );
    });
  }

  for (const legacy of [false, true]) {
    for (const state of ['todo', 'fail'] as const) {
      it(`${legacy ? 'legacy Release' : 'epic'} refuses Review with an ordinary ${state} check`, () => {
        const { id, producer } = releasePath(legacy);
        d.write(producer, (w, s) =>
          s.checklist.setChecks(w, {
            id,
            mode: 'patch',
            checks: [{ text: 'Required before review', state, provenance: 'agent' }],
          }),
        );
        d.write(producer, (w, s) =>
          s.humanReview.declare(w, { id, items: ['Judge staged release'] }),
        );
        expect(
          d.fails(
            producer,
            (w, s) => s.packets.submit(w, packetArgs(id, { how: [target] })),
            'release_gates',
          ).message,
        ).toContain('Required before review');
      });
    }
  }

  it('an agent cannot mark an owner-added check as after-review', () => {
    const { id, producer } = releasePath();
    const ownerCheck = d.write(OWNER_ACTOR, (w, s) =>
      s.checklist.ownerAddCheck(w, { id, text: 'Owner-required pre-review check' }),
    );
    expect(
      d.fails(
        producer,
        (w, s) =>
          s.checklist.setChecks(w, {
            id,
            mode: 'patch',
            checks: [{ id: ownerCheck.id, after_review: true, provenance: 'agent' }],
          }),
        'forbidden',
      ).message,
    ).toContain('owner');
    expect(d.services.views.itemDetail(d.read(), { id }).item.checklist.checks[0]).toMatchObject({
      after_review: false,
      added_by: 'owner',
    });
  });

  it('refuses a new after-review check created skipped without a reason', () => {
    const { id, producer } = releasePath();
    expect(
      d.fails(
        producer,
        (w, s) =>
          s.checklist.setChecks(w, {
            id,
            mode: 'patch',
            checks: [
              {
                text: 'Review environment smoke',
                state: 'skipped',
                after_review: true,
                provenance: 'agent',
              },
            ],
          }),
        'validation',
      ).message,
    ).toContain('reason');
  });

  it('refuses marking an already-skipped check after-review without a fresh reason', () => {
    const { id, producer } = releasePath();
    const check = d.write(producer, (w, s) =>
      s.checklist.setChecks(w, {
        id,
        mode: 'patch',
        checks: [
          {
            text: 'Review environment smoke',
            state: 'skipped',
            evidence: 'Old reason for an ordinary check',
            provenance: 'agent',
          },
        ],
      }),
    ).checks[0]!;
    expect(
      d.fails(
        producer,
        (w, s) =>
          s.checklist.setChecks(w, {
            id,
            mode: 'patch',
            checks: [{ id: check.id, after_review: true, provenance: 'agent' }],
          }),
        'validation',
      ).message,
    ).toContain('reason');
    const updated = d.write(producer, (w, s) =>
      s.checklist.setChecks(w, {
        id,
        mode: 'patch',
        checks: [
          {
            id: check.id,
            after_review: true,
            evidence: 'Fresh reason for skipping after owner review',
            provenance: 'agent',
          },
        ],
      }),
    ).checks[0]!;
    expect(updated).toMatchObject({ after_review: true, state: 'skipped' });
  });

  it('requires the Release target on epic packets and closes with no human review', () => {
    const { id, producer } = releasePath();
    d.write(producer, (w, s) => s.humanReview.declare(w, { id, items: ['Judge staged release'] }));
    for (const how of [
      ['Review the release'],
      ['Verify target: http://127.0.0.1:7421 version abc1234.'],
      ['Verify target: document plan.md v1'],
    ]) {
      expect(
        d.fails(producer, (w, s) => s.packets.submit(w, packetArgs(id, { how })), 'validation')
          .message,
      ).toMatch(/verify target|production|docket-dev/i);
    }
    expect(
      d.fails(
        producer,
        (w, s) =>
          s.packets.submit(
            w,
            packetArgs(id, {
              how: ['Verify target: docket-dev http://127.0.0.1:7420 version abc1234.'],
            }),
          ),
        'validation',
      ).message,
    ).toMatch(/production/i);
    // A separate straightforward epic has no review item and closes on agent checks.
    const plain = releasePath();
    d.write(plain.producer, (w, s) =>
      s.checklist.setChecks(w, {
        id: plain.id,
        mode: 'patch',
        checks: [
          {
            text: 'CI passed',
            state: 'pass',
            evidence: 'CI run on review build',
            provenance: 'agent',
          },
        ],
      }),
    );
    d.write(plain.producer, (w, s) => s.items.setStatus(w, { id: plain.id, status: 'done' }));
    expect(
      d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', plain.id).status,
    ).toBe('done');
  });

  it('requires docket-dev even for a historic standalone Release ticket', () => {
    const { id, producer } = releasePath(true);
    d.sql.prepare('UPDATE items SET epic_id = NULL WHERE id = ?').run(id);
    d.write(producer, (w, s) => s.humanReview.declare(w, { id, items: ['Judge staged release'] }));
    expect(
      d.fails(
        producer,
        (w, s) =>
          s.packets.submit(
            w,
            packetArgs(id, { how: ['Verify target: http://127.0.0.1:7421 version abc1234.'] }),
          ),
        'validation',
      ).message,
    ).toContain('docket-dev');
    expect(
      d.write(producer, (w, s) => s.packets.submit(w, packetArgs(id, { how: [target] }))).item
        .status,
    ).toBe('review');
  });
});
