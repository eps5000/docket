/**
 * DKT-657 (epic DKT-306; FR-028, FR-029): *Let's discuss* on a ticket review,
 * through MCP and the owner's routes. The review stays open in Review and
 * isn't decided by the talk; the agent that leads the item now is told once,
 * with all the owner wrote, on its next mutating call (DKT-608's notice path);
 * no agent can finish the ticket while it is discussed; a new packet must list
 * what was agreed, which the owner sees first; the agent can withdraw it with a
 * reason the owner sees; and the owner can still decide it directly.
 * All content is synthetic.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewResponse } from '@docket/shared';
import {
  expectConflict,
  expectForbidden,
  expectOk,
  expectValidation,
  startHarness,
  type ContractHarness,
} from './harness.js';
import * as silent from './silent-worker.js';

const { EPIC, TICKET } = silent;
const WORDS = 'Before I approve, I want to talk about how the card rounds its numbers.';
const AGREED = ['The card rounds to whole grams.', 'Values under one gram show as less than 1 g.'];
const SHA = 'b'.repeat(40);

let h: ContractHarness;
let worker: string;
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;

async function start(several: 'on' | 'off' = 'on') {
  h = await startHarness({ env: { DOCKET_SEVERAL_QUESTIONS: several } });
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(TICKET);
  await silent.producerAndWorker(h);
  worker = await silent.claimBranch(h, TICKET, 'worker', h.b);
  expectOk(
    await h.call(
      'declare_human_review',
      { id: TICKET, items: ['Open the card and judge its numbers.'], run_id: worker },
      h.b,
    ),
  );
}

const packetArgs = (more: Record<string, unknown> = {}) => ({
  id: TICKET,
  built_from_commit: SHA,
  estimate: '5 min',
  how: ['Verify target: preview at http://127.0.0.1:5173.', 'Open the card.'],
  checked: [{ text: 'Unit tests pass', provenance: 'ci', evidence: 'CI run 12' }],
  run_id: worker,
  ...more,
});

async function submit(more: Record<string, unknown> = {}, client: Client = h.b) {
  return h.call('submit_packet', packetArgs(more), client);
}

const packet = (round: number) =>
  sql().prepare('SELECT * FROM packets WHERE item_id = ? AND round = ?').get(TICKET, round) as {
    id: string;
    state: string;
    version: number;
    discussion_at: string | null;
    agreed: string | null;
  };
const ready = () =>
  (
    sql().prepare("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'").all(TICKET) as {
      id: string;
    }[]
  ).map((h) => h.id);
const status = () =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(TICKET) as { status: string }).status;

async function owner(path: string, body: unknown) {
  const response = await h.server.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return response;
}

async function discuss(round = 1, text: string | undefined = WORDS) {
  const p = packet(round);
  const response = await owner('/api/questions/discuss', {
    request: { kind: 'packet', id: p.id },
    expected_version: p.version,
    ...(text ? { text } : {}),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

async function review(round?: number): Promise<ReviewResponse> {
  const response = await h.server.request(
    `/api/review/${TICKET}${round === undefined ? '' : `?round=${round}`}`,
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as ReviewResponse;
}

/** The discussion notices one heartbeat brings. */
async function heartbeat(run_id: string, client: Client = h.b) {
  const { structured, text } = expectOk(await h.call('heartbeat', { run_id }, client));
  const warnings = ((structured.warnings ?? []) as string[]).filter((w) =>
    w.startsWith('The owner wants to talk'),
  );
  return { warnings, text };
}

