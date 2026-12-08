/**
 * `get_digest` (owner decision 40; MCP_SPEC §5.2): one compact coordinator
 * snapshot. The fixture is the 300-item STR stress project, plus the sample
 * project's items, which is about the size of the Gameflow pilot.
 */
import {
  DIGEST_CAPS,
  DIGEST_MAX_CHARS,
  getDigestOutput,
  renderResult,
  type Digest,
} from '@docket/shared';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { insertProject } from '../helpers.js';
import {
  expectNotFound,
  expectOk,
  expectValidation,
  startHarness,
  tokens,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const digest = async (x: ContractHarness, args: Record<string, unknown>) => {
  const { structured, text } = expectOk(await x.call('get_digest', args));
  return { d: getDigestOutput.parse(structured) as Digest, text };
};

describe('get_digest', () => {
  it('fits a Gameflow-sized project in 1,000 tokens, with +N more on long sections', async () => {
    h = await startHarness({ stress: true });
    const { d, text } = await digest(h, { project: 'STR' });
    expect(tokens(text)).toBeLessThanOrEqual(1_000);
    expect(d.ready.total).toBeGreaterThan(DIGEST_CAPS.ready);
    expect(d.ready.rows).toHaveLength(DIGEST_CAPS.ready);
    expect(text).toContain(`ready ${d.ready.total}:`);
    expect(text).toContain(`+${d.ready.total - DIGEST_CAPS.ready} more`);
    expect(d.blocked.total).toBeGreaterThan(0);
    expect(d.blocked.rows.length).toBeLessThanOrEqual(DIGEST_CAPS.blocked);
    console.log(`get_digest on STR (300 items): ${tokens(text)} tokens`);
  });

  it('lists ready work by priority, then by what it unblocks', async () => {
    h = await startHarness({ stress: true });
    const { d } = await digest(h, { project: 'STR' });
    const search = expectOk(
      await h.call('search_items', {
        project: 'STR',
        filter: 'ready_to_start',
        limit: DIGEST_CAPS.ready,
      }),
    ).structured.items as { id: string }[];
    expect(d.ready.rows.map((r) => r.id)).toEqual(search.map((r) => r.id));
  });

  it('says why an item is blocked', async () => {
    h = await startHarness({ stress: true });
    const { d, text } = await digest(h, { project: 'STR' });
    const first = d.blocked.rows[0]!;
    expect(first.blocked_by.length).toBeGreaterThan(0);
    expect(text).toContain(`${first.id} p${first.priority}`);
    expect(text).toContain(`by ${first.blocked_by[0]}`);
  });

  it('flags runs: a parked run shows resume_ready and what it waits on', async () => {
    h = await startHarness();
    const claim = expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'orca-w3' }));
    const run_id = claim.structured.run_id as string;
    expectOk(
      await h.call('park_run', {
        run_id,
        reason: 'Waiting for the coordinator',
        waiting_on: { orchestrator: true },
      }),
    );
    const { d, text } = await digest(h, { project: 'RCP' });
    const row = d.runs.rows.find((r) => r.run_id === run_id)!;
    expect(row).toMatchObject({ item_id: 'RCP-17', state: 'parked', waiting: 'coordinator' });
    expect(text).toContain('RCP-17 parked');
    expect(text).toContain('waiting coordinator');
  });

  it('shows what waits on the owner, and the current cursor', async () => {
    h = await startHarness();
    const { d, text } = await digest(h, { project: 'RCP' });
    expect(d.owner.total).toBeGreaterThan(0);
    expect(text).toContain(`owner ${d.owner.total}:`);
    const changes = expectOk(await h.call('get_changes', {})).structured;
    expect(d.cursor).toBe(changes.next_cursor);
    expect(d.since).toBeNull();
  });

  it('with cursor: only what changed since then', async () => {
    h = await startHarness({ stress: true });
    const first = await digest(h, { project: 'STR' });
    const quiet = await digest(h, { project: 'STR', cursor: first.d.cursor });
    expect(quiet.d.since).toBe(first.d.cursor);
    expect(quiet.d.ready.total).toBe(0);
    expect(quiet.d.changed.total).toBe(0);
    expect(quiet.text.split('\n')[1]).toMatch(/^admission:/);
    expect(quiet.text).toContain(`No changes since ${first.d.cursor}.`);
    // The always-present admission line adds the cap and its source to a quiet delta; DKT-301's
    // explicit "next to start: none" line adds 5 more (47 before, 52 after; the 1,000-token cap is unchanged).
    expect(tokens(quiet.text)).toBeLessThan(56);

    const target = first.d.ready.rows[0]!.id;
    expectOk(await h.call('claim_lead', { id: target, agent_label: 'orca-w3' }));
    const next = await digest(h, { project: 'STR', cursor: first.d.cursor });
    expect(next.d.changed.total).toBeGreaterThan(0);
    expect(next.d.changed.rows.every((c) => c.item_id === target)).toBe(true);
    expect(next.d.runs.rows.map((r) => r.item_id)).toEqual([target]);
    expect(next.d.ready.total).toBe(0);
    expect(next.d.blocked.rows.every((r) => r.id === target)).toBe(true);
    expect(next.text.split('\n')[1]).toMatch(/^admission:/);
    expect(next.text.split('\n')[2]).toBe('next to start: none'); // DKT-301, right after admission
    expect(next.text.split('\n')[3]).toMatch(/^changed \d+:/);
    expect(tokens(next.text)).toBeLessThan(tokens(first.text));
  });

  it('never exceeds the hard cap, however long the rows', () => {
    const long = 'x'.repeat(5_000);
    const many = <T>(row: T, n: number) => ({
      total: 1_000,
      rows: Array.from({ length: n }, () => row),
    });
    const d: Digest = {
      project: 'STR',
      cursor: '999999',
      since: null,
      // The longest suggestion a digest can carry (DKT-301): a reason is a bounded phrase, never free text.
      next_to_start: { id: 'STR-100000', rank: 99999, reason: long },
      next_work: many(
        { id: 'STR-1000', title: long, priority: 1, unlocks: 99, reason: long },
        DIGEST_CAPS.next_work,
      ),
      bottlenecks: many(
        {
          id: 'STR-1000',
          title: long,
          status: 'planning' as const,
          unlocks: 99,
          next: 'shape it or assign it',
        },
        DIGEST_CAPS.bottlenecks,
      ),
      ready: many({ id: 'STR-1000', title: long, priority: 1, unblocks: 99 }, DIGEST_CAPS.ready),
      runs: many(
        {
          item_id: 'STR-1000',
          run_id: 'run_1',
          state: 'parked' as const,
          label: long,
          resume_ready: true,
          waiting: long,
        },
        DIGEST_CAPS.runs,
      ),
      blocked: many(
        {
          id: 'STR-1000',
          title: long,
          priority: 1,
          unblocks: 99,
          blocked_by: ['STR-1', 'STR-2', 'STR-3', 'STR-4'],
          wait: 'blocked' as const,
          why: long,
        },
        DIGEST_CAPS.blocked,
      ),
      owner: many({ kind: 'question', item_id: 'STR-1000', text: long }, DIGEST_CAPS.owner),
      problems: many(
        { id: long, kind: 'radar_conflict', item_id: null, fix: long },
        DIGEST_CAPS.problems,
      ),
      leases: many(
        { part: long, item_id: 'STR-1000', until: '2026-11-21T10:00:00.000Z' },
        DIGEST_CAPS.leases,
      ),
      conflicts: many(
        { items: ['STR-1000', 'STR-1001'], parts: [long, long, long], outcome: 'sequence' },
        DIGEST_CAPS.conflicts,
      ),
      changed: many(
        { cursor: '999999', item_id: 'STR-1000', type: 'review.decided' },
        DIGEST_CAPS.changed,
      ),
    };
    const text = renderResult('get_digest', d);
    expect(text.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    expect(text).toContain('more');
  });

  it('refuses an unknown project and a bad cursor', async () => {
    h = await startHarness();
    expectNotFound(await h.call('get_digest', { project: 'NOPE' }));
    expectValidation(await h.call('get_digest', { project: 'RCP', cursor: 'abc' }));
  });

  it('writes nothing', async () => {
    h = await startHarness();
    const count = () =>
      (
        h!.server.runtime.db.sqlite.prepare('SELECT count(*) AS n FROM events').get() as {
          n: number;
        }
      ).n;
    const before = count();
    await digest(h, { project: 'RCP' });
    expect(count()).toBe(before);
  });
});

