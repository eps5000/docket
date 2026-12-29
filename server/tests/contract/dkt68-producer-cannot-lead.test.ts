/**
 * DKT-68 (DKT-60 FR-112, FR-113, FR-114; BUILD_SPEC §5.48; MCP_SPEC §5.17;
 * guardrails.md G1 tests 1-11): an epic records its producer, and with solo
 * mode off the producer of an open epic doesn't lead its project's tickets.
 *
 * - `update_item producer` records the name, the time and a session
 *   fingerprint; the same name refreshes, a replacement waits for the grace,
 *   and then only the recorded coordinator or owner can replace the name.
 * - Fallbacks: an open lead run's label on the epic, then the newest
 *   `producer` on its tickets' runs.
 * - `claim_lead` is refused with `producer_cannot_lead` by label (normalised)
 *   or self-naming, and writes `claim.rejected`; Epics, Releases, the owner,
 *   unlabelled claims and solo mode pass; a worker naming its producer passes.
 * - A claim from the recorded producer's session under another label passes,
 *   flagged with `producer_session: true` and a digest owner row.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { legacyRelease } from '../release-helpers.js';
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

const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;

const producerOf = (id: string) =>
  sql()
    .prepare('SELECT producer, producer_at, producer_session FROM items WHERE id = ?')
    .get(id) as {
    producer: string | null;
    producer_at: string | null;
    producer_session: string | null;
  };

const record = (epic: string, producer: string, client?: Client) =>
  h!.call('update_item', { id: epic, expected_version: version(epic), producer }, client);

const claim = (args: Record<string, unknown>, client?: Client) =>
  h!.call('claim_lead', args, client);

function ownerSet(id: string, producer: string | null) {
  rt().write.run({ actor: OWNER_ACTOR, operation: 'test_owner_producer', args: {} }, (w) =>
    rt().services.items.ownerPatch(w, { id, expected_version: version(id), producer }),
  );
}

function saveNotes(project: string, content_md: string) {
  rt().write.run({ actor: OWNER_ACTOR, operation: 'test_notes', args: {} }, (w) =>
    saveWorkflowEdit(w, { project, content_md, note: null, author: 'owner', how: 'You saved' }),
  );
}

/** Seed tickets made claimable: Ready, with nothing blocking them. */
function startable(...ids: string[]) {
  for (const id of ids) {
    sql().prepare("DELETE FROM links WHERE to_id = ? AND type = 'blocks'").run(id);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
  }
}

const events = (type: string, item: string) =>
  sql()
    .prepare('SELECT summary, data FROM events WHERE type = ? AND item_id = ? ORDER BY seq')
    .all(type, item) as { summary: string; data: string }[];

function expectRefused(
  result: Awaited<ReturnType<typeof claim>>,
  details: { epic: string; producer: string; matched_by: 'label' | 'self_named' },
) {
  const err = expectToolError(result, 'producer_cannot_lead');
  expect(err.details).toEqual({ ...details, ways_forward: ['dispatch', 'ask_owner_solo_mode'] });
  return err;
}

