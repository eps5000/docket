/**
 * B84, an epic's legacy Release ticket (owner decision 67), with synthetic text
 * only. DKT-151 stopped creating them (dkt151-epic-release covers epics that
 * release on themselves), so each epic here gets one inserted as Docket
 * generated it: kept while the epic is open, waiting for every other ticket in
 * the epic with no links (tickets added mid-epic included), the gates before
 * Review and Done, the epic closing with it, links refused, the finish-wait
 * wording, and what the views and agents read.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderResult, type ItemType, type Status } from '@docket/shared';
import { releaseGates } from '../../src/domain/release.js';
import { remainingTicketResources } from '../../src/domain/resource-cleanup.js';
import { BlockIndex } from '../../src/domain/model.js';
import type { Actor } from '../../src/domain/write.js';
import {
  addProject,
  declareNone,
  emptyPostmortem,
  forceStatus,
  startDomain,
  type Domain,
} from '../us1-helpers.js';
import { legacyRelease } from '../release-helpers.js';
import { decide, hrOf, owner, packetArgs } from '../us3-helpers.js';

const cleanupTool = await import(
  /* @vite-ignore */ pathToFileURL(
    join(
      fileURLToPath(new URL('../../../tools/docket-sync/sources', import.meta.url)),
      'resource-cleanup.mjs',
    ),
  ).href
);

let d: Domain;
let planner: Actor;
let worker: Actor;

beforeEach(() => {
  d = startDomain({ seed: false, now: new Date('2026-11-24T08:00:00.000Z') });
  addProject(d, 'TST');
  planner = d.agent('claude', { label: 'planner' });
  worker = d.agent('codex', { label: 'worker' });
});
afterEach(() => d.cleanup());

const create = (
  type: ItemType | 'Story' | 'Task',
  opts: { epic?: string; status?: Status; title?: string } = {},
) => {
  const { id } = d.write(planner, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type,
      title: opts.title ?? `Synthetic ${type.toLowerCase()}`,
      priority: 2,
      status: 'planning',
      ...(opts.epic ? { epic: opts.epic } : {}),
    }),
  );
  declareNone(d, id);
  // DKT-151: an epic gets no Release now; these tests cover the legacy ones.
  if (type === 'Epic') legacyRelease(d.server.runtime.write, id);
  if (opts.status && opts.status !== 'planning') forceStatus(d, id, opts.status);
  return id;
};
const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const status = (id: string) =>
  d.row<{ status: Status }>('SELECT status FROM items WHERE id = ?', id).status;
const releaseOf = (epic: string) =>
  d.row<{ id: string } | undefined>(
    "SELECT id FROM items WHERE epic_id = ? AND type = 'Release' AND archived_at IS NULL",
    epic,
  )?.id;
const claim = (id: string) =>
  d.agent('codex', {
    label: 'worker',
    run_id: d.write(worker, (w, s) => s.runs.claim(w, { id, agent_label: 'worker' })).run_id,
  });
const close = (id: string, actor: Actor) =>
  d.write(actor, (w, s) => s.items.setStatus(w, { id, status: 'done' }));
const blockers = (id: string) => new BlockIndex(d.server.runtime.db).state(id).blocked_by;
/** Releases without declared review have no accept item to remove. */
const dropAccept = (release: string) => {
  expect(hrOf(d, release)).toEqual([]);
};
const releasePacket = (release: string) =>
  packetArgs(release, {
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version abc1234.', 'Judge the release.'],
  });
/** Approve every item in the Release's open packet (its own and the accept item). */
const approveAll = (release: string) =>
  (
    d.sql.prepare("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'").all(release) as {
      id: string;
    }[]
  ).map((h) => ({ hr_item_id: h.id, kind: 'approve' as const }));

function heldTicketResources(ticket: string) {
  forceStatus(d, ticket, 'ready');
  const run = claim(ticket).run_id!;
  forceStatus(d, ticket, 'done');
  d.sql
    .prepare("UPDATE runs SET state = 'finished', workspace = ?, orchestrator = ? WHERE id = ?")
    .run(
      JSON.stringify({ path: 'C:/synthetic/tree' }),
      JSON.stringify({ dispatch_id: 'ctx_synthetic' }),
      run,
    );
  const resources = [
    {
      kind: 'worker',
      name: 'ctx_synthetic',
      state: 'present',
      next: 'verify exact custody and release',
    },
    {
      kind: 'process',
      name: 'C:/synthetic/tree',
      state: 'unknown',
      pid: 314,
      started_at: '2026-11-24T07:00:00.000Z',
      next: 'prove parentage through DKT-175; triage unknown candidates without stopping them',
    },
    {
      kind: 'worktree',
      name: 'C:/synthetic/tree',
      state: 'present',
      next: 'verify clean pushed merged state, then remove without force',
    },
    {
      kind: 'folder',
      name: 'C:/synthetic/tree/coverage',
      state: 'present',
      next: 'classify artifact contents and remove inside the configured root',
    },
  ];
  d.sql
    .prepare(
      `INSERT INTO sync_sources (name, detail, created_at, updated_at)
     VALUES ('resource-cleanup', ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET detail = excluded.detail`,
    )
    .run(
      JSON.stringify({ rows: { [run]: { item_id: ticket, resources } } }),
      d.clock.now().toISOString(),
      d.clock.now().toISOString(),
    );
  return { run, resources };
}

/** An epic in progress with two finished tickets and its Release, Ready. */
function epicWithRelease() {
  const epic = create('Epic', { status: 'progress', title: 'Synthetic checkout' });
  const release = releaseOf(epic)!;
  declareNone(d, release);
  forceStatus(d, release, 'ready');
  const a = create('Implementation', { epic, status: 'done' });
  const b = create('Implementation', { epic, status: 'done' });
  // DKT-60 FR-404: nothing to report, so the postmortem gate passes.
  emptyPostmortem(d, epic);
  return { epic, release, a, b };
}

function epicOwnedRelease() {
  const { id: epic } = d.write(planner, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Epic',
      title: 'Synthetic epic release',
      priority: 2,
      status: 'planning',
    }),
  );
  declareNone(d, epic);
  forceStatus(d, epic, 'progress');
  const a = create('Implementation', { epic, status: 'done' });
  emptyPostmortem(d, epic);
  return { epic, release: epic, a };
}

