import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const id = 'RCP-16';
const original = 'build-producer-a';
const replacement = 'build-producer-b';

function appoint(producer: string) {
  const rt = h.server.runtime;
  const { version } = rt.db.sqlite.prepare("SELECT version FROM items WHERE id='RCP-1'").get() as {
    version: number;
  };
  rt.write.run({ actor: OWNER_ACTOR, operation: 'test_owner_producer', args: {} }, (w) =>
    rt.services.items.ownerPatch(w, { id: 'RCP-1', expected_version: version, producer }),
  );
}

beforeEach(async () => {
  h = await startHarness();
  h.server.runtime.db.sqlite.exec(`
    DELETE FROM links WHERE to_id='RCP-16' AND type='blocks';
    UPDATE items SET status='ready', epic_id='RCP-1' WHERE id='RCP-16';
  `);
  appoint(original);
});
afterEach(async () => h.close());

async function handoff() {
  const { run_id } = expectOk(
    await h.call('claim_lead', { id, agent_label: 'first', producer: original }),
  ).structured;
  expectOk(await h.call('release_lead', { id, run_id, reason: 'Next worker' }));
}

const claim = (producer?: string) =>
  h.call('claim_lead', { id, agent_label: 'next', producer }, h.b);

it.each(['BUILD_Producer-A', undefined])(
  'accepts %s and keeps the recorded producer on the next run',
  async (producer) => {
    await handoff();
    const { run_id } = expectOk(await claim(producer)).structured;
    expect(
      h.server.runtime.db.sqlite.prepare('SELECT producer FROM runs WHERE id=?').get(run_id),
    ).toEqual({ producer: original });
  },
);

it('moves the reservation to the replacement producer', async () => {
  await handoff();
  appoint(replacement);
  expectOk(await claim(replacement));
});

it.each([original, 'unrelated'])('refuses %s during the replacement hold', async (producer) => {
  await handoff();
  appoint(replacement);
  const err = expectToolError(await claim(producer), 'conflict');
  expect(err.current).toMatchObject({ producer: replacement });
});

it('gives the same omission instruction as the coordinator skill', async () => {
  const skill = readFileSync(
    new URL('../../../skills/docket-coordinator/SKILL.md', import.meta.url),
    'utf8',
  );
  expect(skill).toContain('Implementers claim without a `producer` field');
  const err = expectToolError(
    await h.call('claim_lead', { id, agent_label: original }),
    'producer_cannot_lead',
  );
  expect(err.message).toContain("without the producer field. Docket reads the epic's record");
});
