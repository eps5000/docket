import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { parseSetCookies } from '../integration/harness.js';
import { seedFreshGithubSource } from './fresh-github-source.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const regressionCheck = 'Regression test: linked changes';

beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => h.close());

const db = () => h.server.runtime.db;
const now = () => h.server.runtime.clock().toISOString();
const stored = (id: string) =>
  db().sqlite.prepare('SELECT status, version FROM items WHERE id = ?').get(id) as {
    status: string;
    version: number;
  };

async function claim(type: 'Implementation' | 'Bug' = 'Implementation') {
  const { id } = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type,
      title: 'Ship linked changes',
      outcome_md: 'The linked changes ship.',
      acceptance: ['The linked changes ship.', ...(type === 'Bug' ? [regressionCheck] : [])],
      shared: 'none',
    }),
  ).structured.item as { id: string };
  db().sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
  const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'builder' })).structured
    .run_id as string;
  return { id, run_id };
}

type Ticket = Awaited<ReturnType<typeof claim>>;

async function link(ticket: Ticket, number: number, state?: string, label = 'Reported change') {
  h.server.clock.advance(1);
  expectOk(
    await h.call('link_artifact', {
      ...ticket,
      kind: 'pr',
      label,
      url: `https://github.com/example/repo/pull/${number}`,
      state,
    }),
  );
}

async function passChecks(ticket: Ticket) {
  expectOk(
    await h.call('set_checks', {
      ...ticket,
      checks: [{ text: 'Exact head verified', state: 'pass', evidence: 'Tests passed' }],
    }),
  );
}

function observe(id: string, number: number, state: string, kind: 'primary' | 'related') {
  const at = now();
  const prId = `example/repo#${number}`;
  seedFreshGithubSource(db(), at);
  db()
    .sqlite.prepare(
      `INSERT INTO github_prs
      (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at)
      VALUES (?, 'example/repo', ?, 'Synced change', 'branch', ?, 'passed', ?, ?, ?, ?)`,
    )
    .run(prId, number, state, at, at, at, at);
  db()
    .sqlite.prepare(
      'INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`link-${number}`, prId, id, kind, at, at);
}

describe('DKT-410 linked PRs and Done', () => {
  it.each(['merged first', 'open first'])('waits for both linked PRs (%s)', async (order) => {
    const ticket = await claim();
    const prs = [
      { number: 410, state: 'merged' },
      { number: 411, state: 'open' },
    ];
    if (order === 'open first') prs.reverse();
    for (const pr of prs) await link(ticket, pr.number, pr.state);
    await passChecks(ticket);

    expect(stored(ticket.id).status).toBe('progress');
    const snapshot = pageTicketFacts(db(), [ticket.id], true, undefined, now()).get(ticket.id)!;
    for (const options of [{}, { snapshot }]) {
      const state = evaluate(db(), ticket.id, now(), options);
      expect(state).toMatchObject({ status: 'progress', substatus: 'in_merge' });
      expect(state.next_action).toContain('411');
      expect(state.next_action).not.toContain('Reported change');
    }
    const error = expectToolError(
      await h.call('set_status', { ...ticket, status: 'done' }),
      'conflict',
    );
    expect(error.message).toContain('411');

    await link(ticket, 411, 'merged', 'Renamed change');
    expect(stored(ticket.id).status).toBe('done');
    expect(evaluate(db(), ticket.id, now()).flags.disagrees).toBe(false);
  });

  it('clears the hold when a renamed linked PR closes without merging', async () => {
    const ticket = await claim();
    await link(ticket, 410, 'MERGED');
    await link(ticket, 411, 'OPEN');
    await passChecks(ticket);
    expect(stored(ticket.id).status).toBe('progress');

    await link(ticket, 411, 'CLOSED', 'Renamed change');
    expect(stored(ticket.id).status).toBe('done');
  });

  it('lets the owner close an eligible Bug and returns an open PR warning', async () => {
    const ticket = await claim('Bug');
    await link(ticket, 410, 'merged');
    await link(ticket, 411, 'open');
    expectOk(
      await h.call('set_checks', {
        ...ticket,
        checks: [
          {
            text: regressionCheck,
            state: 'pass',
            evidence: 'RED abcdef1; GREEN abcdef2',
          },
        ],
      }),
    );
    expect(stored(ticket.id).status).toBe('progress');
    const unlock = await h.server.request('/api/session/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
    });
    const cookies = parseSetCookies(unlock);
    const response = await h.server.request(`/api/items/${ticket.id}`, {
      method: 'PATCH',
      headers: {
        cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
        'x-docket-csrf': cookies.docket_csrf!.value,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        expected_version: stored(ticket.id).version,
        status: 'done',
        override_reason: 'Owner accepts the outstanding work.',
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ warnings: [expect.stringContaining('411')] });
    expect(stored(ticket.id).status).toBe('done');
    const snapshot = pageTicketFacts(db(), [ticket.id], true, undefined, now()).get(ticket.id)!;
    for (const options of [{}, { snapshot }]) {
      const state = evaluate(db(), ticket.id, now(), options);
      expect(state).toMatchObject({ status: 'done', flags: { disagrees: false } });
    }
  });

  it('ignores a sync-only related open PR', async () => {
    const ticket = await claim();
    await link(ticket, 410, 'merged');
    observe(ticket.id, 411, 'open', 'related');

    await passChecks(ticket);
    expect(stored(ticket.id).status).toBe('done');
  });

  it('holds an explicitly linked PR with an observed open state and no reported state', async () => {
    const ticket = await claim();
    await link(ticket, 410, 'merged');
    await link(ticket, 411);
    observe(ticket.id, 411, 'open', 'related');

    await passChecks(ticket);
    expect(stored(ticket.id).status).toBe('progress');
    expect(evaluate(db(), ticket.id, now()).next_action).toContain('411');
  });

  it('uses a fresh observation of closure for the same explicitly linked related PR', async () => {
    const ticket = await claim();
    await link(ticket, 410, 'merged');
    await link(ticket, 411, 'open');
    observe(ticket.id, 411, 'closed', 'related');

    await passChecks(ticket);
    expect(stored(ticket.id).status).toBe('done');
  });
});
