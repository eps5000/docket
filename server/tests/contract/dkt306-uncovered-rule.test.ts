/**
 * DKT-661 (DKT-306 FR-027): a ticket that declares a change to workflow rules or
 * agent instructions can't pass readiness without naming the owner's rule for it,
 * or saying why none is needed. Docket works out the list and gives it in the
 * reply to a readiness note; the verifier only answers it, in the note's text.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixtureStatusWrite } from '../../src/domain/workflow/fixture-status-write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

const AGENT_KEY = 'agent_file:global/skill:docket-worker--shared-parts';
const AGENT_PATH = 'skills/docket-worker/references/shared-parts.md';
const BUDGET = 'budget:skill:docket-worker--shared-parts';
const PLAIN = 'file:web/src/app.ts';

let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function create(type: 'Epic' | 'Task', epic?: string) {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type,
        title: `DKT-661 ${type}`,
        status: 'planning',
        outcome_md: 'A bounded outcome.',
        acceptance: ['The outcome is proven.'],
        ...(epic ? { epic } : {}),
      }),
    ).structured.item as { id: string }
  ).id;
  if (type === 'Epic')
    sql().prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(id);
  return id;
}

/** A ticket that changes an agent file (with its budget, so no knock-on is missing). */
async function agentFileTicket(epic?: string) {
  const id = await create('Task', epic);
  expectOk(
    await h.call('declare_shared_changes', {
      id,
      changes: [
        { part: AGENT_KEY, change: 'change' },
        { part: BUDGET, change: 'change', note: 'cap unchanged' },
      ],
      new_parts: [
        { key: AGENT_KEY, paths: [AGENT_PATH] },
        { key: BUDGET, paths: ['server/tests/contract/skills-lint.test.ts'] },
      ],
    }),
  );
  return id;
}

async function plainTicket(epic: string) {
  const id = await create('Task', epic);
  expectOk(
    await h.call('declare_shared_changes', {
      id,
      changes: [{ part: PLAIN, change: 'change' }],
      new_parts: [{ key: PLAIN }],
    }),
  );
  return id;
}

async function verifierOn(epic: string) {
  const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  return expectOk(
    await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
  ).structured.run_id as string;
}

function ownerRule(
  id: string,
  extra: { status?: string; scope_kind?: string; authority?: string } = {},
) {
  const at = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      `INSERT INTO decision_records
       (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, status, created_at, updated_at)
       VALUES (?, 'RCP', ?, NULL, 'Worker skills teach shared parts', 'Agent files may teach shared parts.', ?, 'owner', ?, ?, ?)`,
    )
    .run(
      id,
      extra.scope_kind ?? 'project',
      extra.authority ?? 'owner',
      extra.status ?? 'active',
      at,
      at,
    );
}

const note = (
  epic: string,
  run: string,
  readiness: 'pass' | 'gaps',
  tickets: string[],
  text: string,
) => h.call('add_note', { id: epic, text, readiness, tickets, run_id: run }, h.b);

const storedRuleChanges = (epic: string) =>
  (
    sql()
      .prepare(
        `SELECT json_extract(data, '$.rule_changes') AS rc FROM events
         WHERE item_id = ? AND type = 'note.added' ORDER BY seq DESC LIMIT 1`,
      )
      .get(epic) as { rc: string | null }
  ).rc;

const storedRuleParts = (id: string) =>
  (
    sql()
      .prepare(
        `SELECT json_extract(data, '$.rule_parts') AS rp FROM events
         WHERE item_id = ? AND type = 'note.added' ORDER BY seq DESC LIMIT 1`,
      )
      .get(id) as { rp: string | null } | undefined
  )?.rp ?? null;

