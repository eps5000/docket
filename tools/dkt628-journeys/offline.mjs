import assert from 'node:assert/strict';
import { recipe } from './disposable.mjs';
import { journeys } from './journeys.mjs';
import { ticketInput, prFacts, batch, partialExit } from './fixtures.mjs';
import { getTool } from '../../shared/dist/mcp/tools.js';
import { githubPrRecord, syncIngestBody } from '../../shared/dist/api/sync.js';

assert.equal(process.argv.length, 2, 'Offline only. No target or run arguments accepted.');
for (const port of [0, 7420, 7421, 7431, 7433, 7434, 7436, 65536, '7429'])
  assert.throws(() => recipe(port));
const { args, name } = recipe(18080);
assert.notEqual(recipe(18080).name, name);
assert.equal(args[args.indexOf('--volume') + 1], '/data');
assert(args.includes('DOCKET_ALLOWED_HOSTS=127.0.0.1:18080,localhost:18080'));
assert(args.includes('127.0.0.1:18080:18080'));
const ticket = ticketInput('JNY-1', 'No PR');
getTool('create_item').input.parse(ticket);
getTool('park_run').input.parse({
  run_id: 'run_fixture',
  reason: 'Waiting for export comparison',
  waiting_on: {},
  exit: partialExit,
});
const facts = prFacts('JNY-2', 628);
for (const pr of Object.values(facts)) {
  githubPrRecord.parse(pr);
  syncIngestBody.parse(batch(pr));
}
assert.equal(facts.failed.head_sha, facts.queued.head_sha);
assert.deepEqual(
  facts.dropped.queue_events.map((e) => e.kind),
  ['entered', 'left'],
);
assert.equal(facts.dropped.merged_at, null);
assert.equal(facts.merged.state, 'merged');
assert.deepEqual(
  journeys.map((j) => j.id),
  ['J3', 'J1', 'J2', 'J4', 'J5'],
);
for (const { id, name, needs, steps } of journeys)
  console.log(
    JSON.stringify({
      id,
      name,
      status: 'offline preview',
      needs,
      planned: steps,
      observations: [],
    }),
  );
