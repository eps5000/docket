/**
 * DKT-571: an agent that gives the token of its last read gets only the parts
 * that changed since: answers, decisions, notes, checks, links and status
 * (FR-035). A part comes back whole. A new owner answer is in it in full and
 * counts as given, only to the agent that may read it (FR-018). Rereading a
 * large ticket after one answer costs at most a quarter of a full read (SC-007).
 * Every read goes through MCP; all content is synthetic.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { askForm, readVersion } from '../helpers.js';
import { expectOk, startHarness, tokens, type ContractHarness } from './harness.js';

/** A ticket in progress under RCP-1. */
const TICKET = 'RCP-17';
const MIN = 60_000;
type Json = Record<string, unknown>;

let h: ContractHarness;
afterEach(() => h.close());
const start = async (several = true) => {
  h = await startHarness({
    env: several ? { DOCKET_SEVERAL_QUESTIONS: 'on' } : { DOCKET_SEVERAL_QUESTIONS: 'off' },
  });
};
const sql = () => h.server.runtime.db.sqlite;
const minutes = (n: number) => h.server.clock.advance(n * MIN);

const claim = async (client: Client = h.a, agent_label = 'worker') =>
  String(
    expectOk(await h.call('claim_lead', { id: TICKET, agent_label }, client)).structured.run_id,
  );

async function ask(question: string, run_id: string, client: Client = h.a, more: Json = {}) {
  minutes(1);
  const asked = await h.call(
    'ask_owner',
    { id: TICKET, ...askForm(question), reach: 'ticket', run_id, ...more },
    client,
  );
  return String(expectOk(asked).structured.question_id);
}

async function owner(path: string, body: Json) {
  minutes(1);
  const response = await h.server.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  // DKT-650: an answer is ready 2 minutes after the owner's last one.
  minutes(2);
}
const answer = (question_id: string, text: string) =>
  owner(`/api/items/${TICKET}/answer`, { question_id, ...readVersion(sql(), question_id), text });
const revision = (id: string) =>
  (sql().prepare('SELECT revision FROM questions WHERE id = ?').get(id) as { revision: number })
    .revision;
const change = (id: string, text: string) =>
  owner(`/api/questions/${id}/answer`, { expected_version: revision(id), text });

const given = (id: string) =>
  (
    sql().prepare('SELECT read_by_agent_at AS at FROM questions WHERE id = ?').get(id) as {
      at: string | null;
    }
  ).at !== null;

interface Reply {
  text: string;
  structured: Json;
}
const read = async (tool: string, args: Json, client: Client = h.a): Promise<Reply> => {
  const { text, structured } = expectOk(await h.call(tool, { id: TICKET, ...args }, client));
  return { text, structured };
};
const tokenOf = (reply: Reply) => String(reply.structured.token);
const itemOf = (reply: Reply) => reply.structured.item as Json;
const contextOf = (reply: Reply) => reply.structured.context as Json;

/** Writes an event the way a write that this ticket doesn't know about would. */
function rawEvent(type: string) {
  sql()
    .prepare(
      `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, mutation_id)
       VALUES (?, 'agent', 'RCP', ?, ?, 'test event', ?)`,
    )
    .run(h.server.runtime.clock().toISOString(), TICKET, type, `mut_dkt571_${type}_${Date.now()}`);
}

/** One change per part, made through MCP or the owner's route where one exists. */
const CHANGES: Record<string, (run_id: string) => Promise<void>> = {
  async answers(run_id) {
    const q = await ask('Which unit should a recipe show?', run_id);
    await answer(q, 'Grams.');
  },
  async decisions(run_id) {
    expectOk(
      await h.call('publish_decision', {
        project: 'RCP',
        scope: { kind: 'item', id: TICKET },
        title: 'Units are stored metric',
        decision: 'Store g and ml; convert on display.',
        run_id,
      }),
    );
  },
  async notes() {
    await owner(`/api/items/${TICKET}/notes`, { text: 'Keep the old export working.' });
  },
  async checks(run_id) {
    expectOk(
      await h.call('set_checks', { id: TICKET, checks: [{ text: 'Reload keeps units' }], run_id }),
    );
  },
  async links(run_id) {
    expectOk(
      await h.call('link_items', {
        from: 'RCP-19',
        to: TICKET,
        type: 'relates',
        reason: 'Shares the units.',
        run_id,
      }),
    );
  },
  async status() {
    rawEvent('item.status_changed');
  },
};