describe('recording an epic producer (FR-112)', () => {
  it('records name, time and session fingerprint; the same name refreshes', async () => {
    h = await startHarness();
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    const first = producerOf('RCP-1');
    expect(first.producer).toBe('rcp-1-producer');
    expect(first.producer_at).toBe(rt().clock().toISOString());
    expect(first.producer_session).toMatch(/^[0-9a-f]{24}$/);
    const ev = events('item.producer_recorded', 'RCP-1');
    expect(ev.at(-1)!.summary).toContain("recorded rcp-1-producer as RCP-1's producer");
    // The session ID is private: neither it nor its fingerprint is in the event.
    expect(ev.at(-1)!.data).not.toContain(first.producer_session!);

    h.server.clock.advance(5 * MIN);
    // DKT-623: a restart proves control with recover_run_session before a refresh
    // records anything. A matching name alone cannot move the connection or extend grace.
    const previous_session_id = expectOk(await h.call('whoami')).structured.session_id;
    const target_run_id = expectOk(await claim({ id: 'RCP-1', agent_label: 'rcp-1-producer' }))
      .structured.run_id;
    await h.server.runtime.mcp.close();
    const restarted = await h.connect({ name: 'claude-code', version: '1.0.1' });
    const refusal = expectToolError(
      await record('RCP-1', 'RCP_1-Producer', restarted),
      'forbidden',
    );
    expect(refusal.message).toContain('recover_run_session');
    expect(refusal.message).toContain('owner');
    expect(producerOf('RCP-1')).toEqual(first);
    expectOk(
      await h.call(
        'recover_run_session',
        { target_run_id, role: 'implementer', agent_label: 'rcp-1-producer', previous_session_id },
        restarted,
      ),
    );
    expectOk(await record('RCP-1', 'RCP_1-Producer', restarted));
    const next = producerOf('RCP-1');
    expect(next.producer).toBe('RCP_1-Producer');
    expect(next.producer_session).not.toBe(first.producer_session);
    expect(events('item.producer_recorded', 'RCP-1').at(-1)!.summary).toContain('refreshed');
  });

  it('is for Epics only, and only the owner clears it', async () => {
    h = await startHarness();
    expectValidation(await record('RCP-16', 'x-producer'));
    expectValidation(
      await h.call('update_item', {
        id: 'RCP-1',
        expected_version: version('RCP-1'),
        producer: '',
      }),
    );
    expect(producerOf('RCP-1').producer).toBeNull();
  });

  it('G1 test 10: a recorded coordinator replaces a silent producer, a stranger cannot, and the owner always can', async () => {
    h = await startHarness();
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    h.server.clock.advance(10 * MIN);
    const err = expectConflict(await record('RCP-1', 'other-producer', h.b));
    expect(err.message).toContain("RCP-1's producer is rcp-1-producer");
    expect(err.current).toMatchObject({ epic: 'RCP-1', producer: 'rcp-1-producer' });
    expect(producerOf('RCP-1').producer).toBe('rcp-1-producer');

    // A labelled call by the producer counts as a sign of life. The replacement
    // coordinator has a pinned live session on this epic's held run.
    const coordinatorSession = String(
      expectOk(await h.call('whoami', {}, h.b)).structured.session_id,
    );
    expectOk(
      await claim({
        id: 'RCP-1',
        agent_label: 'rcp-1-producer',
        orchestrator: { name: 'replacement-coordinator', session_id: coordinatorSession },
      }),
    );
    h.server.clock.advance(rt().config.producerGraceMs - MIN);
    expectConflict(await record('RCP-1', 'other-producer', h.b));
    // Its lead run keeps signalling while it works.
    h.server.clock.advance(rt().config.producerGraceMs + MIN);
    sql()
      .prepare(
        "UPDATE runs SET last_signal_at = '2000-01-01T00:00:00.000Z' WHERE item_id = 'RCP-1'",
      )
      .run();
    const stranger = await h.connect({ name: 'stranger', version: '1.0.0' });
    expectToolError(await record('RCP-1', 'intruder', stranger), 'forbidden');
    expect(producerOf('RCP-1').producer).toBe('rcp-1-producer');
    expectOk(await record('RCP-1', 'other-producer', h.b));
    expect(producerOf('RCP-1').producer).toBe('other-producer');
    expect(events('item.producer_recorded', 'RCP-1').at(-1)!.summary).toContain('took over');

    // The owner sets and clears it at any time, with no session.
    ownerSet('RCP-1', 'owner-pick');
    expect(producerOf('RCP-1')).toMatchObject({ producer: 'owner-pick', producer_session: null });
    ownerSet('RCP-1', null);
    expect(producerOf('RCP-1')).toEqual({
      producer: null,
      producer_at: null,
      producer_session: null,
    });
    expect(events('item.producer_recorded', 'RCP-1').at(-1)!.summary).toBe(
      "You cleared RCP-1's producer (was owner-pick)",
    );
  });
});

