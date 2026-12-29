import { afterEach, beforeEach, expect, it } from 'vitest';
import { sessionFingerprint } from '../../src/domain/epic-producer.js';
import { heldResourceTriage } from '../../src/domain/held-resource-triage.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import {
  CLIENT_B,
  expectOk,
  expectToolError,
  startHarness,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.close();
});

const id = 'RCP-1';
const producer = 'alpha-producer';
const db = () => h.server.runtime.db;
const record = () =>
  db()
    .sqlite.prepare(
      'SELECT producer, producer_session, producer_at, version FROM items WHERE id = ?',
    )
    .get(id) as {
    producer: string;
    producer_session: string | null;
    producer_at: string;
    version: number;
  };
const session = async (client = h.a) =>
  String(expectOk(await h.call('whoami', {}, client)).structured.session_id);
const update = (name: string, client = h.a) =>
  h.call('update_item', { id, producer: name, expected_version: record().version }, client);

it('binds an owner-named producer on claim without replacing it, then counts its note for triage', async () => {
  const rt = h.server.runtime;
  rt.write.run({ actor: OWNER_ACTOR, operation: 'test_owner_producer', args: {} }, (w) =>
    rt.services.items.ownerPatch(w, { id, producer, expected_version: record().version }),
  );
  const before = record();
  expect(before.producer_session).toBeNull();
  h.server.clock.advance(60_000);
  const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'Alpha_Producer' }))
    .structured.run_id;
  const sql = db().sqlite;
  expect(record().producer_at).toBe(before.producer_at);
  expect(
    sql.prepare("SELECT seq FROM events WHERE item_id=? AND type='item.producer_recorded'").all(id),
  ).toHaveLength(1);
  sql.prepare("UPDATE items SET epic_id=? WHERE id='RCP-17'").run(id);
  const worker = expectOk(
    await h.call('claim_lead', { id: 'RCP-17', agent_label: 'worker', producer }, h.b),
  ).structured.run_id;
  sql.prepare("UPDATE items SET status='done' WHERE id='RCP-17'").run();
  sql.prepare("UPDATE runs SET state='finished' WHERE id=?").run(worker);
  const held = new Date(rt.clock().getTime() - 25 * 3600000).toISOString();
  sql
    .prepare(
      `INSERT INTO resource_register
 (id,request_key,request_hash,kind,state,custody,item_id,run_id,host_id,identity_key,identity,receipt_boundary,lease_holder,lease_expires_at,hold_reason,created_at,updated_at)
 VALUES ('rrg_623','request623','','container','unknown','held','RCP-17',?,'local','container623','{}','before_use',?,?,'host state unknown',?,?)`,
    )
    .run(worker, worker, held, held, held);
  const triage = () =>
    heldResourceTriage(db(), rt.clock().toISOString()).find((row) => row.id === 'rrg_623');
  expect(triage()?.triage_seq).toBeNull();
  expectOk(
    await h.call('add_note', {
      id: 'RCP-17',
      run_id,
      to: 'producer',
      text: 'Held resource unresolved: rrg_623 - container remains after cleanup',
    }),
  );
  const note = sql
    .prepare(
      "SELECT seq FROM events WHERE item_id='RCP-17' AND type='producer_note.added' ORDER BY seq DESC LIMIT 1",
    )
    .get() as { seq: number };
  expect(triage()?.triage_seq).toBe(note.seq);
  expect(record().producer_session).toBe(sessionFingerprint(await session()));
});

it('refuses a same-name claim from another session and preserves the incumbent', async () => {
  expectOk(await update(producer));
  const before = record();
  const stranger = await h.connect({ name: 'claude-code', version: '1.0.1' });
  const err = expectToolError(
    await h.call('claim_lead', { id, agent_label: 'Alpha_Producer' }, stranger),
    'forbidden',
  );
  expect(err.message).toContain('recover_run_session');
  expect(err.message).toContain('owner');
  expect(record()).toEqual(before);
});

it('only the coordinator that recovers its dispatch can replace a silent producer', async () => {
  expectOk(await update(producer));
  const previous_session_id = await session(h.b);
  const dispatch_id = 'ctx_623';
  const agent_label = 'same-coordinator';
  const target_run_id = expectOk(
    await h.call('claim_lead', {
      id,
      agent_label: 'worker',
      orchestrator: { name: agent_label, session_id: previous_session_id, dispatch_id },
    }),
  ).structured.run_id;
  await h.server.runtime.mcp.close();
  const stranger = await h.connect(CLIENT_B);
  const next = await h.connect(CLIENT_B);
  const proof = {
    target_run_id,
    role: 'coordinator',
    previous_session_id,
    agent_label,
    dispatch_id,
  };
  expectToolError(
    await h.call('recover_run_session', { ...proof, dispatch_id: 'ctx_wrong' }, stranger),
    'forbidden',
  );
  expectOk(await h.call('recover_run_session', proof, next));
  h.server.clock.advance(h.server.runtime.config.producerGraceMs + 60000);
  const err = expectToolError(await update('replacement', stranger), 'forbidden');
  expect(record().producer).toBe(producer);
  expectOk(await update('replacement', next));
  expect(record().producer).toBe('replacement');
  expect(err.message).toContain('recover_run_session');
  expect(err.message).toContain('owner');
});