describe('historical run absence at both release gates', () => {
  const hostKey = 'host_test_capability_1234567890123456';
  beforeEach(async () => {
    await d.cleanup();
    d = startDomain({
      seed: false,
      now: new Date('2026-11-24T08:00:00.000Z'),
      env: { ['TASK' + 'LITE_HOST_RECEIPT_KEY']: `  ${hostKey}  ` },
    });
    addProject(d, 'TST');
    planner = d.agent('claude', { label: 'planner' });
    worker = d.agent('codex', { label: 'worker' });
    expect(d.server.runtime.config.hostReceiptKey).toBe(hostKey);
  });

  for (const legacy of [true, false]) {
    it(`${legacy ? 'legacy Release' : 'epic'} rejects forged and unmarked clean receipts`, async () => {
      const { epic, release, a } = legacy ? epicWithRelease() : epicOwnedRelease();
      forceStatus(d, a, 'ready');
      const run = claim(a).run_id!;
      forceStatus(d, a, 'done');
      const path = 'C:/synthetic/absent';
      d.sql
        .prepare(
          "UPDATE runs SET state = 'finished', workspace = ?, orchestrator = NULL WHERE id = ?",
        )
        .run(JSON.stringify({ path }), run);
      const record = {
        key: run,
        item_id: a,
        dispatch_id: null,
        resolution: 'none',
        observed_at: d.clock.now().toISOString(),
        state: 'clean',
        actions: ['worktree_absent', 'folder_absent'],
        resources: ['worker', 'process', 'worktree', 'folder'].map((kind) => ({
          kind,
          name: kind === 'worker' ? '(unknown dispatch)' : path,
          state: 'absent',
        })),
      };
      const post = (capability?: string, actions = record.actions) =>
        d.server.request('/api/sync/resource-cleanup', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(capability !== undefined ? { 'x-docket-host-capability': capability } : {}),
          },
          body: JSON.stringify({
            records: [{ ...record, actions, observed_at: d.clock.now().toISOString() }],
            run: { ok: true, interval_ms: 180_000 },
          }),
        });
      const gate = () =>
        releaseGates(d.server.runtime.db, d.server.runtime.config, {
          id: legacy ? release : epic,
          epic_id: legacy ? epic : null,
          type: legacy ? 'Release' : 'Epic',
        }).some((g) => g.gate === 'resources_remaining');
      expect(((await (await post()).json()) as { accepted: number }).accepted).toBe(0);
      expect(gate()).toBe(true);
      expect(
        ((await (await post(undefined, ['worktree_removed'])).json()) as { accepted: number })
          .accepted,
      ).toBe(1);
      expect(gate()).toBe(true);
      expect((await post('wrong_capability_12345678901234567890')).status).toBe(403);
      expect(gate()).toBe(true);
      d.clock.advance(1000);
      expect(((await (await post(hostKey)).json()) as { accepted: number }).accepted).toBe(1);
      expect(gate()).toBe(false);
    });
  }

  for (const legacy of [true, false]) {
    for (const presence of ['absent', 'present', 'unknown'] as const) {
      it(`${legacy ? 'legacy Release' : 'epic'} keeps ${presence} history deterministic`, async () => {
        const root = mkdtempSync(join(tmpdir(), 'dkt177-history-'));
        try {
          const path = join(root, 'tree');
          if (presence === 'present') mkdirSync(path);
          const { epic, release, a } = legacy ? epicWithRelease() : epicOwnedRelease();
          forceStatus(d, a, 'ready');
          const run = claim(a).run_id!;
          forceStatus(d, a, 'done');
          d.sql
            .prepare(
              "UPDATE runs SET state = 'finished', workspace = ?, orchestrator = NULL WHERE id = ?",
            )
            .run(JSON.stringify({ path }), run);
          const target = (
            d.services.sync.source(d.read(), 'resource-cleanup').settings as {
              targets: { run_id: string }[];
            }
          ).targets.find((row) => row.run_id === run)!;
          const ports = {
            current: async () => target,
            workers: async () => [],
            processes: async () => ({ read: presence !== 'unknown', count: 0, items: [] }),
            terminals: async () => ({
              truncated: false,
              hostScope: { omittedHostIds: [] },
              totalCount: 0,
              terminals: [],
            }),
            agents: async () => ({
              truncated: false,
              hostScope: { omittedHostIds: [] },
              agents: [],
            }),
            allAgents: async () => ({
              truncated: false,
              hostScope: { hostIds: ['local'], omittedHostIds: [] },
              agents: [],
            }),
            folder: () => (presence === 'present' ? 'nonempty' : 'absent'),
          };
          const result = await cleanupTool.collect(
            {
              settings: { targets: [target] },
              state: {},
              signal: new AbortController().signal,
              docket: { hostList: async () => ({ rows: [] }) },
            },
            { root, ports, observedAt: () => d.clock.now().toISOString() },
          );
          expect(result.records).toHaveLength(1);
          expect(result.records[0]).toMatchObject({
            state: presence === 'absent' ? 'clean' : 'triage',
            ...(presence === 'absent'
              ? { actions: ['worktree_absent', 'folder_absent'] }
              : {
                  reason:
                    presence === 'present' ? 'legacy_folder_not_absent' : 'legacy_process_unproven',
                }),
          });
          const gateItem = {
            id: legacy ? release : epic,
            epic_id: legacy ? epic : null,
            type: legacy ? ('Release' as const) : ('Epic' as const),
          };
          const payload = {
            records: result.records,
            run: { ok: true, interval_ms: 180_000 },
          };
          if (presence === 'absent') {
            expect(
              d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', payload).accepted,
            ).toBe(0);
            expect(
              releaseGates(d.server.runtime.db, d.server.runtime.config, gateItem).some(
                (g) => g.gate === 'resources_remaining',
              ),
            ).toBe(true);
          }
          expect(
            d.services.sync.ingest(
              d.server.runtime.write,
              'resource-cleanup',
              payload,
              presence === 'absent',
            ).accepted,
          ).toBe(1);
          const gate = releaseGates(d.server.runtime.db, d.server.runtime.config, gateItem).find(
            (g) => g.gate === 'resources_remaining',
          );
          if (presence === 'absent') expect(gate).toBeUndefined();
          else {
            expect(gate?.items.length).toBeGreaterThan(0);
            expect(gate?.items.join(' ')).toContain(run);
          }
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      });
    }
  }
});