describe("Let's discuss on a ticket review", () => {
  it('shows In discussion, stays in Review, decides nothing and is not counted', async () => {
    await start();
    expectOk(await submit());
    expect(status()).toBe('review');
    await discuss();
    expect(status()).toBe('review');
    expect(packet(1)).toMatchObject({ state: 'open', discussion_at: expect.any(String) });
    expect(
      (
        sql().prepare('SELECT state FROM hr_items WHERE item_id = ?').all(TICKET) as {
          state: string;
        }[]
      ).every((h) => h.state === 'ready'),
    ).toBe(true);
    expect(
      sql().prepare('SELECT 1 FROM review_decisions WHERE packet_id = ?').all(packet(1).id),
    ).toEqual([]);
    const view = await review();
    expect(view.packet.discussion).toEqual({
      started_at: expect.any(String),
      text: WORDS,
      chat: false,
    });
    // Still in the review queue, so the owner can decide after all, but marked and not counted.
    expect(view.queue.find((q) => q.item_id === TICKET)).toMatchObject({ discussed: true });
    const events = sql()
      .prepare("SELECT actor_kind, summary FROM events WHERE type = 'packet.discussion_started'")
      .all() as { actor_kind: string; summary: string }[];
    expect(events).toEqual([expect.objectContaining({ actor_kind: 'owner' })]);
    // An event is read more widely than the review: it carries none of the owner's words.
    expect(events[0]!.summary).not.toContain(WORDS);
  });

  it('refuses a second discussion and an out-of-date page', async () => {
    await start();
    expectOk(await submit());
    const before = packet(1).version;
    await discuss();
    for (const expected_version of [before, packet(1).version]) {
      const again = await owner('/api/questions/discuss', {
        request: { kind: 'packet', id: packet(1).id },
        expected_version,
      });
      expect(again.status).toBe(409);
    }
  });

  it('is not available with several questions off', async () => {
    await start('off');
    expectOk(await submit());
    const refused = await owner('/api/questions/discuss', {
      request: { kind: 'packet', id: packet(1).id },
      expected_version: packet(1).version,
    });
    expect(refused.status).toBe(503);
    expect(packet(1).discussion_at).toBeNull();
    // The review page offers no talk: it reads no version to send.
    expect((await review()).packet.version).toBeUndefined();
    // Nor is agreed.
    expectValidation(await submit({ agreed: AGREED }));
  });
});

describe('the agent that leads the item is told, once, with all the words', () => {
  it('on its next mutating call', async () => {
    await start();
    expectOk(await submit());
    await discuss();
    const first = await heartbeat(worker);
    expect(first.warnings).toHaveLength(1);
    expect(first.warnings[0]).toContain(`review of ${TICKET}`);
    expect(first.warnings[0]).toContain(`They wrote: “${WORDS}”`);
    expect(first.warnings[0]).toContain('agreed');
    expect(first.warnings[0]).toContain('withdraw_decision');
    expect(first.text).toContain('! The owner wants to talk');
    expect((await heartbeat(worker)).warnings).toEqual([]);
  });

  it('only the lead: the epic lead gets nothing while the ticket has one', async () => {
    await start();
    expectOk(await submit());
    const { id: epicLead } = sql()
      .prepare("SELECT id FROM runs WHERE item_id = ? AND is_lead = 1 AND state = 'open'")
      .get(EPIC) as { id: string };
    await discuss();
    expect((await heartbeat(epicLead)).warnings).toEqual([]);
    expect((await heartbeat(worker)).warnings).toHaveLength(1);
  });

  it('a ticket whose lead finished after handing off: the epic lead is told', async () => {
    await start();
    expectOk(await submit());
    expectOk(
      await h.call(
        'finish_run',
        { run_id: worker, result: 'finished', summary: 'Handed off for review.' },
        h.b,
      ),
    );
    const { id: epicLead } = sql()
      .prepare("SELECT id FROM runs WHERE item_id = ? AND is_lead = 1 AND state = 'open'")
      .get(EPIC) as { id: string };
    await discuss();
    const told = await heartbeat(epicLead);
    expect(told.warnings).toHaveLength(1);
    expect(told.warnings[0]).toContain(`They wrote: “${WORDS}”`);
    expect((await heartbeat(epicLead)).warnings).toEqual([]);
  });
});

describe('while it is discussed, no agent can finish the ticket', () => {
  it('set_status done is refused, saying why and what to do', async () => {
    await start();
    expectOk(await submit());
    await discuss();
    const err = expectConflict(
      await h.call(
        'set_status',
        { id: TICKET, status: 'done', run_id: worker, changed_files: [], branch: 'u/x' },
        h.b,
      ),
    );
    expect(err.message).toContain('discussing');
    expect(err.message).toContain('agreed');
    expect(err.message).toContain('withdraw_decision');
    expect(status()).toBe('review');
  });
});