describe('the claim check (FR-113)', () => {
  it('G1 tests 1 and 2: the recorded producer is refused by label, also normalised, and claim.rejected is written', async () => {
    h = await startHarness();
    startable('RCP-16');
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    const err = expectRefused(await claim({ id: 'RCP-16', agent_label: 'rcp-1-producer' }, h.b), {
      epic: 'RCP-1',
      producer: 'rcp-1-producer',
      matched_by: 'label',
    });
    // DKT-625 supersedes the instruction to pass the producer explicitly.
    expect(err.message).toBe(
      "You are RCP-1's producer, so you don't lead RCP-16 yourself. Start a separate implementer without the producer field. Docket reads the epic's record. If nothing can start agents in this project, ask the owner to turn on solo mode in the Workflow notes.",
    );
    expectRefused(await claim({ id: 'RCP-16', agent_label: 'rcp1-producer' }, h.b), {
      epic: 'RCP-1',
      producer: 'rcp-1-producer',
      matched_by: 'label',
    });
    const rejected = events('claim.rejected', 'RCP-16');
    expect(rejected).toHaveLength(2);
    expect(rejected[0]!.summary).toContain(
      "rcp-1-producer produces RCP-1, so it doesn't lead RCP-16",
    );
    // Nothing else was written: the ticket is still Ready with no run.
    expect(sql().prepare("SELECT count(*) AS n FROM runs WHERE item_id = 'RCP-16'").get()).toEqual({
      n: 0,
    });
  });

  it('G1 test 3: the producer of one open epic is refused on another epic’s ticket', async () => {
    h = await startHarness();
    startable('RCP-21');
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    expectRefused(await claim({ id: 'RCP-21', agent_label: 'rcp-1-producer' }, h.b), {
      epic: 'RCP-1',
      producer: 'rcp-1-producer',
      matched_by: 'label',
    });
  });

  it('G1 test 4: a producer may claim an Epic and a Release', async () => {
    h = await startHarness({ autoClaimParent: false });
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    // DKT-151: new Release tickets are refused; a legacy one still gates its epic.
    const release = {
      id: legacyRelease(h.server.runtime.write, 'RCP-1', { title: 'Ship the MVP' }),
    };
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(release.id);
    // The Release waits on its epic's tickets, but the producer check lets it through.
    const err = expectValidation(
      await claim({ id: release.id, agent_label: 'rcp-1-producer' }, h.b),
    );
    expect(err.message).toContain(`${release.id} is blocked by`);
    // DKT-623: the other connection needs an owner handoff before it can bind.
    expectToolError(await claim({ id: 'RCP-1', agent_label: 'rcp-1-producer' }, h.b), 'forbidden');
    ownerSet('RCP-1', 'rcp-1-producer');
    expectOk(await claim({ id: 'RCP-1', agent_label: 'rcp-1-producer' }, h.b));
  });

  it('G1 test 5: naming yourself as your own producer is refused (self_named)', async () => {
    h = await startHarness();
    startable('RCP-21');
    expectRefused(await claim({ id: 'RCP-21', agent_label: 'x', producer: 'x' }, h.b), {
      epic: 'RCP-2',
      producer: 'x',
      matched_by: 'self_named',
    });
  });

  it('G1 test 6: a worker naming its producer is allowed, also when that producer is recorded', async () => {
    h = await startHarness();
    startable('RCP-16', 'RCP-22');
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    // DKT-623: the producer holds the parent from its own connection.
    expectOk(await claim({ id: 'RCP-1', agent_label: 'rcp-1-producer' }));
    expectOk(
      await claim({ id: 'RCP-16', agent_label: 'rcp-1-impl-1', producer: 'rcp-1-producer' }, h.b),
    );
    // DKT-60's own pattern: the producer dispatches implementers that name it.
    expectOk(
      await claim(
        { id: 'RCP-22', agent_label: 'rcp-22-implementer', producer: 'rcp-1-producer' },
        h.b,
      ),
    );
  });

  it('G1 test 7: with Solo mode on in the notes, the producer may lead its tickets', async () => {
    h = await startHarness();
    startable('RCP-16', 'RCP-22');
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    saveNotes('RCP', ['# Workflow', '', '## Switches', '- Solo mode: on', ''].join('\n'));
    expectOk(await claim({ id: 'RCP-16', agent_label: 'rcp-1-producer' }, h.b));
    saveNotes('RCP', ['# Workflow', '', '## Switches', '- Solo mode: off', ''].join('\n'));
    expectRefused(await claim({ id: 'RCP-22', agent_label: 'rcp-1-producer' }, h.b), {
      epic: 'RCP-1',
      producer: 'rcp-1-producer',
      matched_by: 'label',
    });
  });

  it('G1 test 9: with no producer recorded and nothing to fall back on, the claim is allowed', async () => {
    h = await startHarness();
    expectOk(await claim({ id: 'RCP-17', agent_label: 'rcp-1-producer' }, h.b));
  });

  it('G1 test 11: the owner is never checked; unlabelled claims are allowed', async () => {
    h = await startHarness();
    startable('RCP-16', 'RCP-22');
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    expectOk(await claim({ id: 'RCP-1', agent_label: 'rcp-1-producer' }));
    const out = rt().write.run(
      { actor: OWNER_ACTOR, operation: 'test_owner_claim', args: {} },
      (w) => rt().services.runs.claim(w, { id: 'RCP-16', agent_label: 'rcp-1-producer' }),
    );
    expect(out.result.run_id).toMatch(/^run_/);
    expectOk(await claim({ id: 'RCP-22' }, h.b));
  });

  it('falls back to an open lead run on the epic, then to its tickets’ newest producer', async () => {
    h = await startHarness();
    startable('RCP-21', 'RCP-22');
    // RCP-1 has no record: its lead's label is its producer.
    expectOk(await claim({ id: 'RCP-1', agent_label: 'rcp-1-lead' }, h.b));
    expectRefused(await claim({ id: 'RCP-17', agent_label: 'RCP-1-LEAD' }), {
      epic: 'RCP-1',
      producer: 'rcp-1-lead',
      matched_by: 'label',
    });
    // RCP-2 has neither: a worker's producer value names it.
    // This test exercises producer fallback after the epic has started; the
    // separate epic-start gate requires a Release before an unstarted claim.
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = 'RCP-2'").run();
    expectOk(await claim({ id: 'RCP-2', agent_label: 'p-x' }, h.b));
    expectOk(await claim({ id: 'RCP-25', agent_label: 'w1', producer: 'p-x' }, h.b));
    expectRefused(await claim({ id: 'RCP-21', agent_label: 'p_x' }), {
      epic: 'RCP-2',
      producer: 'p-x',
      matched_by: 'label',
    });
    // A record wins over the fallbacks.
    ownerSet('RCP-1', 'recorded-one');
    expectOk(await claim({ id: 'RCP-22', agent_label: 'rcp-1-lead' }));
  });
});

