/**
 * DKT-158 (BUILD_SPEC §5.48; MCP_SPEC §5.4; decisions
 * dec_01M8SDQ4H995NCV5AVSBDG1QKP and dec_01M8SDZKYJECK8N419FGH967YE): the
 * epic's recorded producer takes over a ticket held by a stale claim with
 * `release_lead { take_over: true }` when Docket judges it safe.
 *
 * - Safe: the holder is parked (or its lease ran out) and silent for
 *   DOCKET_TAKEOVER_AFTER (2h; waived when a fresh Orca audit says its worker
 *   is lost), its worktree is clean and pushed (the host helper's facts, else
 *   its workspace record), and the ticket isn't in Review with no open packet.
 *   The holder's run ends with the reason, the ticket returns to Ready and a
 *   note records the checks.
 * - Each risky condition is refused with `takeover_risky`, naming the holder,
 *   since when, its last signal and every failed condition.
 * - When only the worktree fails, the refusal is `takeover_needs_triage` with
 *   the path and branch; a triage agent's `report_commit { clean: true }`
 *   (with its own run) lets the retry succeed.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  expectConflict,
  expectOk,
  expectToolError,
  expectValidation,
  startHarness,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const rt = () => h!.server.runtime;
const sql = () => rt().db.sqlite;
const MIN = 60_000;
const HOUR = 60 * MIN;
const PATH = 'C:/w/rcp-16-units';
const BRANCH = 'u/rcp-16-units';
const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const run = (id: string) =>
  sql().prepare('SELECT state, end_reason, summary FROM runs WHERE id = ?').get(id) as {
    state: string;
    end_reason: string | null;
    summary: string | null;
  };
const events = (type: string, item: string) =>
  sql()
    .prepare('SELECT summary, data FROM events WHERE type = ? AND item_id = ? ORDER BY seq')
    .all(type, item) as { summary: string; data: string }[];

const runIdOf = (r: Awaited<ReturnType<ContractHarness['call']>>) =>
  (expectOk(r).structured as { run_id: string }).run_id;

interface Setup {
  worker: string;
  producer: () => Promise<string>;
}

/**
 * RCP-1 records its producer; a worker (client b) claims RCP-16 with a
 * workspace, reports its head pushed and parks. `clean` also reports the
 * workspace clean in its record; `park: false` leaves the worker live.
 */
async function setup(opts: { clean?: boolean; park?: boolean } = {}): Promise<Setup> {
  h = await startHarness();
  sql().prepare("DELETE FROM links WHERE to_id = 'RCP-16' AND type = 'blocks'").run();
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-16'").run();
  expectOk(
    await h.call('update_item', {
      id: 'RCP-1',
      expected_version: version('RCP-1'),
      producer: 'rcp-1-producer',
    }),
  );
  const producerRun = runIdOf(
    await h.call('claim_lead', { id: 'RCP-1', agent_label: 'rcp-1-producer' }),
  );
  const worker = runIdOf(
    await h.call(
      'claim_lead',
      {
        id: 'RCP-16',
        agent_label: 'rcp-16-impl',
        branch: BRANCH,
        workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
      },
      h.b,
    ),
  );
  expectOk(
    await h.call(
      'report_commit',
      { id: 'RCP-16', sha: SHA, branch: BRANCH, pushed: true, run_id: worker },
      h.b,
    ),
  );
  if (opts.clean) {
    expectOk(await h.call('heartbeat', { run_id: worker, workspace: { dirty: false } }, h.b));
  }
  if (opts.park !== false) {
    expectOk(
      await h.call(
        'park_run',
        { run_id: worker, reason: 'Waiting for RCP-12', waiting_on: { items: ['RCP-12'] } },
        h.b,
      ),
    );
  }
  // The producer's epic run remains held when it acts.
  const producer = async () => {
    sql()
      .prepare(
        "UPDATE runs SET state = 'interrupted', end_reason = 'released' WHERE id = ? AND state IN ('open', 'needs_input', 'parked')",
      )
      .run(producerRun);
    return runIdOf(await h!.call('claim_lead', { id: 'RCP-1', agent_label: 'rcp-1-producer' }));
  };
  return { worker, producer };
}

const takeOver = (runId: string, client?: Client) =>
  h!.call(
    'release_lead',
    { id: 'RCP-16', run_id: runId, reason: 'Its worker is gone.', take_over: true },
    client,
  );