describe('a legacy Release, kept with its epic', () => {
  it('can be renamed, but not canceled, archived, moved out or retyped while the epic is open', () => {
    const { epic, release } = epicWithRelease();
    d.write(planner, (w, s) =>
      s.items.update(w, {
        id: release,
        expected_version: version(release),
        title: 'Ship the synthetic checkout',
      }),
    );
    const other = create('Epic', { status: 'ready' });
    const refusals: [string, RegExp][] = [];
    refusals.push([
      d.fails(
        planner,
        (w, s) => s.items.setStatus(w, { id: release, status: 'canceled', reason: 'Not needed' }),
        'validation',
      ).message,
      /can't be canceled while the epic is open/,
    ]);
    refusals.push([
      d.fails(
        planner,
        (w, s) =>
          s.items.update(w, { id: release, expected_version: version(release), epic: other }),
        'validation',
      ).message,
      /can't be moved out of its epic/,
    ]);
    refusals.push([
      d.fails(
        planner,
        (w, s) =>
          s.items.update(w, {
            id: release,
            expected_version: version(release),
            type: 'Implementation',
          }),
        'validation',
      ).message,
      /can't be given another type/,
    ]);
    for (const [message, want] of refusals) {
      expect(message).toMatch(want);
      expect(message).toContain(`is the Release of epic ${epic}`);
    }
    let caught: unknown;
    try {
      owner(d, (w, s) => s.archive.cancel(w, { id: release, expected_version: version(release) }));
    } catch (e) {
      caught = e;
    }
    expect((caught as { code: string }).code).toBe('validation');
    expect(status(release)).toBe('ready');
  });

  it('canceling the epic cancels its Release with it, for an agent and for the owner', () => {
    const one = create('Epic', { status: 'ready' });
    const r1 = releaseOf(one)!;
    d.write(planner, (w, s) =>
      s.items.setStatus(w, { id: one, status: 'canceled', reason: 'Dropped the synthetic idea' }),
    );
    expect(status(r1)).toBe('canceled');
    const two = create('Epic', { status: 'ready' });
    const r2 = releaseOf(two)!;
    owner(d, (w, s) => s.archive.cancel(w, { id: two, expected_version: version(two) }));
    expect(status(r2)).toBe('canceled');
  });
});

describe('it depends on everything else in the epic, automatically', () => {
  it('every other open ticket, bugs included, holds it; Done and canceled ones do not', () => {
    const epic = create('Epic', { status: 'progress' });
    const release = releaseOf(epic)!;
    const a = create('Implementation', { epic, status: 'ready' });
    const bug = create('Bug', { epic, status: 'inbox' });
    create('Design', { epic, status: 'done' });
    create('Exploration', { epic, status: 'canceled' });
    create('Implementation', { status: 'ready' }); // Not in the epic.
    expect(blockers(release).sort()).toEqual([a, bug].sort());
    expect(d.rows('SELECT id FROM links WHERE to_id = ? OR from_id = ?', release, release)).toEqual(
      [],
    );
  });

  it('a ticket added mid-epic holds it the moment it lands; one moved out stops', () => {
    const { epic, release } = epicWithRelease();
    expect(blockers(release)).toEqual([]);
    const late = create('Bug', { epic, status: 'inbox' });
    expect(blockers(release)).toEqual([late]);
    const other = create('Epic', { status: 'ready' });
    d.write(planner, (w, s) =>
      s.items.update(w, { id: late, expected_version: version(late), epic: other }),
    );
    expect(blockers(release)).toEqual([]);
  });

  it("can't be claimed until everything else is Done; the wait says it waits to finish", () => {
    const { epic, release } = epicWithRelease();
    const a = create('Implementation', { epic, status: 'progress' });
    const b = create('Implementation', { epic, status: 'ready' });
    const err = d.fails(
      worker,
      (w, s) => s.runs.claim(w, { id: release, agent_label: 'worker' }),
      'validation',
    );
    expect(err.message).toContain('is blocked by');
    const detail = d.services.views.itemDetail(d.read(), { id: release });
    expect(detail.item_wait).toMatchObject({ kind: 'queued', after: a, more: 1 });
    expect(detail.item_wait?.text).toBe(`Waits for ${a} and 1 more to finish`);
    expect(detail.release_hold).toEqual({ epic, left: 2, waiting_on: [a, b], open_bugs: [] });
  });

  it('links between a Release and its own epic are refused both ways; another epic may wait on it', () => {
    const { epic, release } = epicWithRelease();
    const a = create('Implementation', { epic, status: 'ready' });
    const into = d.fails(
      planner,
      (w, s) => s.links.link(w, { from: a, to: release, type: 'blocks' }),
      'validation',
    );
    expect(into.message).toContain('already waits for');
    const out = d.fails(
      planner,
      (w, s) => s.links.link(w, { from: release, to: a, type: 'blocks' }),
      'validation',
    );
    expect(out.message).toContain('nothing inside the epic depends on it');
    const next = create('Epic', { status: 'ready' });
    const later = create('Implementation', { epic: next, status: 'ready' });
    d.write(planner, (w, s) => s.links.link(w, { from: release, to: later, type: 'blocks' }));
    expect(blockers(later)).toEqual([release]);
  });
});

