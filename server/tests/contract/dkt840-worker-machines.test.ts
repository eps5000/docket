import { afterEach, beforeEach, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
let run_id: string;
const local = { name: 'This PC', kind: 'local', config: {}, slots: 2, sort: 0 };
beforeEach(async () => {
  h = await startHarness();
  run_id = String(
    expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'builder' })).structured
      .run_id,
  );
});
afterEach(async () => h.close());
const ownerCreate = (body: object) =>
  h.server.request('/api/worker-machines', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, idempotency_key: 'owner-machine' }),
  });

it('creates the HTTP machine shape with agent provenance, updates and lists it', async () => {
  const response = await ownerCreate(local);
  expect(response.status).toBe(200);
  const owner = (await response.json()) as { machine: { id: string } };
  const created = expectOk(await h.call('save_worker_machine', { run_id, machine: local }));
  const machine = created.structured.machine as { id: string; version: number };
  expect(machine.id).not.toBe(owner.machine.id);
  expect(machine).toEqual({ ...owner.machine, id: machine.id });
  expect(
    h.server.runtime.db.sqlite
      .prepare(
        "SELECT actor_kind, client, run_id, summary FROM events WHERE type='worker.updated' AND json_extract(data,'$.new.id')=?",
      )
      .get(machine.id),
  ).toEqual({
    actor_kind: 'agent',
    client: 'claude',
    run_id,
    summary: 'builder added a worker machine',
  });
  const update = {
    run_id,
    id: machine.id,
    expected_version: machine.version,
    machine: {
      ...local,
      name: 'SSH',
      kind: 'ssh',
      config: { target: 'remote', work_dir: '/work' },
      slots: 4,
      sort: 3,
    },
  };
  const saved = expectOk(await h.call('save_worker_machine', update)).structured.machine;
  expect(saved).toMatchObject({ ...update.machine, id: machine.id, version: 2 });
  expect((await h.call('save_worker_machine', update)).structuredContent).toMatchObject({
    code: 'conflict',
  });
  const listed = expectOk(await h.call('list_worker_machines', { run_id }));
  expect(listed.structured.machines).toContainEqual(saved);
  expect(listed.text).toContain(machine.id);
});
it.each([
  { ...local, slots: 0 },
  { ...local, kind: 'ssh' },
])('matches HTTP refusal for %j', async (machine) => {
  const response = await ownerCreate(machine);
  expect(response.status).toBe(400);
  const { error } = (await response.json()) as { error: { message: string } };
  const result = await h.call('save_worker_machine', { run_id, machine });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ code: 'validation', message: error.message });
});