/** What each part brings in `get_item`, and in `get_context`. */
const ITEM_KEYS: Record<string, string[]> = {
  answers: ['open_question'],
  decisions: ['decisions'],
  notes: ['unread_owner_notes'],
  checks: ['checklist'],
  links: ['links'],
  status: [],
};
const CONTEXT_KEYS: Record<string, string[]> = {
  answers: ['item.open_question'],
  decisions: ['decisions'],
  notes: ['item.unread_owner_notes'],
  checks: ['current_step'],
  links: ['blockers', 'dependents'],
  status: [],
};
const ALL_ITEM = Object.values(ITEM_KEYS).flat();
const ALL_CONTEXT = Object.values(CONTEXT_KEYS).flat();
const has = (o: Json, path: string): boolean => {
  const [head, tail] = path.split('.');
  return tail ? has((o[head!] ?? {}) as Json, tail) : head! in o;
};

describe('only the parts that changed', () => {
  it.each(Object.keys(CHANGES))('%s: that part, whole, and nothing else', async (part) => {
    await start();
    const run_id = await claim();
    const item = await read('get_item', { run_id });
    const context = await read('get_context', { run_id });
    await CHANGES[part]!(run_id);

    const parts = await read('get_item', { run_id, known: tokenOf(item) });
    expect(parts.structured.workflow_state).toBeDefined();
    // Only a status change lists the ticket among the changed ones.
    expect(parts.structured.changed_tickets).toEqual(
      part === 'status' ? [expect.objectContaining({ id: TICKET })] : [],
    );
    expect(parts.structured.known_rejected).toBeUndefined();
    const got = (itemOf(parts) ?? {}) as Json;
    for (const key of ALL_ITEM) expect(key in got, key).toBe(ITEM_KEYS[part]!.includes(key));
    expect(parts.text).toMatch(new RegExp(`^changed since ${tokenOf(item)}: ${part}\\b`));

    const ctx = await read('get_context', { run_id, known: tokenOf(context) });
    const gotContext = (contextOf(ctx) ?? {}) as Json;
    // The get_item read above gave the answer, so its decision is new to this older token.
    const contextKeys = [...CONTEXT_KEYS[part]!, ...(part === 'answers' ? ['decisions'] : [])];
    for (const key of ALL_CONTEXT)
      expect(has(gotContext, key), key).toBe(contextKeys.includes(key));
    expect(ctx.text).toMatch(new RegExp(`^changed since ${tokenOf(context)}: ${part}\\b`));

    // A part comes back whole: the same as a full read shows it.
    const full = itemOf(await read('get_item', { run_id }));
    for (const key of ITEM_KEYS[part]!)
      if (key !== 'open_question' && key !== 'unread_owner_notes')
        expect(got[key], key).toEqual(full[key]);

    // Read again with the new token: nothing changed, one line.
    const again = await read('get_item', { run_id, known: tokenOf(parts) });
    expect(again.text).toBe(`unchanged since ${tokenOf(parts)}`);
  });

  it('several parts at once come together, in one reply', async () => {
    await start();
    const run_id = await claim();
    const before = await read('get_item', { run_id });
    await CHANGES.notes!(run_id);
    await CHANGES.checks!(run_id);
    const parts = await read('get_item', { run_id, known: tokenOf(before) });
    expect(Object.keys(itemOf(parts)).sort()).toEqual(
      ['checklist', 'id', 'title', 'unread_owner_notes', 'version'].sort(),
    );
    expect(parts.text).toMatch(/^changed since \S+: notes, checks\n/);
  });

  it('another kind of change still returns the full read', async () => {
    await start();
    const run_id = await claim();
    const before = await read('get_item', { run_id });
    rawEvent('item.updated');
    const full = await read('get_item', { run_id, known: tokenOf(before) });
    expect(itemOf(full).description_md).toBeDefined();
    expect(full.structured.workflow_state).toBeUndefined();
  });
});