/** The host helper's worktrees pass for RCP, with one tree at PATH. */
function hostFacts(uncommitted: number, unpushed: number) {
  sql()
    .prepare("UPDATE projects SET repo_path = 'C:/repo', main_branch = 'main' WHERE key = 'RCP'")
    .run();
  const scan_id = `scan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  rt().services.sync.ingest(rt().write, 'worktrees', {
    records: [
      {
        key: `tree:RCP:${scan_id}:${PATH}`,
        kind: 'tree',
        project: 'RCP',
        scan_id,
        path: PATH,
        branch: BRANCH,
        head: SHA,
        is_main: false,
        locked: false,
        read: 'ok',
        uncommitted_files: uncommitted,
        unpushed_commits: unpushed,
        merged: false,
        last_git_at: null,
      },
      {
        key: `scan:RCP:${scan_id}`,
        kind: 'scan',
        project: 'RCP',
        scan_id,
        repo_path: 'C:/repo',
        main_branch: 'main',
        status: 'ok',
        complete: true,
        tree_count: 1,
        checked_at: rt().clock().toISOString(),
        main_path: null,
      },
    ] as unknown as { key: string }[],
    run: { ok: true, interval_ms: 180_000 },
  });
}

function expectRefused(
  result: Awaited<ReturnType<ContractHarness['call']>>,
  code: 'takeover_risky' | 'takeover_needs_triage',
  failed: string[],
) {
  const err = expectToolError(result, code);
  expect(err.details?.failed).toEqual(failed);
  expect(err.details).toMatchObject({ holder: 'codex · rcp-16-impl' });
  expect(err.details?.since).toBeTruthy();
  expect(err.details?.last_signal_at).toBeTruthy();
  expect(err.message).toContain('RCP-16 is held by codex · rcp-16-impl since');
  expect(err.message).toContain('last signal');
  // Nothing changed: the holder still holds the ticket.
  expect(status('RCP-16')).toBe('progress');
  return err;
}

describe('a safe takeover (DKT-158)', () => {
  it('lets a replacement producer recover the parked epic and its ticket, then claim the epic (GF-538/GF-350)', async () => {
    h = await startHarness();
    sql().prepare("DELETE FROM links WHERE to_id = 'RCP-16' AND type = 'blocks'").run();
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-16'").run();
    expectOk(
      await h.call(
        'update_item',
        { id: 'RCP-1', expected_version: version('RCP-1'), producer: 'old-producer' },
        h.b,
      ),
    );
    const coordinatorSession = String(expectOk(await h.call('whoami')).structured.session_id);
    const oldEpicLead = runIdOf(
      await h.call(
        'claim_lead',
        {
          id: 'RCP-1',
          agent_label: 'old-producer',
          branch: BRANCH,
          workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
          orchestrator: { name: 'replacement-coordinator', session_id: coordinatorSession },
        },
        h.b,
      ),
    );
    expectOk(
      await h.call(
        'report_commit',
        { id: 'RCP-1', sha: SHA, branch: BRANCH, pushed: true, run_id: oldEpicLead },
        h.b,
      ),
    );
    expectOk(
      await h.call('park_run', { run_id: oldEpicLead, reason: 'Old producer stopped.' }, h.b),
    );
    const oldTicketLead = runIdOf(
      await h.call(
        'claim_lead',
        {
          id: 'RCP-16',
          agent_label: 'old-worker',
          branch: BRANCH,
          workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
        },
        h.b,
      ),
    );
    expectOk(
      await h.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA, branch: BRANCH, pushed: true, run_id: oldTicketLead },
        h.b,
      ),
    );
    expectOk(await h.call('park_run', { run_id: oldTicketLead, reason: 'Worker stopped.' }, h.b));
    h.server.clock.advance(2 * HOUR + MIN);
    expectToolError(
      await h.call(
        'update_item',
        { id: 'RCP-1', expected_version: version('RCP-1'), producer: 'intruder' },
        h.b,
      ),
      'forbidden',
    );
    expect(sql().prepare('SELECT producer FROM items WHERE id = ?').get('RCP-1')).toEqual({
      producer: 'old-producer',
    });
    const replacement = runIdOf(
      await h.call('claim_lead', { id: 'RCP-2', agent_label: 'new-producer' }),
    );
    expectOk(
      await h.call('update_item', {
        id: 'RCP-1',
        expected_version: version('RCP-1'),
        producer: 'new-producer',
        run_id: replacement,
      }),
    );
    const random = runIdOf(
      await h.call(
        'start_run',
        { id: 'RCP-2', parent_run_id: replacement, agent_label: 'random-agent' },
        h.b,
      ),
    );
    const child = runIdOf(
      await h.call('start_run', {
        id: 'RCP-2',
        parent_run_id: replacement,
        agent_label: 'new-producer-child',
      }),
    );
    expectOk(
      await h.call(
        'update_item',
        { id: 'RCP-2', expected_version: version('RCP-2'), producer: 'other-epic-producer' },
        h.b,
      ),
    );
    const otherEpicProducer = runIdOf(
      await h.call(
        'start_run',
        { id: 'RCP-2', parent_run_id: replacement, agent_label: 'other-epic-producer' },
        h.b,
      ),
    );
    for (const [run_id, client] of [
      [random, h.b],
      [child, h.a],
      [otherEpicProducer, h.b],
    ] as const) {
      const refusal = expectToolError(
        await h.call(
          'release_lead',
          { id: 'RCP-1', run_id, reason: 'Unrelated run.', take_over: true },
          client,
        ),
        'takeover_risky',
      );
      expect(refusal.details?.failed).toContain('not_epic_producer');
    }
    const otherTicket = expectToolError(
      await h.call(
        'release_lead',
        { id: 'RCP-16', run_id: otherEpicProducer, reason: 'Wrong epic.', take_over: true },
        h.b,
      ),
      'takeover_risky',
    );
    expect(otherTicket.details?.failed).toContain('not_epic_producer');
    sql().prepare("UPDATE runs SET state = 'open' WHERE id = ?").run(oldEpicLead);
    const live = expectToolError(
      await h.call('release_lead', {
        id: 'RCP-1',
        run_id: replacement,
        reason: 'Still live.',
        take_over: true,
      }),
      'takeover_risky',
    );
    expect(live.details?.failed).toContain('live_holder');
    sql().prepare("UPDATE runs SET state = 'parked' WHERE id = ?").run(oldEpicLead);
    sql().prepare("UPDATE items SET status = 'review' WHERE id = 'RCP-1'").run();
    const review = expectToolError(
      await h.call('release_lead', {
        id: 'RCP-1',
        run_id: replacement,
        reason: 'In review.',
        take_over: true,
      }),
      'takeover_risky',
    );
    expect(review.details?.failed).toContain('in_review');
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = 'RCP-1'").run();
    sql()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_epic', 'RCP-1', 1, 'abc', 'codex', 'open', ?, ?)",
      )
      .run(rt().clock().toISOString(), rt().clock().toISOString());
    const packet = expectToolError(
      await h.call('release_lead', {
        id: 'RCP-1',
        run_id: replacement,
        reason: 'Open packet.',
        take_over: true,
      }),
      'takeover_risky',
    );
    expect(packet.details?.failed).toContain('open_packet');
    sql().prepare("DELETE FROM packets WHERE id = 'pkt_epic'").run();
    const unknown = expectToolError(
      await h.call('release_lead', {
        id: 'RCP-1',
        run_id: replacement,
        reason: 'Unknown worktree.',
        take_over: true,
      }),
      'takeover_needs_triage',
    );
    expect(unknown.details?.failed).toEqual(['unknown_worktree']);
    hostFacts(0, 0);
    const priorSignal = (
      sql().prepare('SELECT last_signal_at FROM runs WHERE id = ?').get(oldEpicLead) as {
        last_signal_at: string;
      }
    ).last_signal_at;
    sql()
      .prepare('UPDATE runs SET last_signal_at = ? WHERE id = ?')
      .run(rt().clock().toISOString(), oldEpicLead);
    const recent = expectToolError(
      await h.call('release_lead', {
        id: 'RCP-1',
        run_id: replacement,
        reason: 'Recently active.',
        take_over: true,
      }),
      'takeover_risky',
    );
    expect(recent.details?.failed).toEqual(['recent_activity']);
    sql().prepare('UPDATE runs SET last_signal_at = ? WHERE id = ?').run(priorSignal, oldEpicLead);
    h.server.clock.advance(3 * MIN);
    hostFacts(2, 0);
    const dirty = expectToolError(
      await h.call('release_lead', {
        id: 'RCP-1',
        run_id: replacement,
        reason: 'Dirty worktree.',
        take_over: true,
      }),
      'takeover_needs_triage',
    );
    expect(dirty.details?.failed).toEqual(['dirty_worktree']);
    h.server.clock.advance(3 * MIN);
    hostFacts(0, 2);
    const unpushed = expectToolError(
      await h.call('release_lead', {
        id: 'RCP-1',
        run_id: replacement,
        reason: 'Unpushed worktree.',
        take_over: true,
      }),
      'takeover_needs_triage',
    );
    expect(unpushed.details?.failed).toEqual(['unpushed_worktree']);
    h.server.clock.advance(3 * MIN);
    hostFacts(0, 0);
    expectOk(
      await h.call('release_lead', {
        id: 'RCP-1',
        run_id: replacement,
        reason: 'Recover parked epic.',
        take_over: true,
      }),
    );
    expectOk(
      await h.call('release_lead', {
        id: 'RCP-16',
        run_id: replacement,
        reason: 'Recover parked ticket.',
        take_over: true,
      }),
    );
    expect(run(oldEpicLead)).toMatchObject({
      state: 'interrupted',
      end_reason: 'released',
      summary: 'Ended: taken over by claude · new-producer: Recover parked epic.',
    });
    // DKT-555: a taken-over epic keeps its stage instead of dropping to Ready.
    expect(status('RCP-1')).toBe('progress');
    expect(JSON.parse(events('claim.released', 'RCP-1').at(-1)!.data)).toMatchObject({
      takeover: true,
      run_id: oldEpicLead,
      by_run_id: replacement,
    });
    expect(events('note.added', 'RCP-1').at(-1)!.summary).toContain(
      "new-producer is RCP-1's recorded producer",
    );
    expect(run(oldTicketLead).state).toBe('interrupted');
    expect(status('RCP-16')).toBe('ready');
    expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'new-producer' }));
    expectOk(await h.call('claim_lead', { id: 'RCP-16', agent_label: 'replacement-worker' }, h.b));
  });

  it('ends a parked, silent holder with a clean pushed worktree (host facts), returns the ticket to Ready and notes the checks', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    const out = expectOk(await takeOver(await s.producer()));
    expect(out.text).toContain('RCP-16');
    expect(status('RCP-16')).toBe('ready');
    expect(run(s.worker)).toMatchObject({
      state: 'interrupted',
      end_reason: 'released',
      summary: 'Ended: taken over by claude · rcp-1-producer: Its worker is gone.',
    });
    const released = events('claim.released', 'RCP-16').at(-1)!;
    expect(released.summary).toContain('took over RCP-16 from codex · rcp-16-impl (stale parked)');
    expect(JSON.parse(released.data)).toMatchObject({ takeover: true, run_id: s.worker });
    const note = events('note.added', 'RCP-16').at(-1)!;
    expect(note.summary).toContain(
      "Takeover checks passed for RCP-16: claude · rcp-1-producer is RCP-1's recorded producer",
    );
    expect(note.summary).toContain('(at least 120 min)');
    expect(note.summary).toContain(`clean and pushed at aaaaaaa (host check)`);

    // The ticket is free for the producer's next implementer; the producer still doesn't lead it.
    expectToolError(
      await h!.call('claim_lead', { id: 'RCP-16', agent_label: 'rcp-1-producer' }),
      'producer_cannot_lead',
    );
    expectOk(await h!.call('claim_lead', { id: 'RCP-16', agent_label: 'rcp-16-impl-2' }, h!.b));
    // The old run is over: its next call is told so.
    expectConflict(await h!.call('heartbeat', { run_id: s.worker }, h!.b));
  });

  it('without host facts, the holder’s own old clean report doesn’t count: triage', async () => {
    const s = await setup({ clean: true });
    h!.server.clock.advance(2 * HOUR + MIN);
    const err = expectRefused(await takeOver(await s.producer()), 'takeover_needs_triage', [
      'unknown_worktree',
    ]);
    expect(err.details?.worktree).toMatchObject({ state: 'unknown', source: 'record' });
  });

  it('a plain pushed report_commit after the holder’s old clean report still needs triage', async () => {
    const s = await setup({ clean: true });
    h!.server.clock.advance(2 * HOUR + MIN);
    // A later plain report moves the lead's workspace record, but verifies nothing.
    const other = await h!.connect({ name: 'claude-code', version: '1.0.6' });
    expectOk(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, pushed: true },
        other,
      ),
    );
    expectRefused(await takeOver(await s.producer()), 'takeover_needs_triage', [
      'unknown_worktree',
    ]);
  });

  it('refuses exit and release_story with take_over', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    const producer = await s.producer();
    for (const extra of [{ release_story: true }, { exit: { outcome: 'complete' } }]) {
      const err = expectValidation(
        await h!.call('release_lead', {
          id: 'RCP-16',
          run_id: producer,
          reason: 'Its worker is gone.',
          take_over: true,
          ...extra,
        }),
      );
      expect(err.message).toContain("exit and release_story don't apply");
    }
    expect(status('RCP-16')).toBe('progress');
  });

  it('takes over a holder whose lease ran out before the sweeper ended it', async () => {
    const s = await setup({ park: false });
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    expectOk(await takeOver(await s.producer()));
    expect(run(s.worker).state).toBe('interrupted');
    expect(events('claim.released', 'RCP-16').at(-1)!.summary).toContain('(stale lease expired)');
  });

  it('takes over sooner when a fresh Orca audit says the holder’s worker is lost', async () => {
    const s = await setup();
    h!.server.clock.advance(10 * MIN);
    hostFacts(0, 0);
    const producer = await s.producer();
    expectRefused(await takeOver(producer), 'takeover_risky', ['recent_activity']);
    sql()
      .prepare('UPDATE runs SET orchestrator = ?, resource_observation = ? WHERE id = ?')
      .run(
        JSON.stringify({ name: 'orca', dispatch_id: 'ctx_dead' }),
        JSON.stringify({
          key: 'ctx_dead',
          run_id: s.worker,
          observed_at: rt().clock().toISOString(),
          outcome: 'failed',
          liveness: 'lost',
          terminal_state: 'released',
          protected_hold: false,
          agent_state: 'unknown',
          worktree_status: 'completed',
          live_terminals: 0,
          suspected_processes: 0,
          process_read: true,
          artifacts: 'clean',
        }),
        s.worker,
      );
    expectOk(await takeOver(producer));
    expect(events('note.added', 'RCP-16').at(-1)!.summary).toContain(
      'Orca reported its worker lost',
    );
  });
});

describe('risky takeovers are refused with takeover_risky (DKT-158)', () => {
  it('a requester who is not the epic’s recorded producer', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    await s.producer();
    // Another agent with a live run of its own, on an epic it may claim.
    const other = runIdOf(
      await h!.call('claim_lead', { id: 'RCP-2', agent_label: 'someone' }, h!.b),
    );
    const err = expectRefused(await takeOver(other, h!.b), 'takeover_risky', ['not_epic_producer']);
    expect(err.details?.next).toBe('ask_owner');
    expect(err.message).toContain("you aren't its epic's recorded producer");
    expect(err.message).toContain('Ask the owner to release it');
    // The refusal is on the record for the owner.
    const rejected = events('claim.rejected', 'RCP-16').at(-1)!;
    expect(rejected.summary).toContain('Takeover of RCP-16');
    expect(rejected.summary).toContain('takeover_risky: not_epic_producer');
  });

  it('the producer of another epic', async () => {
    await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    expectOk(
      await h!.call(
        'update_item',
        { id: 'RCP-2', expected_version: version('RCP-2'), producer: 'rcp-2-producer' },
        h!.b,
      ),
    );
    const other = runIdOf(
      await h!.call('claim_lead', { id: 'RCP-2', agent_label: 'rcp-2-producer' }, h!.b),
    );
    expectRefused(await takeOver(other, h!.b), 'takeover_risky', ['not_epic_producer']);
  });

  it('a borrowed run_id: the producer’s run from another session is refused', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    const producer = await s.producer();
    // Same client, another MCP session, passing the producer's run_id (visible in reads).
    const borrower = await h!.connect({ name: 'claude-code', version: '1.0.3' });
    expectToolError(await takeOver(producer, borrower), 'forbidden');
    expect(status('RCP-16')).toBe('progress');
    expect(run(s.worker).state).toBe('parked');
  });

  it('a live holder (and so recent activity)', async () => {
    const s = await setup({ park: false });
    h!.server.clock.advance(20 * MIN);
    hostFacts(0, 0);
    const err = expectRefused(await takeOver(await s.producer()), 'takeover_risky', [
      'live_holder',
      'recent_activity',
    ]);
    expect(err.details?.holder_state).toBe('live');
    expect(run(s.worker).state).toBe('open');
  });

  it('recent holder activity: parked, but under the threshold', async () => {
    const s = await setup();
    h!.server.clock.advance(HOUR + 59 * MIN);
    hostFacts(0, 0);
    const err = expectRefused(await takeOver(await s.producer()), 'takeover_risky', [
      'recent_activity',
    ]);
    expect(err.details?.holder_state).toBe('parked');
    expect(err.message).toContain('the holder was active recently');
  });

  it('a ticket in Review', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    sql().prepare("UPDATE items SET status = 'review' WHERE id = 'RCP-16'").run();
    const err = expectToolError(await takeOver(await s.producer()), 'takeover_risky');
    expect(err.details?.failed).toEqual(['in_review']);
    expect(status('RCP-16')).toBe('review');
  });

  it('a ticket with an open packet', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    sql()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_x', 'RCP-16', 1, 'abc', 'codex', 'open', ?, ?)",
      )
      .run(rt().clock().toISOString(), rt().clock().toISOString());
    expectRefused(await takeOver(await s.producer()), 'takeover_risky', ['open_packet']);
  });

  it('a worktree problem alongside another failure stays risky', async () => {
    const s = await setup();
    h!.server.clock.advance(30 * MIN);
    hostFacts(2, 0);
    expectRefused(await takeOver(await s.producer()), 'takeover_risky', [
      'recent_activity',
      'dirty_worktree',
    ]);
  });
});

describe('a worktree-only refusal goes to triage (DKT-158)', () => {
  it('dirty: takeover_needs_triage with path and branch; a clean host pass lets the retry succeed', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(3, 0);
    const producer = await s.producer();
    const err = expectRefused(await takeOver(producer), 'takeover_needs_triage', [
      'dirty_worktree',
    ]);
    expect(err.details?.worktree).toMatchObject({
      path: PATH,
      branch: BRANCH,
      state: 'dirty',
      source: 'host',
    });
    expect(err.details?.next).toBe('triage');
    expect(err.message).toContain(`worktree ${PATH} on ${BRANCH}`);
    expect(err.message).toContain('Send a triage agent');
    // Triage committed and pushed; the next host pass sees it clean.
    h!.server.clock.advance(3 * MIN);
    hostFacts(0, 0);
    expectOk(await takeOver(producer));
    expect(status('RCP-16')).toBe('ready');
  });

  it('unpushed', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 2);
    expectRefused(await takeOver(await s.producer()), 'takeover_needs_triage', [
      'unpushed_worktree',
    ]);
  });

  it('unknown: a triage agent with its own run records a verified clean workspace, and the retry succeeds', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    const producer = await s.producer();
    const err = expectRefused(await takeOver(producer), 'takeover_needs_triage', [
      'unknown_worktree',
    ]);
    expect(err.details?.run_id).toBe(s.worker);

    const triage = await h!.connect({ name: 'claude-code', version: '1.0.2' });
    const child = runIdOf(
      await h!.call(
        'start_run',
        { id: 'RCP-16', parent_run_id: s.worker, agent_label: 'rcp-16-triage' },
        triage,
      ),
    );
    // Clean needs pushed, the branch and the ticket's own branch.
    expectValidation(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, clean: true, run_id: child },
        triage,
      ),
    );
    const wrong = expectValidation(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: 'other', pushed: true, clean: true, run_id: child },
        triage,
      ),
    );
    expect(wrong.message).toContain(`other isn't RCP-16's branch (${BRANCH})`);
    expectValidation(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, pushed: true, clean: true },
        triage,
      ),
    );
    expectOk(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, pushed: true, clean: true, run_id: child },
        triage,
      ),
    );
    expect(events('commit.reported', 'RCP-16').at(-1)!.summary).toContain(
      "verified RCP-16's worktree clean, with bbbbbbb pushed on " + BRANCH,
    );
    // The triage child's work isn't the holder's own activity.
    expectOk(await takeOver(producer));
    expect(status('RCP-16')).toBe('ready');
    expect(events('note.added', 'RCP-16').at(-1)!.summary).toContain(
      'clean and pushed at bbbbbbb (workspace record)',
    );
  });

  it('DKT-372: a stale lead can admit only a triage child to verify clean pushed work', async () => {
    const s = await setup({ park: false });
    h!.server.clock.advance(2 * HOUR + MIN);
    const producer = await s.producer();
    expectRefused(await takeOver(producer), 'takeover_needs_triage', ['unknown_worktree']);
    const triage = await h!.connect({ name: 'claude-code', version: '1.0.372' });
    expectValidation(await h!.call('start_run', { id: 'RCP-16', parent_run_id: s.worker }, triage));
    const child = runIdOf(
      await h!.call(
        'start_run',
        { id: 'RCP-16', parent_run_id: s.worker, agent_label: 'rcp-16-triage', triage: true },
        triage,
      ),
    );
    expectToolError(
      await h!.call(
        'add_note',
        { id: 'RCP-16', text: 'Unrelated mutation', run_id: child },
        triage,
      ),
      'forbidden',
    );
    expectToolError(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, clean: true, run_id: child },
        triage,
      ),
      'forbidden',
    );
    expectToolError(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, pushed: true, clean: false, run_id: child },
        triage,
      ),
      'forbidden',
    );
    expectRefused(await takeOver(producer), 'takeover_needs_triage', ['unknown_worktree']);
    expectOk(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, pushed: true, clean: true, run_id: child },
        triage,
      ),
    );
    expectOk(await takeOver(producer));
    expect(status('RCP-16')).toBe('ready');
  });

  it('DKT-372: recent holder activity refuses triage', async () => {
    const s = await setup({ park: false });
    const triage = await h!.connect({ name: 'claude-code', version: '1.0.372' });
    const err = expectValidation(
      await h!.call('start_run', { id: 'RCP-16', parent_run_id: s.worker, triage: true }, triage),
    );
    expect(err.details?.failed).toContain('recent_activity');
  });

  it.each([
    ['dirty', 1, 0],
    ['unpushed', 0, 1],
  ])(
    'DKT-372: %s host facts cannot be bypassed by a triage run',
    async (_state, dirty, unpushed) => {
      const s = await setup({ park: false });
      h!.server.clock.advance(2 * HOUR + MIN);
      hostFacts(dirty, unpushed);
      const triage = await h!.connect({ name: 'claude-code', version: '1.0.372' });
      const err = expectValidation(
        await h!.call('start_run', { id: 'RCP-16', parent_run_id: s.worker, triage: true }, triage),
      );
      expect(err.details?.failed).toContain('worktree_not_unknown');
    },
  );

  it('fresh host facts saying dirty override a triage clean record; stale ones fall back to it', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    const producer = await s.producer();
    const triage = await h!.connect({ name: 'claude-code', version: '1.0.4' });
    const child = runIdOf(
      await h!.call(
        'start_run',
        { id: 'RCP-16', parent_run_id: s.worker, agent_label: 'rcp-16-triage' },
        triage,
      ),
    );
    expectOk(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, pushed: true, clean: true, run_id: child },
        triage,
      ),
    );
    h!.server.clock.advance(MIN);
    hostFacts(1, 0);
    expectRefused(await takeOver(producer), 'takeover_needs_triage', ['dirty_worktree']);
    // The host facts age out (10 min) with no newer pass: the triage record decides.
    h!.server.clock.advance(11 * MIN);
    expectOk(await h!.call('heartbeat', { run_id: producer }));
    expectOk(await takeOver(producer));
    expect(events('note.added', 'RCP-16').at(-1)!.summary).toContain('(workspace record)');
  });

  it('report_commit clean falls back to the claim’s branch when the workspace has none', async () => {
    const s = await setup();
    sql()
      .prepare("UPDATE runs SET workspace = json_remove(workspace, '$.branch') WHERE id = ?")
      .run(s.worker);
    const triage = await h!.connect({ name: 'claude-code', version: '1.0.5' });
    const child = runIdOf(
      await h!.call(
        'start_run',
        { id: 'RCP-16', parent_run_id: s.worker, agent_label: 'rcp-16-triage' },
        triage,
      ),
    );
    const wrong = expectValidation(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: 'other', pushed: true, clean: true, run_id: child },
        triage,
      ),
    );
    expect(wrong.message).toContain(`other isn't RCP-16's branch (${BRANCH})`);
    expectOk(
      await h!.call(
        'report_commit',
        { id: 'RCP-16', sha: SHA2, branch: BRANCH, pushed: true, clean: true, run_id: child },
        triage,
      ),
    );
  });

  it('with no lead left there is nothing to take over', async () => {
    const s = await setup();
    h!.server.clock.advance(2 * HOUR + MIN);
    hostFacts(0, 0);
    const producer = await s.producer();
    expectOk(await takeOver(producer));
    expectConflict(await takeOver(producer));
  });
});