describe('a claim from the producer’s session under another label (FR-114)', () => {
  it('G1 test 8: is allowed, flagged on claim.granted and kept out of digest owner rows', async () => {
    h = await startHarness();
    startable('RCP-16', 'RCP-22');
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    expectOk(await claim({ id: 'RCP-16', agent_label: 'helper-impl', producer: 'rcp-1-producer' }));
    const granted = events('claim.granted', 'RCP-16').at(-1)!;
    expect(JSON.parse(granted.data)).toMatchObject({
      producer_session: true,
      producer_session_epic: 'RCP-1',
    });
    expect(granted.summary).toContain("from RCP-1's producer session");
    // Another session's claim isn't flagged.
    expectOk(await claim({ id: 'RCP-22', agent_label: 'impl-2', producer: 'rcp-1-producer' }, h.b));
    expect(JSON.parse(events('claim.granted', 'RCP-22').at(-1)!.data)).not.toHaveProperty(
      'producer_session',
    );

    const digest = expectOk(await h.call('get_digest', { project: 'RCP' }));
    const owner = (digest.structured as { owner: { rows: unknown[] } }).owner.rows;
    expect(owner).not.toContainEqual(expect.objectContaining({ kind: 'producer_session' }));
    const runs = (digest.structured as { runs: { rows: unknown[] } }).runs.rows;
    expect(runs).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-16',
        producer_session: "claimed from RCP-1's producer session as helper-impl",
      }),
    );
    expect(runs).not.toContainEqual(
      expect.objectContaining({ item_id: 'RCP-22', producer_session: expect.any(String) }),
    );
    expect(digest.text).toContain('producer_session');
  });

  it('a label match is still refused from the producer’s own session', async () => {
    h = await startHarness();
    startable('RCP-16');
    expectOk(await record('RCP-1', 'rcp-1-producer'));
    expectRefused(await claim({ id: 'RCP-16', agent_label: 'rcp-1-producer' }), {
      epic: 'RCP-1',
      producer: 'rcp-1-producer',
      matched_by: 'label',
    });
  });
});