describe('DKT-661 rule changes in the readiness check (FR-027)', () => {
  it('lists a declared rule change with the rules that could cover it in the reply to a readiness note', async () => {
    ownerRule('dec_RULEA');
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const plain = await plainTicket(epic);
    const verifier = await verifierOn(epic);
    const reply = expectOk(
      await note(epic, verifier, 'gaps', [ticket, plain], 'Readiness check: 1 blocking'),
    );
    expect(reply.text).toContain(`Rule for ${ticket}`);
    expect(reply.text).toContain(AGENT_KEY);
    expect(reply.text).toContain('dec_RULEA');
    expect(reply.text).not.toContain(`Rule for ${plain}`);
  });

  it('refuses a pass that leaves a rule change out, naming it, and stores nothing', async () => {
    ownerRule('dec_RULEA');
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const plain = await plainTicket(epic);
    const verifier = await verifierOn(epic);
    const before = (
      sql().prepare('SELECT count(*) AS n FROM readiness_results').get() as { n: number }
    ).n;
    const refused = expectToolError(
      await note(epic, verifier, 'pass', [ticket, plain], 'Readiness check: pass'),
      'validation',
    );
    expect(refused.message).toContain(ticket);
    expect(refused.message).toContain(AGENT_KEY);
    expect(refused.message).toContain('dec_RULEA');
    expect(refused.message).not.toContain(plain);
    expect(
      (sql().prepare('SELECT count(*) AS n FROM readiness_results').get() as { n: number }).n,
    ).toBe(before);
  });

  it('refuses a named decision that is not an owner rule in force', async () => {
    ownerRule('dec_OLD', { status: 'superseded' });
    ownerRule('dec_AGENT', { authority: 'agent' });
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    for (const id of ['dec_OLD', 'dec_AGENT', 'dec_NOSUCH']) {
      const refused = expectToolError(
        await note(
          epic,
          verifier,
          'pass',
          [ticket],
          `Readiness check: pass\nRule for ${ticket}: ${id}`,
        ),
        'validation',
      );
      expect(refused.message).toContain(id);
    }
    const short = expectToolError(
      await note(
        epic,
        verifier,
        'pass',
        [ticket],
        `Readiness check: pass\nRule for ${ticket}: none needed`,
      ),
      'validation',
    );
    expect(short.message).toContain(ticket);
  });

  it('accepts a pass that names an owner rule in force, and stores it with the pass', async () => {
    ownerRule('dec_RULEA');
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [ticket],
        `Readiness check: pass\nRule for ${ticket}: dec_RULEA`,
      ),
    );
    expect(JSON.parse(storedRuleChanges(epic) ?? 'null')).toEqual([
      { ticket, parts: [AGENT_KEY], rules: ['dec_RULEA'] },
    ]);
    expect(
      sql()
        .prepare(
          `SELECT result FROM readiness_results WHERE item_id = ? ORDER BY created_at DESC LIMIT 1`,
        )
        .get(ticket),
    ).toEqual({ result: 'pass' });
  });

  it('accepts a pass that says why no rule is needed, and stores the reason', async () => {
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    const reason = 'only rewords an existing step, no new rule';
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [ticket],
        `Readiness check: pass\n- Rule for ${ticket}: none needed, ${reason}`,
      ),
    );
    expect(JSON.parse(storedRuleChanges(epic) ?? 'null')).toEqual([
      { ticket, parts: [AGENT_KEY], reason },
    ]);
  });

  it('checks a standalone ticket, and a workflow part, the same way', async () => {
    const ticket = await create('Task');
    expectOk(
      await h.call('declare_shared_changes', {
        id: ticket,
        changes: [{ part: 'workflow:RCP', change: 'change' }],
        new_parts: [{ key: 'workflow:RCP' }],
      }),
    );
    const lead = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'producer' }))
      .structured.run_id as string;
    const verifier = expectOk(
      await h.call('start_run', { id: ticket, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    const refused = expectToolError(
      await h.call(
        'add_note',
        { id: ticket, text: 'Checked.', readiness: 'pass', run_id: verifier },
        h.b,
      ),
      'validation',
    );
    expect(refused.message).toContain('workflow:RCP');
    expectOk(
      await h.call(
        'add_note',
        {
          id: ticket,
          text: `Checked.\nRule for ${ticket}: none needed, the notes only gain an example`,
          readiness: 'pass',
          run_id: verifier,
        },
        h.b,
      ),
    );
  });

  /** An epic that passed before this check: a pass note and result with no stored set, out of Planning. */
  async function oldPassEpic(seq: 'note' | 'null') {
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    expectOk(await h.call('add_note', { id: epic, text: 'Readiness check: pass (an old check).' }));
    const at = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO readiness_results (id, item_id, result, label, client, item_version, note_item_id, note_event_seq, created_at, updated_at)
         VALUES ('rdy_OLDPASS', ?, 'pass', 'old-verifier', 'test', 1, ?, ${seq === 'note' ? '(SELECT max(seq) FROM events)' : 'NULL'}, ?, ?)`,
      )
      .run(ticket, epic, at, at);
    fixtureStatusWrite(sql(), epic, 'progress');
    return { epic, ticket };
  }

  it('leaves an epic that passed before this check untouched while no new pass is recorded', async () => {
    const { ticket } = await oldPassEpic('note');
    expect(
      sql()
        .prepare(
          `SELECT id, result FROM readiness_results WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
        )
        .get(ticket),
    ).toEqual({ id: 'rdy_OLDPASS', result: 'pass' });
    expect(storedRuleParts(ticket)).toBeNull();
  });

  // Review of a71cd33f: passes without a stored set exempt nothing, whatever their timestamps.
  it('makes a new pass on an epic that passed before this check answer every listed ticket', async () => {
    for (const seq of ['null', 'note'] as const) {
      const { epic, ticket } = await oldPassEpic(seq);
      const verifier = await verifierOn(epic);
      const refused = expectToolError(
        await note(epic, verifier, 'pass', [ticket], 'Readiness check: pass'),
        'validation',
      );
      expect(refused.message).toContain(`Rule for ${ticket}`);
      sql().prepare("DELETE FROM readiness_results WHERE id = 'rdy_OLDPASS'").run();
    }
  });

  it('exempts an untouched ticket after a pass that stored its parts, until the epic is back in Planning', async () => {
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [ticket],
        `Readiness check: pass\nRule for ${ticket}: none needed, a fixture agent-file change`,
      ),
    );
    expect(JSON.parse(storedRuleParts(epic) ?? 'null')).toEqual([
      { ticket, parts: [{ key: AGENT_KEY, change: 'change' }] },
    ]);
    fixtureStatusWrite(sql(), epic, 'progress');
    const reply = expectOk(await note(epic, verifier, 'pass', [ticket], 'Readiness check: pass'));
    expect(reply.text).not.toContain('Rule for');
    expect(storedRuleChanges(epic)).toBeNull();
    // The exempt ticket's parts are stored again, so the next pass sees them too.
    expect(JSON.parse(storedRuleParts(epic) ?? 'null')).toEqual([
      { ticket, parts: [{ key: AGENT_KEY, change: 'change' }] },
    ]);
    fixtureStatusWrite(sql(), epic, 'planning');
    expectToolError(
      await note(epic, verifier, 'pass', [ticket], 'Readiness check: pass'),
      'validation',
    );
  });

  it('lists a file part that a removed agent-file part no longer hides', async () => {
    const epic = await create('Epic');
    const ticket = await create('Task', epic);
    const reach = `file:${AGENT_PATH}`;
    expectOk(
      await h.call('declare_shared_changes', {
        id: ticket,
        changes: [
          { part: AGENT_KEY, change: 'change' },
          { part: BUDGET, change: 'change', note: 'cap unchanged' },
          { part: reach, change: 'change' },
        ],
        new_parts: [
          { key: AGENT_KEY, paths: [AGENT_PATH] },
          { key: BUDGET, paths: ['server/tests/contract/skills-lint.test.ts'] },
          { key: reach },
        ],
      }),
    );
    const verifier = await verifierOn(epic);
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [ticket],
        `Readiness check: pass\nRule for ${ticket}: none needed, a fixture agent-file change`,
      ),
    );
    expect(JSON.parse(storedRuleParts(epic) ?? 'null')).toEqual([
      { ticket, parts: [{ key: AGENT_KEY, change: 'change' }] },
    ]);
    fixtureStatusWrite(sql(), epic, 'progress');
    expectOk(
      await h.call('declare_shared_changes', {
        id: ticket,
        changes: [{ part: reach, change: 'change' }],
      }),
    );
    const refused = expectToolError(
      await note(epic, verifier, 'pass', [ticket], 'Readiness check: pass'),
      'validation',
    );
    expect(refused.message).toContain(`Rule for ${ticket}: changes ${reach}`);
  });

  it('lists a file part that a registry edit makes reach an agent file', async () => {
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const other = 'agent_file:global/skill:docket-worker--waiting';
    const file = 'file:skills/docket-worker/references/waiting.md';
    expectOk(
      await h.call('declare_shared_changes', {
        id: ticket,
        changes: [
          { part: AGENT_KEY, change: 'change' },
          { part: BUDGET, change: 'change', note: 'cap unchanged' },
          { part: file, change: 'change' },
        ],
        new_parts: [
          { key: other, paths: ['skills/docket-worker/references/waiting-old.md'] },
          { key: file },
        ],
      }),
    );
    const verifier = await verifierOn(epic);
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [ticket],
        `Readiness check: pass\nRule for ${ticket}: none needed, a fixture agent-file change`,
      ),
    );
    fixtureStatusWrite(sql(), epic, 'progress');
    sql()
      .prepare("UPDATE shared_parts SET paths = ? WHERE project_key = 'RCP' AND key = ?")
      .run(JSON.stringify(['skills/docket-worker/references/waiting.md']), other);
    const refused = expectToolError(
      await note(epic, verifier, 'pass', [ticket], 'Readiness check: pass'),
      'validation',
    );
    expect(refused.message).toContain(file);
  });

  // Review of 394919fc, finding 1: an old pass covers only what it saw.
  it('checks a rule-changing ticket added to an epic after its pass', async () => {
    const epic = await create('Epic');
    const old = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [old],
        `Readiness check: pass\nRule for ${old}: none needed, a fixture agent-file change`,
      ),
    );
    fixtureStatusWrite(sql(), epic, 'progress');
    const added = await agentFileTicket(epic);
    const refused = expectToolError(
      await note(epic, verifier, 'pass', [old, added], 'Readiness check: pass'),
      'validation',
    );
    expect(refused.message).toContain(`Rule for ${added}`);
    expect(refused.message).not.toContain(`Rule for ${old}`);
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [old, added],
        `Readiness check: pass\nRule for ${added}: none needed, it only adds an example`,
      ),
    );
    expect(JSON.parse(storedRuleChanges(epic) ?? 'null')).toEqual([
      { ticket: added, parts: [AGENT_KEY], reason: 'it only adds an example' },
    ]);
  });

  it('checks a ticket that declared a new rule part after the pass, and not its untouched sibling', async () => {
    const epic = await create('Epic');
    const changed = await agentFileTicket(epic);
    const untouched = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [changed, untouched],
        `Readiness check: pass\nRule for ${changed}: none needed, a fixture change\nRule for ${untouched}: none needed, a fixture change`,
      ),
    );
    fixtureStatusWrite(sql(), epic, 'progress');
    expectOk(
      await h.call('declare_shared_changes', {
        id: changed,
        changes: [
          { part: AGENT_KEY, change: 'change' },
          { part: BUDGET, change: 'change', note: 'cap unchanged' },
          { part: 'agent_file:global/skill:docket-worker--waiting', change: 'change' },
          { part: 'budget:skill:docket-worker--waiting', change: 'change', note: 'cap unchanged' },
        ],
        new_parts: [
          {
            key: 'agent_file:global/skill:docket-worker--waiting',
            paths: ['skills/docket-worker/references/waiting.md'],
          },
          {
            key: 'budget:skill:docket-worker--waiting',
            paths: ['server/tests/contract/skills-lint.test.ts'],
          },
        ],
      }),
    );
    const refused = expectToolError(
      await note(epic, verifier, 'pass', [changed, untouched], 'Readiness check: pass'),
      'validation',
    );
    expect(refused.message).toContain(`Rule for ${changed}`);
    expect(refused.message).not.toContain(`Rule for ${untouched}`);
  });

  // Review of c1d69add, finding 1: a pass stores each part with its declared change.
  it('checks a ticket whose rule part changed kind after the pass', async () => {
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [ticket],
        `Readiness check: pass\nRule for ${ticket}: none needed, only wording changes`,
      ),
    );
    expect(JSON.parse(storedRuleParts(epic) ?? 'null')).toEqual([
      { ticket, parts: [{ key: AGENT_KEY, change: 'change' }] },
    ]);
    fixtureStatusWrite(sql(), epic, 'progress');
    expectOk(
      await h.call('declare_shared_changes', {
        id: ticket,
        changes: [
          { part: AGENT_KEY, change: 'remove' },
          { part: BUDGET, change: 'change', note: 'cap unchanged' },
        ],
      }),
    );
    const refused = expectToolError(
      await note(epic, verifier, 'pass', [ticket], 'Readiness check: pass'),
      'validation',
    );
    expect(refused.message).toContain(`Rule for ${ticket}`);
  });

  // Review of c1d69add, finding 2: the last pass is found through readiness_results.
  it('exempts an untouched ticket after a pass sent to the producer', async () => {
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          to: 'producer',
          text: `Readiness check: pass\nRule for ${ticket}: none needed, a fixture agent-file change`,
          readiness: 'pass',
          tickets: [ticket],
          run_id: verifier,
        },
        h.b,
      ),
    );
    fixtureStatusWrite(sql(), epic, 'progress');
    const reply = expectOk(await note(epic, verifier, 'pass', [ticket], 'Readiness check: pass'));
    expect(reply.text).not.toContain('Rule for');
  });

  // Review of 394919fc, finding 2: "none needed" is read first.
  it('reads "none needed" first, so a reason may mention a decision; an empty reason is refused', async () => {
    const epic = await create('Epic');
    const ticket = await agentFileTicket(epic);
    const verifier = await verifierOn(epic);
    for (const empty of [`Rule for ${ticket}: none needed,   `, `Rule for ${ticket}: none needed`])
      expectToolError(
        await note(epic, verifier, 'pass', [ticket], `Readiness check: pass\n${empty}`),
        'validation',
      );
    const reason = 'dec_X was withdrawn and this is only wording';
    expectOk(
      await note(
        epic,
        verifier,
        'pass',
        [ticket],
        `Readiness check: pass\nRule for ${ticket}: none needed, ${reason}`,
      ),
    );
    expect(JSON.parse(storedRuleChanges(epic) ?? 'null')).toEqual([
      { ticket, parts: [AGENT_KEY], reason },
    ]);
  });
});