describe('answers', () => {
  it.each(['get_item', 'get_context'])(
    '%s: a new answer comes in full, counts as given, and only once',
    async (tool) => {
      await start();
      const run_id = await claim();
      const q = await ask('Which unit should a recipe show?', run_id);
      const before = await read(tool, { run_id });
      await answer(q, `Grams. ${'Round to one gram. '.repeat(40)}`);
      const parts = await read(tool, { run_id, known: tokenOf(before) });
      expect(parts.text).toContain('Round to one gram.');
      expect(given(q)).toBe(true);
      // Not given again. The decision it wrote is new to that token, so get_context
      // shows it among the decisions, as a full read would.
      const again = await read(tool, { run_id, known: tokenOf(before) });
      const shown = tool === 'get_item' ? itemOf(again) : (contextOf(again).item as Json);
      expect(shown.open_question ?? null).toBeNull();
      if (tool === 'get_item') expect(again.text).not.toContain('Round to one gram.');
    },
  );

  it('an answer that became ready without a new event still comes', async () => {
    await start();
    const run_id = await claim();
    const q = await ask('Which unit should a recipe show?', run_id);
    await answer(q, 'Grams.');
    // This reply leaves the answer out, so its token is newer than the answer.
    const before = await read('get_item', { run_id, fields: ['status'] });
    expect(given(q)).toBe(false);
    const parts = await read('get_item', { run_id, known: tokenOf(before) });
    expect(Object.keys(itemOf(parts))).toContain('open_question');
    expect(parts.text).toContain('Grams.');
    expect(itemOf(parts).description_md).toBeUndefined();
    expect(given(q)).toBe(true);
  });

  it('another agent learns that it exists, not what it says, and nothing is given', async () => {
    await start();
    const run_id = await claim();
    const q = await ask('Which unit should a recipe show?', run_id);
    const theirs = await read('get_item', {}, h.b);
    await answer(q, 'Grams.');
    const parts = await read('get_item', { known: tokenOf(theirs) }, h.b);
    expect(parts.text).not.toContain('Grams.');
    expect(parts.text).toContain('only its own agent gets the answer');
    expect(given(q)).toBe(false);
    // The agent that asked still gets it.
    expect((await read('get_item', { run_id, known: tokenOf(theirs) })).text).toContain('Grams.');
    expect(given(q)).toBe(true);
  });

  it('after a takeover, the new lead gets the answer the old one never had', async () => {
    await start();
    const old = await claim(h.b, 'old-worker');
    const q = await ask('Which unit should a recipe show?', old, h.b);
    const before = await read('get_context', {}, h.a);
    await answer(q, 'Grams.');
    expectOk(
      await h.call('release_lead', { id: TICKET, run_id: old, reason: 'Handing over.' }, h.b),
    );
    const lead = await claim(h.a, 'new-worker');
    const parts = await read('get_context', { run_id: lead, known: tokenOf(before) });
    expect(parts.text).toContain('Grams.');
    expect(given(q)).toBe(true);
  });

  it('a changed answer is one of the changes, and says what it was before', async () => {
    await start();
    const run_id = await claim();
    const q = await ask('Which unit should a recipe show?', run_id);
    await answer(q, 'Grams.');
    const first = await read('get_item', { run_id });
    expect(first.text).toContain('Grams.');
    await change(q, 'Ounces.');
    const parts = await read('get_item', { run_id, known: tokenOf(first) });
    expect(parts.text).toContain('Ounces.');
    expect(parts.text).toContain('The owner changed this answer after you had it. Before: Grams.');
    expect(itemOf(parts).checklist).toBeUndefined();
  });

  it("a decision from an answer that wasn't given never appears", async () => {
    await start();
    const run_id = await claim();
    const q = await ask('Which unit should a recipe show?', run_id);
    const theirs = await read('get_item', {}, h.b);
    await answer(q, 'Grams.');
    const kept = (
      sql().prepare('SELECT id FROM decision_records WHERE question_id = ?').get(q) as
        { id: string } | undefined
    )?.id;
    expect(kept).toBeDefined();
    await CHANGES.decisions!(run_id);
    const parts = await read('get_item', { known: tokenOf(theirs) }, h.b);
    expect(itemOf(parts).decisions).toBeDefined();
    expect(JSON.stringify(parts.structured)).not.toContain(kept!);
    expect(parts.text).not.toContain(kept!);
  });
});