describe('after the talk', () => {
  it('a new packet is refused without what was agreed; with it, the owner sees that first', async () => {
    await start();
    expectOk(await submit());
    await discuss();
    const refused = expectValidation(await submit());
    expect(refused.message).toContain('agreed');
    expect(refused.details?.fields).toMatchObject({ agreed: expect.any(String) });
    expect(packet(1).state).toBe('open');
    const sent = expectOk(await submit({ agreed: AGREED }));
    expect(sent.structured.round).toBe(2);
    expect(packet(1)).toMatchObject({ state: 'withdrawn', discussion_at: null });
    expect(status()).toBe('review');
    const view = await review();
    expect(view.packet.round).toBe(2);
    expect(view.packet.agreed).toEqual(AGREED);
    expect(view.packet.discussion).toBeUndefined();
    expect(view.queue.find((q) => q.item_id === TICKET)?.discussed).toBeFalsy();
    // Round 1 reads as sent again after the talk, not as replaced because Build changed.
    expect(view.packet.replaces_round).toBeUndefined();
    expect((await review(1)).packet.withdrawn_reason).toBe('after_talk');
  });

  it('agreed goes only with a packet after a talk, in plain words', async () => {
    await start();
    expectValidation(await submit({ agreed: AGREED }));
    expectOk(await submit());
    await discuss();
    expectValidation(await submit({ agreed: ['See /api/review for the numbers.'] }));
  });

  it('the agent can withdraw the discussed packet with a reason the owner sees', async () => {
    await start();
    expectOk(await submit());
    // Only a discussed review can be withdrawn by its agent.
    expectValidation(
      await h.call(
        'withdraw_decision',
        { packet_id: packet(1).id, reason: 'Not needed.', run_id: worker },
        h.b,
      ),
    );
    await discuss();
    const other = await h.connect({ name: 'another-client', version: '1.0.0' });
    expectForbidden(
      await h.call(
        'withdraw_decision',
        { packet_id: packet(1).id, reason: 'Not mine to withdraw.' },
        other,
      ),
    );
    const reason = 'We agreed the card needs a new layout first; I will send a fresh review.';
    const out = expectOk(
      await h.call('withdraw_decision', { packet_id: packet(1).id, reason, run_id: worker }, h.b),
    );
    expect(out.text).toContain('Withdrew');
    expect(packet(1)).toMatchObject({ state: 'withdrawn', discussion_at: null });
    expect(status()).toBe('progress');
    expect(
      (
        sql().prepare('SELECT state FROM hr_items WHERE item_id = ?').all(TICKET) as {
          state: string;
        }[]
      ).every((h) => h.state === 'declared'),
    ).toBe(true);
    const view = await review(1);
    expect(view.packet).toMatchObject({ withdrawn_reason: 'withdrawn', withdrawn_text: reason });
  });

  it('the owner can still approve directly, which ends the talk', async () => {
    await start();
    expectOk(await submit());
    await discuss();
    const decided = await owner(`/api/review/${TICKET}/decisions`, {
      round: 1,
      verdicts: ready().map((id) => ({ hr_item_id: id, kind: 'approve' })),
    });
    expect(decided.status, await decided.clone().text()).toBe(200);
    expect(packet(1)).toMatchObject({ state: 'decided', discussion_at: null });
    expect(status()).toBe('done');
  });

  it('the owner can still send it back directly', async () => {
    await start();
    expectOk(await submit());
    await discuss();
    const decided = await owner(`/api/review/${TICKET}/decisions`, {
      round: 1,
      verdicts: ready().map((id) => ({
        hr_item_id: id,
        kind: 'changes',
        note: 'Round to whole grams.',
        into: 'checklist',
      })),
    });
    expect(decided.status, await decided.clone().text()).toBe(200);
    expect(packet(1)).toMatchObject({ state: 'decided', discussion_at: null });
    expect(status()).toBe('progress');
  });
});