// ---- DKT-301 task 2: next to start in the digest (FR-005; MCP_SPEC §5.2) ----

/** `pilot-s2-fixture.json`, SHA-256 6576cf29…e9a5, verbatim (the bytes roadmap-read.test.ts carries). */
const FIXTURE_TEXT: string =
  '{\n  "id": "dkt-301-s2-frozen-v1",\n  "base_sha": "dac77bc4bae7e068217fa695aa9926197383189d",\n  "ranked": [\n    {\n      "id": "DKT-1",\n      "rank": 1,\n      "fact": "paused",\n      "eligible": false\n    },\n    {\n      "id": "GF-1",\n      "rank": 2,\n      "fact": "unresolved epic blocker",\n      "eligible": false\n    },\n    {\n      "id": "DKT-2",\n      "rank": 3,\n      "fact": "owner waiting",\n      "eligible": false\n    },\n    {\n      "id": "GF-2",\n      "rank": 4,\n      "fact": "producer already active",\n      "eligible": false\n    },\n    {\n      "id": "DKT-3",\n      "rank": 5,\n      "fact": "Planning; producer next; no blocker or hold",\n      "eligible": true\n    },\n    {\n      "id": "GF-3",\n      "rank": 6,\n      "fact": "Planning; producer next; no blocker or hold",\n      "eligible": true\n    }\n  ],\n  "candidates": [\n    {\n      "id": "GF-4",\n      "status": "inbox",\n      "rank": null\n    }\n  ],\n  "expected_next_global": {\n    "id": "DKT-3",\n    "rank": 5,\n    "reason": "needs a producer"\n  },\n  "expected_next_GF": {\n    "id": "GF-3",\n    "rank": 6,\n    "reason": "needs a producer"\n  },\n  "variants": [\n    "Remove DKT-3 eligibility by adding a producer; global next becomes GF-3.",\n    "Remove GF-3 eligibility by adding an owner wait; next is explicit none.",\n    "Reorder GF-3 before DKT-3; global next becomes GF-3 and both views invalidate their prior known token.",\n    "Close or archive a ranked epic; it disappears without project-local renumbering.",\n    "Resolve GF-1 blocker and remove pause on DKT-1 separately; the earliest currently eligible global rank wins."\n  ],\n  "pagination": "Two independent cursors, ranked and candidates; limits 1 and 2; global ranks preserved under project filter; invalid/stale cursor refused or reset explicitly, never silently duplicated.",\n  "read_cost": "20 projects; 5,000 items; 100,000 events; independently measure indexed DB page, API response, existing Needs You and Overview render, and digest/token counts; each below its recorded 1-second envelope with no per-epic event scan."\n}\n';