/**
 * A rule answer replaces another decision for agents when it is given, with no event of
 * its own (DKT-653, DKT-668). The reply that gives it says so in its decisions, and its
 * token stays true: the next read is one line, and a full read shows the same.
 */
describe('a rule answer that replaces a decision', () => {
  const decisionIds = (reply: Reply, tool: string) =>
    (
      ((tool === 'get_item' ? itemOf(reply) : contextOf(reply))?.decisions ?? []) as {
        id: string;
      }[]
    ).map((d) => d.id);

  it.each([
    ['get_item', 'changes only'],
    ['get_context', 'changes only'],
    ['get_item', 'full'],
    ['get_context', 'full'],
  ])('%s, %s: the reply that gives it has the decisions as they now are', async (tool, how) => {
    await start();
    const run_id = await claim();
    const published = expectOk(
      await h.call('publish_decision', {
        project: 'RCP',
        scope: { kind: 'project' },
        title: 'Recipes show amounts per 100 g',
        decision: 'Every recipe shows amounts per 100 g.',
        run_id,
      }),
    );
    const named = String((published.structured.decision as Json).id);
    const q = await ask('Which amount do recipes show?', run_id, h.a, {
      reach: 'project',
      rule: { text: 'Recipes show amounts per serving.', replaces: named },
    });
    const large = tool === 'get_context' ? { budget: 'large' } : {};
    const before = await read(tool, { run_id, ...large });
    expect(decisionIds(before, tool)).toContain(named);
    await owner(`/api/items/${TICKET}/answer`, {
      question_id: q,
      ...readVersion(sql(), q),
      option: 'Per serving',
    });

    const reply = await read(tool, {
      run_id,
      ...large,
      ...(how === 'full' ? {} : { known: tokenOf(before) }),
    });
    expect(reply.text).toContain('Chose: Per serving');
    expect(given(q)).toBe(true);
    expect(decisionIds(reply, tool)).not.toContain(named);
    expect(reply.text).not.toContain('Recipes show amounts per 100 g');

    // The token it returned is true: nothing more to read, and a full read agrees.
    const again = await read(tool, { run_id, ...large, known: tokenOf(reply) });
    expect(again.text).toBe(`unchanged since ${tokenOf(reply)}`);
    const full = await read(tool, { run_id, ...large });
    expect(decisionIds(full, tool)).toEqual(decisionIds(reply, tool));
  });
});

/**
 * The decisions part follows the decisions agents see on the ticket (its own, its
 * epic's, its project's and its labels'), not the events that change them: several
 * change with no event on the ticket, or with none at all. Each case reads with
 * the token, then reads again with the one it got: that is one line.
 */
