/**
 * DKT-68 (DKT-60 FR-113; guardrails.md G1): the DKT-38 claim, replayed.
 *
 * On 2026-11-28 DKT-3's producer created DKT-38, readied it and claimed it
 * itself one minute later (DKT-48, DKT-52). The recorded claim: client
 * `dkt-3-producer`, `agent_label: 'dkt-3-producer'`, `producer:
 * 'dkt-3-producer'`, while the same label held an open lead run on the epic
 * DKT-3 (In progress), with no producer recorded and no Workflow notes.
 * Replayed now, the producer is found by the epic-lead fallback and the claim
 * is refused with `producer_cannot_lead`, written as `claim.rejected`; an
 * implementer it dispatches claims the same ticket.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import {
  expectOk,
  expectToolError,
  startHarness,
  type ContractHarness,
} from '../contract/harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('the DKT-38 claim replay (FR-113)', () => {
  it('refuses DKT-3’s producer on DKT-38 and lets its implementer claim it', async () => {
    h = await startHarness({ seed: false });
    const db = h.server.runtime.db;
    insertProject(db, 'DKT');
    insertItem(db, { id: 'DKT-3', title: 'Make Orca work custody and cleanup reliable' });
    db.sqlite
      .prepare("UPDATE items SET type = 'Epic', status = 'progress' WHERE id = 'DKT-3'")
      .run();
    insertItem(db, {
      id: 'DKT-38',
      title: 'Deliver durable Docket producer continuation after a completed dispatch',
    });
    db.sqlite.prepare("UPDATE items SET epic_id = 'DKT-3' WHERE id = 'DKT-38'").run();

    const producer = await h.connect({ name: 'dkt-3-producer', version: '1' });
    const as = { agent_label: 'dkt-3-producer', producer: 'dkt-3-producer' };
    expectOk(await h.call('claim_lead', { id: 'DKT-3', ...as }, producer));

    const err = expectToolError(
      await h.call('claim_lead', { id: 'DKT-38', ...as }, producer),
      'producer_cannot_lead',
    );
    expect(err.details).toEqual({
      epic: 'DKT-3',
      producer: 'dkt-3-producer',
      matched_by: 'label',
      ways_forward: ['dispatch', 'ask_owner_solo_mode'],
    });
    expect(err.message).toContain("You are DKT-3's producer, so you don't lead DKT-38 yourself.");
    const rejected = db.sqlite
      .prepare("SELECT summary FROM events WHERE type = 'claim.rejected' AND item_id = 'DKT-38'")
      .all() as { summary: string }[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.summary).toContain('dkt-3-producer produces DKT-3');
    expect(
      (
        db.sqlite.prepare("SELECT status FROM items WHERE id = 'DKT-38'").get() as {
          status: string;
        }
      ).status,
    ).toBe('ready');

    // The way forward: a separate implementer, naming its producer.
    expectOk(
      await h.call('claim_lead', {
        id: 'DKT-38',
        agent_label: 'dkt-38-implementer',
        producer: 'dkt-3-producer',
      }),
    );
  });
});
