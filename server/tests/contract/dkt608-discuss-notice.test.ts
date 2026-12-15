/**
 * DKT-608 review: when the owner chooses *Let's discuss*, the agent is told on
 * its next Docket call, also with no chat in Docket and no wait. The notice
 * comes in the `warnings` line of the next mutating call (a heartbeat is
 * enough), once, to the run that may read the question, and it follows a
 * takeover. A read that shows the discussion (`get_item`) also counts as told.
 * Every call goes through MCP or the owner's route. All content is synthetic.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import * as silent from './silent-worker.js';

const { EPIC, MIN, PRODUCER, TICKET } = silent;
const WORDS = 'I want to talk about who owns a shared list first.';
const QUESTION = 'Who may change a shared list?';
const NOTICE = `The owner wants to talk about your question “${QUESTION}” on ${TICKET}.`;

let h: ContractHarness;
let worker: string;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(TICKET);
  await silent.producerAndWorker(h);
  worker = await silent.claimBranch(h, TICKET, 'worker', h.b);
});
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;

async function ask(text = QUESTION): Promise<string> {
  h.server.clock.advance(MIN);
  const asked = await h.call(
    'ask_owner',
    { id: TICKET, run_id: worker, reach: 'ticket', ...askForm(text) },
    h.b,
  );
  return String(expectOk(asked).structured.question_id);
}

async function discuss(id: string, text?: string) {
  const { revision } = sql().prepare('SELECT revision FROM questions WHERE id = ?').get(id) as {
    revision: number;
  };
  const response = await h.server.request('/api/questions/discuss', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      request: { kind: 'question', id },
      expected_version: revision,
      ...(text ? { text } : {}),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

/** The discussion notices one heartbeat brings, in its structured and its text reply. */
async function heartbeat(run_id: string, client: Client) {
  const { structured, text } = expectOk(await h.call('heartbeat', { run_id }, client));
  const warnings = ((structured.warnings ?? []) as string[]).filter((w) =>
    w.startsWith('The owner wants to talk'),
  );
  return { warnings, text };
}

it('tells the agent that asked on its next call, with the words, once', async () => {
  const q = await ask();
  await discuss(q, WORDS);
  const first = await heartbeat(worker, h.b);
  expect(first.warnings).toHaveLength(1);
  expect(first.warnings[0]).toContain(NOTICE);
  expect(first.warnings[0]).toContain(`They wrote: “${WORDS}”`);
  expect(first.warnings[0]).toContain('replaces and agreed');
  // Text clients see it as a warning line.
  expect(first.text).toContain(`! ${NOTICE}`);
  expect((await heartbeat(worker, h.b)).warnings).toEqual([]);
});

it('says so without words when the owner wrote none', async () => {
  const q = await ask();
  await discuss(q);
  const [notice] = (await heartbeat(worker, h.b)).warnings;
  expect(notice).toContain(NOTICE);
  expect(notice).not.toContain('They wrote');
});

it('never tells another agent: the epic lead gets nothing', async () => {
  // The harness claimed the epic for its ticket's claim, through the same client.
  const { id: epicLead } = sql()
    .prepare("SELECT id FROM runs WHERE item_id = ? AND is_lead = 1 AND state = 'open'")
    .get(EPIC) as { id: string };
  const q = await ask();
  await discuss(q, WORDS);
  expect((await heartbeat(epicLead, h.b)).warnings).toEqual([]);
  // The agent that asked still gets it.
  expect((await heartbeat(worker, h.b)).warnings).toHaveLength(1);
});

it('follows a takeover: the run that took over is told, once', async () => {
  const q = await ask();
  await silent.goSilent(h, TICKET, worker);
  await discuss(q, WORDS);
  const producer = await silent.claimBranch(h, EPIC, PRODUCER, h.a);
  expectOk(
    await h.call('release_lead', {
      id: TICKET,
      run_id: producer,
      reason: 'Its worker is gone.',
      take_over: true,
    }),
  );
  const told = await heartbeat(producer, h.a);
  expect(told.warnings).toHaveLength(1);
  expect(told.warnings[0]).toContain(`They wrote: “${WORDS}”`);
  expect((await heartbeat(producer, h.a)).warnings).toEqual([]);
});

it('gives all the owner wrote, up to its 2,000 characters, without clipping', async () => {
  const long =
    `${'Who owns a shared list, and who may hand it on? '.repeat(42)}`.slice(0, 1_999) + '.';
  expect(long).toHaveLength(2_000);
  const q = await ask();
  await discuss(q, long);
  const [notice] = (await heartbeat(worker, h.b)).warnings;
  expect(notice).toContain(`They wrote: “${long}”`);
});

it('only the lead now is told: a finished former lead that reads it leaves the notice to its successor', async () => {
  const q = await ask();
  await discuss(q, WORDS);
  expectOk(
    await h.call(
      'finish_run',
      { run_id: worker, result: 'finished', summary: 'Stopping here for now.' },
      h.b,
    ),
  );
  // The old run may still read the question (no other lead yet), but that tells nobody.
  const read = expectOk(await h.call('get_item', { id: TICKET, run_id: worker }, h.b));
  const open = (read.structured.item as { open_question: { state?: string } }).open_question;
  expect(open.state).toBe('discussion');
  const next = await h.connect({ name: 'claude-code', version: '1.0.0' });
  const successor = await silent.claimBranch(h, TICKET, 'next-worker', next);
  const told = await heartbeat(successor, next);
  expect(told.warnings).toHaveLength(1);
  expect(told.warnings[0]).toContain(`They wrote: “${WORDS}”`);
  expect((await heartbeat(successor, next)).warnings).toEqual([]);
});

it('a read that shows the discussion tells the agent, so no notice follows', async () => {
  const q = await ask();
  await discuss(q, WORDS);
  const read = expectOk(await h.call('get_item', { id: TICKET, run_id: worker }, h.b));
  const open = (read.structured.item as { open_question: { discussion?: { text: string } } })
    .open_question;
  expect(open.discussion?.text).toBe(WORDS);
  expect((await heartbeat(worker, h.b)).warnings).toEqual([]);
});