describe('the gates before Review and Done', () => {
  it('accepts only register-bound cleanup receipts and a durable host release', () => {
    const { a, epic, release } = epicWithRelease();
    forceStatus(d, a, 'ready');
    const run = claim(a).run_id!;
    forceStatus(d, a, 'done');
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(run);
    d.sql
      .prepare(
        `INSERT INTO resource_register
      (id, request_key, request_hash, kind, state, custody, item_id, run_id, host_id,
       identity, receipt_boundary, lease_holder, lease_expires_at, created_at, updated_at)
      VALUES ('rrg_synthetic', 'request_synthetic', '', 'process', 'active', 'exact', ?, ?,
        'local', ?, 'after_start', ?, ?, ?, ?)`,
      )
      .run(
        a,
        run,
        JSON.stringify({
          kind: 'process',
          host: 'local',
          boot: 'boot_1',
          pid: 100,
          created_at: '2026-11-24T07:00:00.000Z',
          parent: 'parent_1',
        }),
        run,
        '2026-11-25T08:00:00.000Z',
        '2026-11-24T07:00:00.000Z',
        '2026-11-24T07:00:00.000Z',
      );
    const settings = d.services.sync.source(d.read(), 'resource-cleanup').settings as {
      register_targets: { resource_id: string }[];
    };
    expect(settings.register_targets.map((r) => r.resource_id)).toContain('rrg_synthetic');
    const receipt = {
      key: 'rrg_synthetic',
      item_id: a,
      run_id: run,
      kind: 'process',
      observed_at: '2026-11-24T08:00:00.000Z',
    };
    const post = (record: object) =>
      d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', {
        records: [{ ...receipt, ...record }],
        run: { ok: true, interval_ms: 180_000 },
      });
    expect(post({ state: 'clean', action: 'host_released' }).accepted).toBe(0);
    expect(post({ state: 'triage', reason: 'kind_host_pruner_unavailable' }).accepted).toBe(1);
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      })
        .find((g) => g.gate === 'resources_remaining')
        ?.items.join(' '),
    ).toContain('rrg_synthetic');
    d.sql
      .prepare("UPDATE resource_register SET state = 'released', released_at = ? WHERE id = ?")
      .run('2026-11-24T08:00:00.000Z', 'rrg_synthetic');
    expect(post({ state: 'clean', action: 'host_released' }).accepted).toBe(1);
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }).some((g) => g.gate === 'resources_remaining'),
    ).toBe(false);
  });

  it('retires an absent legacy cleanup target without clearing its retained worker', () => {
    const { a, epic } = epicWithRelease();
    forceStatus(d, a, 'ready');
    const run = claim(a).run_id!;
    forceStatus(d, a, 'done');
    d.sql
      .prepare("UPDATE runs SET state = 'finished', workspace = ?, orchestrator = ? WHERE id = ?")
      .run(
        JSON.stringify({ path: 'C:/synthetic/absent' }),
        JSON.stringify({ dispatch_id: 'ctx_retained' }),
        run,
      );
    const before = d.services.sync.source(d.read(), 'resource-cleanup').settings as {
      targets: { run_id: string }[];
    };
    expect(before.targets.some((t) => t.run_id === run)).toBe(true);
    d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', {
      records: [
        {
          key: run,
          item_id: a,
          dispatch_id: 'ctx_retained',
          observed_at: '2026-11-24T07:59:58.000Z',
          state: 'triage',
          reason: 'legacy_absent_retired',
          resources: [
            { kind: 'worker', name: 'ctx_retained', state: 'present' },
            { kind: 'process', name: 'C:/synthetic/absent', state: 'unknown' },
            { kind: 'worktree', name: 'C:/synthetic/absent', state: 'unknown' },
            { kind: 'folder', name: 'C:/synthetic/absent', state: 'unknown' },
          ],
        },
      ],
      run: { ok: true, interval_ms: 180_000 },
    });
    const unproved = d.services.sync.source(d.read(), 'resource-cleanup').settings as {
      targets: { run_id: string }[];
    };
    expect(unproved.targets.some((t) => t.run_id === run)).toBe(true);
    d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', {
      records: [
        {
          key: run,
          item_id: a,
          dispatch_id: 'ctx_retained',
          resolution: 'ambiguous',
          candidate_count: 2,
          observed_at: '2026-11-24T07:59:59.000Z',
          state: 'triage',
          reason: 'legacy_absent_retired',
          actions: ['folder_absent'],
          resources: [
            { kind: 'worker', name: 'ctx_retained', state: 'present' },
            { kind: 'process', name: 'C:/synthetic/absent', state: 'unknown' },
            { kind: 'worktree', name: 'C:/synthetic/absent', state: 'unknown' },
            { kind: 'folder', name: 'C:/synthetic/absent', state: 'absent' },
          ],
        },
      ],
      run: { ok: true, interval_ms: 180_000 },
    });
    const ambiguous = d.services.sync.source(d.read(), 'resource-cleanup').settings as {
      targets: { run_id: string }[];
    };
    expect(ambiguous.targets.some((t) => t.run_id === run)).toBe(true);
    d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', {
      records: [
        {
          key: run,
          item_id: a,
          dispatch_id: 'ctx_retained',
          resolution: 'recorded',
          observed_at: '2026-11-24T08:00:00.000Z',
          state: 'triage',
          reason: 'legacy_absent_retired',
          actions: ['folder_absent'],
          resources: [
            { kind: 'worker', name: 'ctx_retained', state: 'present' },
            { kind: 'process', name: 'C:/synthetic/absent', state: 'unknown' },
            { kind: 'worktree', name: 'C:/synthetic/absent', state: 'unknown' },
            { kind: 'folder', name: 'C:/synthetic/absent', state: 'absent' },
          ],
        },
      ],
      run: { ok: true, interval_ms: 180_000 },
    });
    const after = d.services.sync.source(d.read(), 'resource-cleanup').settings as {
      targets: { run_id: string }[];
    };
    expect(after.targets.some((t) => t.run_id === run)).toBe(true);
    expect(remainingTicketResources(d.server.runtime.db, d.server.runtime.config, epic)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ run_id: run, kind: 'worker', state: 'present' }),
        expect.objectContaining({ run_id: run, kind: 'process', state: 'unknown' }),
      ]),
    );
  });
  it('refuses agent and owner close and packet submission with every held resource and next action', () => {
    const { epic, release, a } = epicWithRelease();
    const { run } = heldTicketResources(a);
    const lead = claim(release);
    const gate = releaseGates(d.server.runtime.db, d.server.runtime.config, {
      id: release,
      epic_id: epic,
      type: 'Release',
    });
    const resources = gate.find((g) => g.gate === 'resources_remaining');
    expect(resources?.items).toHaveLength(4);
    const agent = d.fails(
      lead,
      (w, s) => s.items.setStatus(w, { id: release, status: 'done' }),
      'release_gates',
    );
    const owned = d.fails(
      { kind: 'owner', client: null, label: null, session_id: null, run_id: null },
      (w, s) => s.items.setStatus(w, { id: release, status: 'done' }),
      'release_gates',
    );
    for (const refusal of [agent, owned]) {
      expect(refusal.message).toContain(
        `${a} ${run} worker ctx_synthetic (present): verify exact custody and release`,
      );
      expect(refusal.message).toContain(
        'process PID 314 started 2026-11-24T07:00:00.000Z at C:/synthetic/tree (unknown): prove parentage through DKT-175',
      );
      expect(refusal.message).toContain(
        'worktree C:/synthetic/tree (present): verify clean pushed merged state',
      );
      expect(refusal.message).toContain(
        'folder C:/synthetic/tree/coverage (present): classify artifact contents',
      );
      expect(refusal.details?.gates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ gate: 'resources_remaining', items: resources?.items }),
        ]),
      );
    }
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Accept synthetic release'] }),
    );
    const packet = d.fails(
      lead,
      (w, s) => s.packets.submit(w, releasePacket(release)),
      'release_gates',
    );
    expect(packet.message).toContain('ticket resources remain');
    expect(status(release)).toBe('progress');
    expect(status(epic)).toBe('progress');
  });

  it('treats a missing cleanup receipt as unknown and allows close only after all resources are clear', () => {
    const { epic, release, a } = epicWithRelease();
    const { run, resources } = heldTicketResources(a);
    d.sql
      .prepare("UPDATE sync_sources SET detail = '{\"rows\":{}}' WHERE name = 'resource-cleanup'")
      .run();
    const lead = claim(release);
    const missing = d.fails(
      lead,
      (w, s) => s.items.setStatus(w, { id: release, status: 'done' }),
      'release_gates',
    );
    expect(missing.message).toContain('run resource-cleanup host sync');
    expect(missing.message).toContain('DKT-175');
    const cleared = resources.map((r) => ({
      ...r,
      state: r.kind === 'worker' ? 'released' : 'absent',
    }));
    d.sql
      .prepare('UPDATE sync_sources SET detail = ? WHERE name = ?')
      .run(
        JSON.stringify({ rows: { [run]: { item_id: a, resources: cleared } } }),
        'resource-cleanup',
      );
    close(release, lead);
    expect(status(epic)).toBe('done');
  });
  it('records host actions and sends only changed unsafe reasons to the producer', () => {
    const { a, epic, release } = epicWithRelease();
    forceStatus(d, a, 'ready');
    const run = claim(a).run_id!;
    forceStatus(d, a, 'done');
    d.sql.prepare('UPDATE items SET closed_at = ? WHERE id = ?').run('2026-11-24T07:00:00.000Z', a);
    d.sql
      .prepare("UPDATE projects SET repo_path = ?, main_branch = 'main' WHERE key = 'TST'")
      .run('C:/synthetic/repo');
    d.sql
      .prepare("UPDATE runs SET state = 'finished', workspace = ?, orchestrator = ? WHERE id = ?")
      .run(
        JSON.stringify({ path: 'C:/synthetic/tree' }),
        JSON.stringify({ dispatch_id: 'ctx_synthetic' }),
        run,
      );
    d.sql
      .prepare(
        `INSERT INTO artifacts
      (id, item_id, kind, label, state, provenance, created_at, updated_at)
      VALUES (?, ?, 'pr', 'Synthetic merged PR', 'merged', 'agent', ?, ?)`,
      )
      .run('art_synthetic', a, '2026-11-24T07:00:00.000Z', '2026-11-24T07:00:00.000Z');
    const settings = d.services.sync.source(d.read(), 'resource-cleanup').settings as {
      targets: { run_id: string }[];
    };
    expect(settings.targets.some((t) => t.run_id === run)).toBe(true);
    const base = { key: run, item_id: a, dispatch_id: 'ctx_synthetic' };
    const post = (record: object) =>
      d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', {
        records: [
          {
            ...base,
            resources: [
              { kind: 'worker', name: 'ctx_synthetic', state: 'present' },
              { kind: 'process', name: 'C:/synthetic/tree', state: 'unknown' },
              { kind: 'worktree', name: 'C:/synthetic/tree', state: 'present' },
              { kind: 'folder', name: 'C:/synthetic/tree', state: 'unknown' },
            ],
            ...record,
          },
        ],
        run: { ok: true, interval_ms: 180_000 },
      });
    post({ observed_at: '2026-11-24T08:00:00.000Z', state: 'triage', reason: 'dirty_worktree' });
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }).find((g) => g.gate === 'resources_remaining')?.items,
    ).toHaveLength(4);
    post({
      observed_at: '2026-11-24T08:00:01.000Z',
      state: 'triage',
      reason: 'legacy_worker_unsettled',
    });
    expect(
      d.row<{ n: number }>(
        "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'producer_note.added'",
        a,
      ).n,
    ).toBe(1);
    const note = d.row<{ data: string }>(
      "SELECT data FROM events WHERE item_id = ? AND type = 'producer_note.added'",
      a,
    );
    expect(JSON.parse(note.data).resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'worker', name: 'ctx_synthetic' }),
        expect.objectContaining({ kind: 'worktree', name: 'C:/synthetic/tree' }),
        expect.objectContaining({ kind: 'folder', name: 'C:/synthetic/tree' }),
      ]),
    );
    const detail = d.row<{ detail: string }>(
      "SELECT detail FROM sync_sources WHERE name = 'resource-cleanup'",
    );
    expect(JSON.parse(detail.detail).rows[run].observed_at).toBe('2026-11-24T08:00:01.000Z');
    post({
      observed_at: '2026-11-24T08:00:02.000Z',
      state: 'triage',
      reason: 'dirty_worktree',
      actions: ['worker_released'],
    });
    post({
      observed_at: '2026-11-24T08:00:03.000Z',
      state: 'triage',
      reason: 'dirty_worktree',
      actions: ['worker_released'],
    });
    post({
      observed_at: '2026-11-24T08:00:04.000Z',
      state: 'clean',
      actions: ['worker_released', 'worktree_removed'],
      resources: [
        { kind: 'worker', name: 'ctx_synthetic', state: 'released' },
        { kind: 'process', name: 'C:/synthetic/tree', state: 'absent' },
        { kind: 'worktree', name: 'C:/synthetic/tree', state: 'absent' },
        { kind: 'folder', name: 'C:/synthetic/tree', state: 'absent' },
      ],
    });
    expect(
      d.row<{ n: number }>(
        "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'note.added' AND json_extract(data, '$.source') = 'resource-cleanup'",
        a,
      ).n,
    ).toBe(2);
    expect(
      (
        d.services.sync.source(d.read(), 'resource-cleanup').settings as {
          targets: { run_id: string }[];
        }
      ).targets.some((t) => t.run_id === run),
    ).toBe(false);
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }).some((g) => g.gate === 'resources_remaining'),
    ).toBe(false);
  });

  it('routes an unbound workspace run to producer triage with named candidates', () => {
    const { a } = epicWithRelease();
    forceStatus(d, a, 'ready');
    const run = claim(a).run_id!;
    forceStatus(d, a, 'done');
    d.sql.prepare('UPDATE items SET closed_at = ? WHERE id = ?').run('2026-11-24T07:00:00.000Z', a);
    d.sql.prepare("UPDATE projects SET repo_path = 'C:/synthetic/repo' WHERE key = 'TST'").run();
    d.sql
      .prepare(
        "UPDATE runs SET state = 'finished', workspace = ?, orchestrator = NULL WHERE id = ?",
      )
      .run(JSON.stringify({ path: 'C:/synthetic/tree' }), run);
    d.sql
      .prepare(
        `INSERT INTO artifacts (id, item_id, kind, label, state, provenance, created_at, updated_at)
      VALUES (?, ?, 'pr', 'Merged PR', 'merged', 'agent', ?, ?)`,
      )
      .run('art_unbound', a, '2026-11-24T07:00:00.000Z', '2026-11-24T07:00:00.000Z');
    const settings = d.services.sync.source(d.read(), 'resource-cleanup').settings as {
      targets: { run_id: string; dispatch_id: string | null }[];
    };
    expect(settings.targets.find((t) => t.run_id === run)?.dispatch_id).toBeNull();
    d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', {
      records: [
        {
          key: run,
          item_id: a,
          dispatch_id: null,
          resolution: 'none',
          candidate_count: 0,
          candidates: [],
          observed_at: '2026-11-24T08:00:00.000Z',
          state: 'triage',
          reason: 'dispatch_no_match',
          resources: [
            { kind: 'worker', name: '(unknown dispatch)', state: 'unknown' },
            { kind: 'process', name: 'C:/synthetic/tree', state: 'unknown' },
            { kind: 'worktree', name: 'C:/synthetic/tree', state: 'unknown' },
            { kind: 'folder', name: 'C:/synthetic/tree', state: 'unknown' },
          ],
        },
      ],
      run: { ok: true, interval_ms: 180_000 },
    });
    const note = d.row<{ data: string }>(
      "SELECT data FROM events WHERE item_id = ? AND type = 'producer_note.added'",
      a,
    );
    expect(JSON.parse(note.data).resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'worker', name: '(unknown dispatch)' }),
        expect.objectContaining({ kind: 'worktree', name: 'C:/synthetic/tree' }),
      ]),
    );
  });

  it('ingests a held receipt and keeps an artifact-only leftover visible', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dkt167-receipt-'));
    const inside = relative(tmpdir(), root);
    if (!inside || inside.startsWith('..') || isAbsolute(inside))
      throw new Error('unsafe test root');
    try {
      const tree = join(root, 'tree');
      const repo = join(root, 'repo');
      const coverage = join(tree, 'coverage');
      mkdirSync(coverage, { recursive: true });
      mkdirSync(repo);
      const report = join(coverage, 'index.html');
      writeFileSync(report, '<html/>');
      const old = new Date('2026-11-24T06:00:00.000Z');
      for (const entry of [report, coverage]) utimesSync(entry, old, old);
      const { a } = epicWithRelease();
      forceStatus(d, a, 'ready');
      const run = claim(a).run_id!;
      forceStatus(d, a, 'done');
      d.sql
        .prepare('UPDATE items SET closed_at = ? WHERE id = ?')
        .run('2026-11-24T07:00:00.000Z', a);
      d.sql.prepare("UPDATE projects SET repo_path = ? WHERE key = 'TST'").run(repo);
      d.sql
        .prepare("UPDATE runs SET state = 'finished', workspace = ?, orchestrator = ? WHERE id = ?")
        .run(JSON.stringify({ path: tree }), JSON.stringify({ dispatch_id: 'ctx_receipt' }), run);
      d.sql
        .prepare(
          `INSERT INTO artifacts (id, item_id, kind, label, state, provenance, created_at, updated_at)
        VALUES (?, ?, 'pr', 'Merged PR', 'merged', 'agent', ?, ?)`,
        )
        .run('art_receipt', a, '2026-11-24T07:00:00.000Z', '2026-11-24T07:00:00.000Z');
      const target = (
        d.services.sync.source(d.read(), 'resource-cleanup').settings as { targets: object[] }
      ).targets[0];
      const host = cleanupTool.hostPorts(null);
      const workerId = `repo::${tree}`;
      const ports = {
        current: async () => target,
        tree: async () => ({ registered: false }),
        worker: async () => ({
          dispatch: {
            id: 'ctx_receipt',
            status: 'completed',
            completedAt: old.toISOString(),
            runId: 'orc_run',
            hostScope: { kind: 'local' },
          },
          projection: {
            id: 'ctx_receipt',
            dispatchId: 'ctx_receipt',
            runId: 'orc_run',
            outcome: 'succeeded',
            stage: { worker: 'succeeded' },
            host: { kind: 'local' },
            workspace: { id: workerId },
          },
          worker: { dispatchId: 'ctx_receipt', state: 'succeeded', residualResources: [] },
          terminalResource: {
            worktreeId: workerId,
            ownerDispatchId: 'ctx_receipt',
            releaseState: 'released',
            retainedReason: null,
          },
        }),
        processes: async () => ({ read: true, count: 0, items: [] }),
        terminals: async () => ({
          truncated: false,
          hostScope: { omittedHostIds: [] },
          totalCount: 0,
          terminals: [],
        }),
        folder: host.folder,
        artifactDirs: host.artifactDirs,
        removeArtifacts: host.removeArtifacts,
        rmdir: host.rmdir,
      };
      const collected = await cleanupTool.collect(
        { settings: { targets: [target] } },
        { root, ports, observedAt: () => '2026-11-24T08:00:00.000Z' },
      );
      expect(collected.records[0]).toMatchObject({
        state: 'triage',
        reason: 'legacy_folder_not_absent',
      });
      expect(existsSync(report)).toBe(true);
      expect(
        d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', {
          records: collected.records,
          run: { ok: true, interval_ms: 180_000 },
        }).accepted,
      ).toBe(1);
      expect(
        (
          d.services.sync.source(d.read(), 'resource-cleanup').settings as {
            targets: { run_id: string }[];
          }
        ).targets.some((row) => row.run_id === run),
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['done', 'Design'],
    ['canceled', 'Bug'],
  ] as const)(
    '%s %s without a PR stays held until register custody is established',
    async (state, type) => {
      const root = mkdtempSync(join(tmpdir(), 'dkt169-no-pr-'));
      const inside = relative(tmpdir(), root);
      if (!inside || inside.startsWith('..') || isAbsolute(inside))
        throw new Error('unsafe test root');
      try {
        const tree = join(root, 'tree');
        const repo = join(root, 'repo');
        mkdirSync(repo);
        const { epic, release } = epicWithRelease();
        const ticket = create(type, { epic, status: 'ready' });
        const run = claim(ticket).run_id!;
        forceStatus(d, ticket, state);
        if (state === 'canceled')
          d.sql
            .prepare('UPDATE items SET archived_at = ? WHERE id = ?')
            .run(d.clock.now().toISOString(), ticket);
        d.sql.prepare("UPDATE projects SET repo_path = ? WHERE key = 'TST'").run(repo);
        d.sql
          .prepare(
            "UPDATE runs SET state = 'finished', workspace = ?, orchestrator = ? WHERE id = ?",
          )
          .run(JSON.stringify({ path: tree }), JSON.stringify({ dispatch_id: 'ctx_no_pr' }), run);
        const settings = d.services.sync.source(d.read(), 'resource-cleanup').settings as {
          targets: { run_id: string; state: string; merged: boolean }[];
        };
        const target = settings.targets.find((t) => t.run_id === run)!;
        expect(target).toMatchObject({ state, merged: false });
        expect(
          releaseGates(d.server.runtime.db, d.server.runtime.config, {
            id: release,
            epic_id: epic,
            type: 'Release',
          }).find((g) => g.gate === 'resources_remaining')?.items,
        ).toHaveLength(4);
        const workerId = `repo::${tree}`;
        const worker = {
          dispatch: {
            id: 'ctx_no_pr',
            status: 'completed',
            completedAt: '2026-11-24T06:00:00.000Z',
            runId: 'orc_run',
            hostScope: { kind: 'local' },
          },
          projection: {
            id: 'ctx_no_pr',
            dispatchId: 'ctx_no_pr',
            runId: 'orc_run',
            outcome: 'succeeded',
            stage: { worker: 'succeeded' },
            host: { kind: 'local' },
            workspace: { id: workerId },
          },
          worker: { dispatchId: 'ctx_no_pr', state: 'succeeded', residualResources: [] },
          terminalResource: {
            worktreeId: workerId,
            ownerDispatchId: 'ctx_no_pr',
            releaseState: 'released',
            retainedReason: null,
          },
        };
        const ports = {
          current: async () => target,
          tree: async () => ({ registered: false }),
          worker: async () => worker,
          processes: async () => ({ read: true, count: 0, items: [] }),
          terminals: async () => ({
            truncated: false,
            hostScope: { omittedHostIds: [] },
            totalCount: 0,
            terminals: [],
          }),
          folder: () => 'absent',
        };
        const collected = await cleanupTool.collect(
          { settings: { targets: [target] } },
          { root, ports, observedAt: () => '2026-11-24T08:00:00.000Z' },
        );
        expect(collected.records[0]).toMatchObject({
          state: 'triage',
          reason: 'legacy_host_read_unknown',
        });
        expect(
          d.services.sync.ingest(d.server.runtime.write, 'resource-cleanup', {
            records: collected.records,
            run: { ok: true, interval_ms: 180_000 },
          }).accepted,
        ).toBe(1);
        expect(
          releaseGates(d.server.runtime.db, d.server.runtime.config, {
            id: release,
            epic_id: epic,
            type: 'Release',
          }).some((g) => g.gate === 'resources_remaining'),
        ).toBe(true);
        expect(
          cleanupTool.decide(target, worker, {
            registered: true,
            is_main: false,
            locked: false,
            dirty: 0,
            unpushed: 0,
            merged: true,
          }),
        ).toMatchObject({ state: 'ready' });
        expect(
          cleanupTool.decide(target, worker, {
            registered: true,
            is_main: false,
            locked: false,
            dirty: 1,
            unpushed: 0,
            merged: true,
          }),
        ).toMatchObject({ state: 'triage', reason: 'dirty_worktree' });
        expect(
          cleanupTool.decide(target, worker, {
            registered: true,
            is_main: false,
            locked: false,
            dirty: 0,
            unpushed: 0,
            merged: false,
          }),
        ).toMatchObject({ state: 'triage', reason: 'unmerged_worktree' });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('open tickets and open bugs are refused with release_gates, listing each', () => {
    const { epic, release } = epicWithRelease();
    const lead = claim(release);
    const a = create('Implementation', { epic, status: 'ready' });
    const bug = create('Bug', { epic, status: 'progress' });
    const err = d.fails(
      lead,
      (w, s) => s.items.setStatus(w, { id: release, status: 'done' }),
      'release_gates',
    );
    expect(err.message).toContain(
      `${release} is the Release of epic ${epic}, so it can't move to Done yet`,
    );
    expect(err.message).toContain(`1 ticket still open: ${a}`);
    expect(err.message).toContain(`1 bug open: ${bug}`);
    expect(err.message).toContain('finish it (Done); or move it to another epic as a follow-up');
    expect(err.details).toMatchObject({
      epic,
      release,
      gates: [
        { gate: 'open_tickets', items: [a] },
        { gate: 'open_bugs', items: [bug] },
      ],
      ways_forward: ['finish', 'move', 'cancel'],
    });
  });

  it('unsettled known gaps on any ticket in the epic hold it', () => {
    const { epic, release, a } = epicWithRelease();
    d.sql
      .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
      .run(
        JSON.stringify({ gaps: [{ gap: 'Synthetic retry count', settled: null }], approved: null }),
        a,
      );
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }),
    ).toEqual([{ gate: 'unsettled', items: [a] }]);
    d.sql.prepare('UPDATE items SET known_gaps = ? WHERE id = ?').run(
      JSON.stringify({
        gaps: [{ gap: 'Synthetic retry count', settled: 'Three' }],
        approved: null,
      }),
      a,
    );
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }),
    ).toEqual([]);
  });

  it('its own checklist must be done', () => {
    const { release } = epicWithRelease();
    dropAccept(release);
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.checklist.setPlan(w, {
        id: release,
        steps: [{ text: 'Run the synthetic smoke test' }],
      } as never),
    );
    const err = d.fails(
      lead,
      (w, s) => s.items.setStatus(w, { id: release, status: 'done' }),
      'release_gates',
    );
    expect(err.message).toContain(
      "its own checklist isn't done: step: Run the synthetic smoke test",
    );
    d.sql.prepare("UPDATE work_steps SET state = 'done' WHERE item_id = ?").run(release);
    close(release, lead);
    expect(status(release)).toBe('done');
  });

  it('submit_packet says which gates fail before anything else', () => {
    const { epic, release } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Open the synthetic app'] }),
    );
    create('Bug', { epic, status: 'ready' });
    const err = d.fails(
      lead,
      (w, s) => s.packets.submit(w, releasePacket(release)),
      'release_gates',
    );
    expect(err.message).toContain("can't move to Review yet");
  });
});