const FIXTURE_SHA256 = '6576cf298e2eaef8f7341199f08eeec037657457d2050ec0a9f1e3671d88e9a5';
const F = JSON.parse(FIXTURE_TEXT) as {
  expected_next_global: { id: string; rank: number; reason: string };
  expected_next_GF: { id: string; rank: number; reason: string };
};
const T0 = '2026-12-08T00:00:00.000Z';

type Next = { id: string; rank: number; reason: string } | null;

/**
 * The frozen fixture as real state on an empty database: ranks follow creation
 * order (DKT-1, GF-1, DKT-2, GF-2, DKT-3, GF-3), every ranked epic has a
 * planning request, and DKT-1 is held by an owner pin, GF-1 is blocked by
 * GF-2, DKT-2 has an open question and GF-2 has a recorded producer. GF-4 is
 * the unranked Inbox candidate.
 */
function buildFixture(x: ContractHarness) {
  const db = x.server.runtime.db;
  insertProject(db, 'DKT');
  insertProject(db, 'GF');
  const epic = (
    id: string,
    o: { status?: string; producer?: string; pin?: boolean; plan?: boolean } = {},
  ) =>
    x.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'fixture.import', args: { id } },
      (w) => {
        const status = o.status ?? 'planning';
        const inverse = w.insert('items', {
          id,
          project_key: id.split('-')[0],
          type: 'Epic',
          title: `Epic ${id}`,
          description_md: '',
          outcome_md: '',
          status,
          priority: 2,
          imported: true,
          version: 1,
          ...(o.plan === false ? {} : { type_info: { planning_request: { at: T0 } } }),
          ...(o.producer ? { producer: o.producer, producer_at: T0 } : {}),
          ...(o.pin ? { status_pin: status, status_pin_at: T0, status_pin_by: 'owner' } : {}),
        });
        w.event({
          type: 'item.created',
          item_id: id,
          project_key: id.split('-')[0],
          summary: `${id} imported`,
          inverse: [inverse],
        });
      },
    );
  epic('DKT-1', { pin: true });
  epic('GF-1');
  epic('DKT-2');
  epic('GF-2', { producer: 'gf-producer' });
  epic('DKT-3');
  epic('GF-3');
  epic('GF-4', { status: 'inbox', plan: false });
  const sql = db.sqlite;
  sql
    .prepare(
      `INSERT INTO links (id, from_id, to_id, type, satisfied_when, created_by, version, created_at, updated_at)
       VALUES ('lnk_a', 'GF-2', 'GF-1', 'blocks', 'done', 'owner', 1, ?, ?)`,
    )
    .run(T0, T0);
  sql
    .prepare(
      `INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at)
       VALUES ('q_DKT-2', 'DKT-2', 'Which way?', 'agent', ?, ?)`,
    )
    .run(T0, T0);
}