describe('the decisions part follows the decisions agents see', () => {
  const decisionIds = (reply: Reply, tool: string) => {
    const where = tool === 'get_item' ? itemOf(reply) : contextOf(reply);
    const list = (where ?? {}).decisions as { id: string }[] | undefined;
    return list?.map((d) => d.id);
  };
  const TOOLS = [['get_item'], ['get_context']] as const;
  const large = (tool: string) => (tool === 'get_context' ? { budget: 'large' } : {});
  const labelOf = () =>
    (
      sql()
        .prepare(
          `SELECT l.name FROM item_labels il JOIN labels l ON l.id = il.label_id
           WHERE il.item_id = ? ORDER BY l.name LIMIT 1`,
        )
        .get(TICKET) as { name: string } | undefined
    )?.name;
  const decisionOf = (q: string) =>
    (
      sql().prepare('SELECT decision_id FROM questions WHERE id = ?').get(q) as {
        decision_id: string;
      }
    ).decision_id;

  /** The reply with the token has the decisions as a full read shows them, then one line. */
  async function expectDecisions(tool: string, run_id: string | undefined, before: Reply) {
    const args = { ...(run_id ? { run_id } : {}), ...large(tool) };
    const reply = await read(tool, { ...args, known: tokenOf(before) });
    expect(reply.structured.known_rejected).toBeUndefined();
    expect(reply.text).toMatch(/^changed since \S+: (\w+, )*decisions\b/);
    const again = await read(tool, { ...args, known: tokenOf(reply) });
    expect(again.text).toBe(`unchanged since ${tokenOf(reply)}`);
    const full = await read(tool, args);
    expect(decisionIds(reply, tool)).toEqual(decisionIds(full, tool));
    return reply;
  }

  it.each(
    TOOLS.flatMap(([tool]) => (['epic', 'project', 'label'] as const).map((kind) => [tool, kind])),
  )('%s: a new %s decision moves the ticket token', async (tool, kind) => {
    await start();
    const run_id = await claim();
    const epic = String(
      (sql().prepare('SELECT epic_id FROM items WHERE id = ?').get(TICKET) as { epic_id: string })
        .epic_id,
    );
    if (kind === 'label' && !labelOf()) {
      const label = sql()
        .prepare("SELECT id FROM labels WHERE project_key = 'RCP' LIMIT 1")
        .get() as { id: string };
      sql()
        .prepare('INSERT INTO item_labels (item_id, label_id) VALUES (?, ?)')
        .run(TICKET, label.id);
    }
    const scope =
      kind === 'epic'
        ? { kind, id: epic }
        : kind === 'label'
          ? { kind, id: labelOf()! }
          : { kind: 'project' };
    const before = await read(tool, { run_id, ...large(tool) });
    const published = expectOk(
      await h.call('publish_decision', {
        project: 'RCP',
        scope,
        title: `Units follow the ${kind}`,
        decision: `Every recipe in this ${kind} stores grams.`,
        run_id,
      }),
    );
    const id = String((published.structured.decision as Json).id);
    const reply = await expectDecisions(tool, run_id, before);
    expect(decisionIds(reply, tool)).toContain(id);
  });

  it.each(TOOLS)(
    '%s: a changed answer, once given, replaces the decision of the one before',
    async (tool) => {
      await start();
      const run_id = await claim();
      const q = await ask('Which unit should a recipe show?', run_id);
      await answer(q, 'Grams.');
      await read(tool, { run_id });
      const before = await read(tool, { run_id, ...large(tool) });
      const first = decisionOf(q);
      expect(decisionIds(before, tool)).toContain(first);
      await change(q, 'Ounces.');
      const reply = await expectDecisions(tool, run_id, before);
      expect(reply.text).toContain('Ounces.');
      expect(decisionIds(reply, tool)).not.toContain(first);
    },
  );

  it.each(TOOLS)('%s: a given answer withdrawn takes its decision with it', async (tool) => {
    await start();
    const run_id = await claim();
    const q = await ask('Which unit should a recipe show?', run_id);
    await answer(q, 'Grams.');
    await read(tool, { run_id });
    const before = await read(tool, { run_id, ...large(tool) });
    const kept = decisionOf(q);
    expect(decisionIds(before, tool)).toContain(kept);
    // Changed, so not given in its new words, then withdrawn: the given one goes too.
    // Released first: an answer its lead can still receive is closed as moot.
    await change(q, 'Ounces.');
    expectOk(await h.call('release_lead', { id: TICKET, run_id, reason: 'Done here.' }));
    await owner(`/api/questions/${q}/dismiss`, { reason: 'Not needed any more.' });
    const reply = await expectDecisions(tool, undefined, before);
    expect(decisionIds(reply, tool)).not.toContain(kept);
  });

  it.each(TOOLS)("%s: a build link on an answer's decision is a decisions change", async (tool) => {
    await start();
    const run_id = await claim();
    const q = await ask('Which unit should a recipe show?', run_id);
    await answer(q, 'Grams.');
    await read(tool, { run_id });
    const before = await read(tool, { run_id, ...large(tool) });
    await owner(`/api/decisions/${decisionOf(q)}/build`, { building_ticket_id: 'RCP-19' });
    const reply = await expectDecisions(tool, run_id, before);
    expect(decisionIds(reply, tool)).toContain(decisionOf(q));
  });

  it.each(TOOLS)("%s: an answer's decision superseded leaves the decisions", async (tool) => {
    await start();
    const run_id = await claim();
    const q = await ask('Which unit should a recipe show?', run_id);
    await answer(q, 'Grams.');
    await read(tool, { run_id });
    const before = await read(tool, { run_id, ...large(tool) });
    const kept = decisionOf(q);
    await owner('/api/decisions', {
      project: 'RCP',
      scope: { kind: 'item', id: TICKET },
      title: 'Recipes show ounces',
      decision: 'Show ounces; store grams.',
      supersedes: kept,
    });
    const reply = await expectDecisions(tool, run_id, before);
    expect(decisionIds(reply, tool)).not.toContain(kept);
  });

  it.each([
    ['get_item', 'changes only'],
    ['get_context', 'changes only'],
  ])(
    '%s, %s: an "Only this epic" rule answer replaces nothing and sends no decisions',
    async (tool) => {
      await start();
      const run_id = await claim();
      const published = expectOk(
        await h.call('publish_decision', {
          project: 'RCP',
          scope: { kind: 'project' },
          title: 'Recipes show amounts per 100 g',
          decision: 'Every recipe shows amounts per 100 g.',
          run_id,
        }),
      );
      const named = String((published.structured.decision as Json).id);
      const q = await ask('Which amount do recipes show?', run_id, h.a, {
        reach: 'project',
        rule: { text: 'Recipes show amounts per serving.', replaces: named },
      });
      const before = await read(tool, { run_id, ...large(tool) });
      await owner(`/api/questions/${q}/answer`, {
        expected_version: revision(q),
        option: 'Per serving',
        reach: 'epic',
      });
      const reply = await read(tool, { run_id, ...large(tool), known: tokenOf(before) });
      expect(reply.text).toContain('Chose: Per serving');
      expect(given(q)).toBe(true);
      // The answer comes as the answer; the decision it named still holds.
      expect(decisionIds(reply, tool)).toBeUndefined();
      expect(reply.text).toMatch(/^changed since \S+: answers\n/);
      const again = await read(tool, { run_id, ...large(tool), known: tokenOf(reply) });
      expect(again.text).toBe(`unchanged since ${tokenOf(reply)}`);
      expect(decisionIds(await read(tool, { run_id, ...large(tool) }), tool)).toContain(named);
    },
  );

  /** A token's print: the eight hex characters after its last `.d`. */
  const printOf = (token: string) => /\.d([0-9a-f]{8})$/.exec(token)![1];

  it.each(TOOLS)(
    '%s: a rule answer not given yet changes nothing an agent sees, until it is given',
    async (tool) => {
      await start();
      const run_id = await claim();
      const published = expectOk(
        await h.call('publish_decision', {
          project: 'RCP',
          scope: { kind: 'project' },
          title: 'Recipes show amounts per 100 g',
          decision: 'Every recipe shows amounts per 100 g.',
          run_id,
        }),
      );
      const named = String((published.structured.decision as Json).id);
      const q = await ask('Which amount do recipes show?', run_id, h.a, {
        reach: 'project',
        rule: { text: 'Recipes show amounts per serving.', replaces: named },
      });
      // Another agent: the answer is never given to it, only to the one that asked.
      const before = await read(tool, { ...large(tool) }, h.b);
      await owner(`/api/items/${TICKET}/answer`, {
        question_id: q,
        ...readVersion(sql(), q),
        option: 'Per serving',
      });
      const held = await read(tool, { ...large(tool), known: tokenOf(before) }, h.b);
      expect(given(q)).toBe(false);
      expect(printOf(tokenOf(held))).toBe(printOf(tokenOf(before)));
      expect(decisionIds(held, tool)).toBeUndefined();
      expect(held.text).not.toMatch(/^changed since \S+: (\w+, )*decisions\b/);
      // Given to the agent that asked: now every agent sees the rule replace it.
      await read(tool, { run_id });
      expect(given(q)).toBe(true);
      const after = await read(tool, { ...large(tool), known: tokenOf(held) }, h.b);
      expect(printOf(tokenOf(after))).not.toBe(printOf(tokenOf(held)));
      expect(decisionIds(after, tool)).not.toContain(named);
    },
  );

  it.each(TOOLS)(
    '%s: a build link added before the answer is given comes in the reply that gives it',
    async (tool) => {
      await start();
      const run_id = await claim();
      const q = await ask('Which unit should a recipe show?', run_id);
      const before = await read(tool, { run_id, ...large(tool) });
      await answer(q, 'Grams.');
      await owner(`/api/decisions/${decisionOf(q)}/build`, { building_ticket_id: 'RCP-19' });
      expect(given(q)).toBe(false);
      const reply = await read(tool, { run_id, ...large(tool), known: tokenOf(before) });
      expect(given(q)).toBe(true);
      expect(reply.text).toMatch(/^changed since \S+: answers, decisions\b/);
      expect(decisionIds(reply, tool)).toContain(decisionOf(q));
      if (tool === 'get_context') expect(reply.text).toContain('build RCP-19');
      const again = await read(tool, { run_id, ...large(tool), known: tokenOf(reply) });
      expect(again.text).toBe(`unchanged since ${tokenOf(reply)}`);
    },
  );

  it('the print is the hash of the decisions part as it shows them', async () => {
    const { decisionsPrint } = await import('../../src/domain/decisions.js');
    await start();
    const run_id = await claim();
    const q = await ask('Which unit should a recipe show?', run_id);
    await answer(q, 'Grams.');
    await owner(`/api/decisions/${decisionOf(q)}/build`, { building_ticket_id: 'RCP-19' });
    for (const reader of [h.a, h.b]) {
      const full = await read('get_context', { budget: 'large' }, reader);
      const context = contextOf(full);
      expect(context.truncated_sections as string[]).not.toContainEqual(
        expect.stringMatching(/decision/),
      );
      const shown = context.decisions as Parameters<typeof decisionsPrint>[0];
      expect(shown.length).toBeGreaterThan(0);
      expect(printOf(tokenOf(full))).toBe(decisionsPrint(shown));
    }
  });
});