describe('the epic closes when its Release is done', () => {
  it('Done on the Release closes the epic and ends its lead run', () => {
    const { epic, release } = epicWithRelease();
    forceStatus(d, epic, 'ready');
    const producer = d.agent('claude', {
      label: 'producer',
      run_id: d.write(planner, (w, s) => s.runs.claim(w, { id: epic, agent_label: 'producer' }))
        .run_id,
    });
    d.write(producer, (w, s) => s.items.setStatus(w, { id: epic, status: 'progress' }));
    expect(status(epic)).toBe('progress');
    dropAccept(release);
    close(release, claim(release));
    expect(status(epic)).toBe('done');
    expect(d.row('SELECT state, summary FROM runs WHERE id = ?', producer.run_id)).toEqual({
      state: 'finished',
      summary: `Closed ${epic} as Done with its Release ${release}`,
    });
    const event = d.row<{ summary: string }>(
      "SELECT summary FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      epic,
    );
    expect(event.summary).toBe(`${epic} closed: its Release ${release} is done`);
  });

  it("the owner's approval of the Release's review closes the epic", () => {
    const { epic, release } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Open the synthetic app'] }),
    );
    d.write(lead, (w, s) => s.packets.submit(w, releasePacket(release)));
    decide(d, release, 1, approveAll(release));
    expect(status(release)).toBe('done');
    expect(status(epic)).toBe('done');
  });

  it('packet approval rechecks resources and keeps the Release and epic open', () => {
    const { epic, release, a } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Accept the synthetic release'] }),
    );
    d.write(lead, (w, s) => s.packets.submit(w, releasePacket(release)));
    heldTicketResources(a);
    decide(d, release, 1, approveAll(release));
    expect(status(release)).toBe('progress');
    expect(status(epic)).toBe('progress');
  });

  it('approval settles a single owner-review partial exit and closes the Release and epic', () => {
    const { epic, release } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Accept the synthetic walkthrough'] }),
    );
    d.write(lead, (w, s) => s.packets.submit(w, releasePacket(release)));
    d.write(lead, (w, s) =>
      s.runs.finish(w, {
        run_id: lead.run_id!,
        result: 'finished',
        summary: 'Waiting for owner review',
        exit: {
          outcome: 'partial',
          left: [
            {
              text: 'Owner acceptance of the walkthrough',
              why: 'The owner must decide the packet',
              needs: 'Owner approval',
              item: release,
            },
          ],
        },
      }),
    );
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }),
    ).toEqual([{ gate: 'unsettled', items: [release] }]);

    decide(d, release, 1, approveAll(release));
    expect(status(release)).toBe('done');
    expect(status(epic)).toBe('done');
    const exit = d.services.views
      .itemDetail(d.read(), { id: release })
      .item.runs.find((r) => r.run_id === lead.run_id)?.exit;
    expect(exit?.settled).toMatchObject({ how: 'reviewed', by: 'owner' });
  });

  it('approval does not settle a partial exit assigned to another ticket', () => {
    const { epic, release, a } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Accept the synthetic walkthrough'] }),
    );
    d.write(lead, (w, s) => s.packets.submit(w, releasePacket(release)));
    d.write(lead, (w, s) =>
      s.runs.finish(w, {
        run_id: lead.run_id!,
        result: 'finished',
        summary: 'Another ticket has work left',
        exit: {
          outcome: 'partial',
          left: [{ text: 'A separate repair', why: 'Still open', needs: a, item: a }],
        },
      }),
    );
    decide(d, release, 1, approveAll(release));
    expect(status(release)).toBe('progress');
    expect(status(epic)).toBe('progress');
  });

  it('closing the epic by hand points at its Release', () => {
    const { epic, release } = epicWithRelease();
    const err = d.fails(
      planner,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }),
      'validation',
    );
    expect(err.message).toContain(
      `The epic closes on its own when its Release, ${release}, is done.`,
    );
  });
});