/** A change to an epic that writes the event the digest token follows. */
function change(x: ContractHarness, id: string, set: Record<string, unknown>) {
  x.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'fixture.change', args: { id } },
    (w) => {
      const inverse = w.update('items', id, set);
      w.event({
        type: 'item.updated',
        item_id: id,
        project_key: id.split('-')[0],
        summary: `${id} changed`,
        inverse: [inverse],
      });
    },
  );
}

async function needsYou(x: ContractHarness, scope: string) {
  const res = await x.server.request(`/api/needs-you?scope=${scope}`);
  expect(res.status).toBe(200);
  return (await res.json()) as { next_to_start?: Next; owner_actions?: unknown[] };
}
const needsYouNext = async (x: ContractHarness, scope: string) =>
  (await needsYou(x, scope)).next_to_start;

describe('get_digest next_to_start (DKT-301 task 2, frozen fixture)', () => {
  const NONE = 'next to start: none';

  it('carries the frozen fixture byte for byte', () => {
    expect(createHash('sha256').update(FIXTURE_TEXT, 'utf8').digest('hex')).toBe(FIXTURE_SHA256);
  });

  it('suggests the first eligible ranked epic of each project, with its global rank', async () => {
    h = await startHarness({ seed: false });
    buildFixture(h);
    const dkt = await digest(h, { project: 'DKT' });
    expect(dkt.d.next_to_start).toEqual(F.expected_next_global);
    expect(dkt.text).toContain('next to start: DKT-3 · rank 5 · needs a producer');
    const gf = await digest(h, { project: 'GF' });
    expect(gf.d.next_to_start).toEqual(F.expected_next_GF);
    expect(gf.text).toContain('next to start: GF-3 · rank 6 · needs a producer');
  });

  it('agrees with Needs You for the same scope, and says none explicitly', async () => {
    h = await startHarness({ seed: false });
    buildFixture(h);
    for (const [project, expected] of [
      ['DKT', F.expected_next_global],
      ['GF', F.expected_next_GF],
    ] as const) {
      expect((await digest(h, { project })).d.next_to_start).toEqual(
        await needsYouNext(h, project),
      );
      expect(await needsYouNext(h, project)).toEqual(expected);
    }
    expect(await needsYouNext(h, 'all')).toEqual(F.expected_next_global);
    // A project with no committed epic: every surface says none, explicitly.
    insertProject(h.server.runtime.db, 'ZZ');
    const none = await digest(h, { project: 'ZZ' });
    expect(none.d.next_to_start).toBeNull();
    expect(none.text).toContain(NONE);
    expect(await needsYouNext(h, 'ZZ')).toBeNull();
  });

  it('follows the fixture variants: a producer is added, then an owner wait, then none', async () => {
    h = await startHarness({ seed: false });
    buildFixture(h);
    change(h, 'DKT-3', { producer: 'dkt-producer', producer_at: T0 });
    expect((await digest(h, { project: 'DKT' })).d.next_to_start).toBeNull();
    expect(await needsYouNext(h, 'all')).toMatchObject({ id: 'GF-3', rank: 6 });
    h.server.runtime.db.sqlite
      .prepare(
        `INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at)
         VALUES ('q_GF-3', 'GF-3', 'Which way?', 'agent', ?, ?)`,
      )
      .run(T0, T0);
    const gf = await digest(h, { project: 'GF' });
    expect(gf.d.next_to_start).toBeNull();
    expect(gf.text).toContain(NONE);
    expect(await needsYouNext(h, 'all')).toBeNull();
  });

  it('keeps the digest inside its text cap with the suggestion line', async () => {
    h = await startHarness({ stress: true });
    const { d, text } = await digest(h, { project: 'STR' });
    expect(d.next_to_start).toBeNull();
    expect(text).toContain(NONE);
    expect(text.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    expect(tokens(text)).toBeLessThanOrEqual(1_000);
  });

  it('renders a worst-case suggestion within the cap', () => {
    const d = getDigestOutput.parse({
      token: 't',
      project: 'DKT',
      cursor: '1',
      since: null,
      next_work: { total: 0, rows: [] },
      bottlenecks: { total: 0, rows: [] },
      ready: { total: 0, rows: [] },
      runs: { total: 0, rows: [] },
      blocked: { total: 0, rows: [] },
      owner: { total: 0, rows: [] },
      problems: { total: 0, rows: [] },
      leases: { total: 0, rows: [] },
      conflicts: { total: 0, rows: [] },
      changed: { total: 0, rows: [] },
      next_to_start: { id: 'DKT-12345', rank: 99999, reason: 'needs a producer' },
    }) as Digest;
    expect(d.next_to_start).toEqual({ id: 'DKT-12345', rank: 99999, reason: 'needs a producer' });
    const text = renderResult('get_digest', d);
    expect(text).toContain('next to start: DKT-12345 · rank 99999 · needs a producer');
    expect(text.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
  });
});