describe('one line, or the full read and why', () => {
  it.each(['get_item', 'get_context'])('%s: nothing changed is one line', async (tool) => {
    await start();
    const before = await read(tool, {});
    const again = await read(tool, { known: tokenOf(before) });
    expect(again.text).toBe(`unchanged since ${tokenOf(before)}`);
    expect(tokens(again.text)).toBeLessThan(20);
  });

  it.each([
    ['malformed', 'garbage'],
    ['foreign', 'ws1.22.RCP-999.1'],
    ['old_definition', 'ws1.1.RCP-17.1'],
    ['future', 'ws1.22.RCP-17.999999999'],
  ])('a %s token returns the full read and says why', async (reason, known) => {
    await start();
    for (const [tool, key] of [
      ['get_item', 'item'],
      ['get_context', 'context'],
    ] as const) {
      const full = await read(tool, { known });
      expect(full.structured.known_rejected).toBe(reason);
      expect(full.structured[key]).toBeDefined();
      expect(full.structured.workflow_state).toBeUndefined();
      expect(full.text.split('\n')[0]).toBe(`known_rejected: ${reason}`);
    }
  });
});

// ---- SC-007: rereading a large ticket after one answer ----

/**
 * The three largest tickets on a copy of the owner's Docket, read on 2026-12-15:
 * counts and sizes only, no text (docs/decisions/DKT-571.md).
 */