describe('what the views and agents read', () => {
  it('the epic page has its Release; cards and Pick next epic count what it waits for', () => {
    const { epic, release } = epicWithRelease();
    const a = create('Implementation', { epic, status: 'ready' });
    const bug = create('Bug', { epic, status: 'ready' });
    const page = d.services.views.itemDetail(d.read(), { id: epic });
    expect(page.release).toMatchObject({ id: release, status: 'ready', left: [a, bug].sort() });
    expect(page.release?.open_bugs.map((b) => b.id)).toEqual([bug]);
    const work = d.services.views.work(d.read(), { scope: 'TST', layout: 'board' } as never);
    expect(work.epics.find((e) => e.id === epic)?.release).toEqual({
      id: release,
      left: 2,
      open_bugs: 1,
    });
    const pick = d.services.subgraph.pickEpic(d.read(), { key: 'TST' });
    expect(pick.epics.find((p) => p.id === epic)?.release).toEqual({
      id: release,
      left: 2,
      open_bugs: 1,
    });
  });

  it("get_context gives the Release's implementer what holds it, never cut", () => {
    const { epic, release } = epicWithRelease();
    const bug = create('Bug', { epic, status: 'ready', title: 'Synthetic crash on save' });
    const ctx = d.services.context.getContext(d.read(), { id: release, budget: 'small' });
    expect(ctx.release_hold).toEqual({
      epic,
      left: 1,
      waiting_on: [bug],
      open_bugs: [{ id: bug, title: 'Synthetic crash on save', status: 'ready' }],
    });
    const text = renderResult(
      'get_context',
      { context: ctx },
      { args: { id: release }, now: d.clock.now() },
    );
    expect(text).toContain(
      `release held: the Release of ${epic} waits for 1 ticket to finish: ${bug}`,
    );
    expect(text).toContain(`- ${bug} ready · Synthetic crash on save`);
  });

  it("get_digest lists the bugs holding each epic's Release, and leaves waiting Releases out of blocked", () => {
    const { epic, release } = epicWithRelease();
    const bug = create('Bug', { epic, status: 'ready' });
    const digest = d.services.digest.get(d.read(worker), { project: 'TST' });
    expect(digest.release_bugs).toEqual({ total: 1, rows: [{ epic, release, bugs: [bug] }] });
    expect(digest.blocked.rows.map((r) => r.id)).not.toContain(release);
    const text = renderResult('get_digest', digest, { now: d.clock.now() });
    expect(text).toContain(`- ${epic} Release ${release} waits on 1 bug: ${bug}`);
  });
});