const SHAPES = [
  {
    name: 'GF-472',
    acceptance: 4,
    acceptance_chars: 814,
    description_chars: 954,
    outcome_chars: 124,
    steps: 30,
    step_chars: 2417,
    checks: 19,
    check_chars: 4937,
    links: 4,
    decisions: 19,
    decision_chars: 19_515,
    commits: 8,
    artifacts: 7,
  },
  {
    name: 'GF-240',
    acceptance: 5,
    acceptance_chars: 699,
    description_chars: 567,
    outcome_chars: 158,
    steps: 18,
    step_chars: 1527,
    checks: 11,
    check_chars: 3131,
    links: 1,
    decisions: 19,
    decision_chars: 21_694,
    commits: 4,
    artifacts: 23,
  },
  {
    name: 'DKT-578',
    acceptance: 6,
    acceptance_chars: 1379,
    description_chars: 1250,
    outcome_chars: 276,
    steps: 6,
    step_chars: 408,
    checks: 10,
    check_chars: 3538,
    links: 2,
    decisions: 14,
    decision_chars: 22_460,
    commits: 6,
    artifacts: 3,
  },
];

/** Synthetic words of about `chars` characters. */
const words = (chars: number, seed = 0) => {
  const vocabulary = ['recipe', 'pantry', 'grams', 'order', 'shelf', 'label', 'serving', 'unit'];
  let out = '';
  for (let i = seed; out.length < chars; i++) out += `${vocabulary[i % vocabulary.length]} `;
  return out.slice(0, Math.max(1, chars)).trim();
};

async function shape(s: (typeof SHAPES)[number], run_id: string) {
  const now = h.server.runtime.clock().toISOString();
  sql()
    .prepare('UPDATE items SET description_md = ?, outcome_md = ? WHERE id = ?')
    .run(words(s.description_chars), words(s.outcome_chars, 3), TICKET);
  sql().prepare('DELETE FROM acceptance_criteria WHERE item_id = ?').run(TICKET);
  for (let i = 0; i < s.acceptance; i++)
    sql()
      .prepare(
        'INSERT INTO acceptance_criteria (id, item_id, position, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(`ac_dkt571_${i}`, TICKET, i, words(s.acceptance_chars / s.acceptance, i), now, now);
  expectOk(
    await h.call('set_plan', {
      id: TICKET,
      steps: Array.from({ length: s.steps }, (_, i) => ({
        text: words(s.step_chars / s.steps, i),
      })),
      run_id,
    }),
  );
  const checks = expectOk(
    await h.call('set_checks', {
      id: TICKET,
      checks: Array.from({ length: s.checks }, (_, i) => ({
        text: words(s.check_chars / s.checks / 2, i),
      })),
      run_id,
    }),
  ).structured.checks as { id: string }[];
  for (const [i, c] of checks.entries())
    expectOk(
      await h.call('update_check', {
        id: TICKET,
        check_id: c.id,
        state: 'pass',
        evidence: words(s.check_chars / s.checks / 2, i + 1),
        run_id,
      }),
    );
  for (let i = 0; i < s.decisions; i++)
    expectOk(
      await h.call('publish_decision', {
        project: 'RCP',
        scope: { kind: 'item', id: TICKET },
        title: `Decision ${i}: ${words(40, i)}`,
        decision: words(s.decision_chars / s.decisions, i),
        run_id,
      }),
    );
  for (let i = 0; i < s.links; i++)
    expectOk(
      await h.call('link_items', {
        from: ['RCP-19', 'RCP-16', 'RCP-14', 'RCP-12'][i]!,
        to: TICKET,
        type: 'relates',
        reason: words(60, i),
        run_id,
      }),
    );
  for (let i = 0; i < s.commits; i++)
    expectOk(
      await h.call('report_commit', {
        id: TICKET,
        sha: (i + 10).toString(16).padStart(7, 'a'),
        branch: 'rcp-17-units',
        pushed: true,
        run_id,
      }),
    );
  for (let i = 0; i < s.artifacts; i++)
    expectOk(
      await h.call('link_artifact', {
        id: TICKET,
        kind: 'pr',
        label: `PR #${100 + i}`,
        url: `https://example.test/pr/${100 + i}`,
        state: 'open',
        run_id,
      }),
    );
}

describe('SC-007: rereading a large ticket after one answer', () => {
  it.each(SHAPES.map((s) => [s.name, s] as const))(
    'shaped like %s: at most a quarter of a full read',
    async (_name, s) => {
      await start();
      const run_id = await claim();
      await shape(s, run_id);
      for (const [tool, args] of [
        ['get_item', {}],
        ['get_context', { budget: 'medium' }],
      ] as const) {
        const q = await ask(`Which unit should ${tool} show?`, run_id);
        const full = await read(tool, { run_id, ...args });
        await answer(q, 'Grams, rounded to one gram.');
        const parts = await read(tool, { run_id, ...args, known: tokenOf(full) });
        expect(parts.text).toContain('Grams, rounded to one gram.');
        expect(given(q)).toBe(true);
        const [fullText, partsText] = [tokens(full.text), tokens(parts.text)];
        const [fullJson, partsJson] = [
          tokens(JSON.stringify(full.structured)),
          tokens(JSON.stringify(parts.structured)),
        ];
        console.log(
          `DKT-571 ${s.name} ${tool}: text ${fullText} -> ${partsText}, structured ${fullJson} -> ${partsJson}`,
        );
        expect(partsText * 4).toBeLessThanOrEqual(fullText);
        expect(partsJson * 4).toBeLessThanOrEqual(fullJson);
      }
    },
    60_000,
  );
});
