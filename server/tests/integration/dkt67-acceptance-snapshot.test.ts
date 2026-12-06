/**
 * DKT-67, acceptance set at Ready can be moved, never deleted (DKT-60 FR-109–FR-111;
 * DKT-57 guardrails.md G2c tests 6, 7, 9 and 10; BUILD_SPEC §5.48), with synthetic
 * text only:
 *
 * - every move from Planning to Ready, owner or agent, stores the lines;
 * - an agent's update that drops or rewords one is `acceptance_protected`, naming it;
 *   adding, reordering and whitespace, case or trailing-punctuation changes pass;
 * - an agent sending the ticket back to Planning keeps them; the owner doing it clears
 *   them; the owner's edits are free and replace them;
 * - `move_acceptance` moves lines and their stored copy to another open ticket in the
 *   project, records `item.updated` on both and settles a partial exit as moved;
 * - a split carries the moved lines' stored copy;
 * - a partial exit naming stored lines isn't settled by a note alone, and the close
 *   refusal for items left never mentions removal.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR, type Actor } from '../../src/domain/write.js';
import {
  addProject,
  allowAgentReady,
  declareNone,
  readinessPass,
  startDomain,
  type Domain,
} from '../us1-helpers.js';

const OWNER: Actor = { kind: 'owner', client: null, label: null, session_id: null, run_id: null };
const LINES = [
  'The export writes one file per synthetic project',
  'A failed export leaves no partial file',
  'The export finishes within a minute for 300 items',
];

let d: Domain;
let agent: Actor;

beforeEach(() => {
  d = startDomain({
    env: { DOCKET_ENGINE_WRITES: '' },
    seed: false,
    now: new Date('2026-11-29T09:00:00.000Z'),
  });
  addProject(d, 'TST');
  addProject(d, 'OTH');
  agent = d.agent('claude', { label: 'dkt-67-test' });
});
afterEach(() => d.cleanup());

const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const lines = (id: string) =>
  d
    .rows<{
      text: string;
    }>('SELECT text FROM acceptance_criteria WHERE item_id = ? ORDER BY position, id', id)
    .map((r) => r.text);
const stored = (id: string) => {
  const raw = d.row<{ ready_acceptance: string | null }>(
    'SELECT ready_acceptance FROM items WHERE id = ?',
    id,
  ).ready_acceptance;
  return raw ? (JSON.parse(raw) as { lines: string[]; by: string; at: string }) : null;
};
const create = (project = 'TST', acceptance = LINES) => {
  const { id } = d.write(agent, (w, s) =>
    s.items.create(w, {
      project,
      type: 'Implementation',
      title: 'Synthetic export ticket',
      outcome_md: 'Exports work.',
      priority: 2,
      status: 'planning',
      acceptance,
    }),
  );
  declareNone(d, id);
  return id;
};
const ownerReady = (id: string) =>
  d.write(OWNER, (w, s) =>
    s.items.ownerPatch(w, { id, expected_version: version(id), status: 'ready' }),
  );
const agentEdit = (id: string, acceptance: string[]) =>
  d.write(agent, (w, s) => s.items.update(w, { id, expected_version: version(id), acceptance }));
const agentEditFails = (id: string, acceptance: string[]) =>
  d.fails(
    agent,
    (w, s) => s.items.update(w, { id, expected_version: version(id), acceptance }),
    'acceptance_protected',
  );

describe('the snapshot at Ready (FR-109)', () => {
  it("the owner's move stores the lines, who and when", () => {
    const id = create();
    expect(stored(id)).toBeNull();
    ownerReady(id);
    expect(stored(id)).toEqual({ lines: LINES, by: 'owner', at: '2026-11-29T09:00:00.000Z' });
  });

  it("an agent's set_status ready stores them too", () => {
    // DKT-60 FR-304: Ready authority producer, and someone else's readiness check passed.
    allowAgentReady(d, 'TST');
    const id = create();
    readinessPass(d, id);
    d.write(agent, (w, s) =>
      s.items.setStatus(w, { id, expected_version: version(id), status: 'ready' }),
    );
    expect(stored(id)).toMatchObject({ lines: LINES, by: 'claude · dkt-67-test' });
  });

  it("the label page's Move N to Ready stores them", () => {
    const a = create();
    d.write(agent, (w, s) =>
      s.items.update(w, { id: a, expected_version: version(a), add_labels: ['exports'] }),
    );
    d.write(OWNER, (w, s) => s.items.moveLabelToReady(w, { project: 'TST', name: 'exports' }));
    expect(stored(a)?.lines).toEqual(LINES);
  });
});

describe("an agent's update_item (FR-109; guardrails G2 test 6)", () => {
  it('dropping a line is refused with acceptance_protected naming it, and nothing changes', () => {
    const id = create();
    ownerReady(id);
    const v = version(id);
    const err = agentEditFails(id, [LINES[0]!, LINES[2]!]);
    expect(err.message).toBe(
      `${id}'s acceptance line "${LINES[1]}" was set when it was readied, so it can't be deleted. Move it to the ticket that will do it (move_acceptance or split), or report a partial exit.`,
    );
    expect(err.details).toEqual({
      missing: [LINES[1]],
      ways_forward: ['move_acceptance', 'split', 'partial_exit', 'ask_owner'],
    });
    expect(lines(id)).toEqual(LINES);
    expect(version(id)).toBe(v);
  });

  it('rewording a line is refused, naming each line it no longer holds', () => {
    const id = create();
    ownerReady(id);
    const err = agentEditFails(id, ['Exports write files', LINES[1]!, 'Fast enough']);
    expect(err.details?.missing).toEqual([LINES[0], LINES[2]]);
    expect(err.message).toContain(`"${LINES[0]}" and "${LINES[2]}" were set when it was readied`);
  });

  it('adding, reordering and whitespace, case or trailing-punctuation changes pass', () => {
    const id = create();
    ownerReady(id);
    agentEdit(id, [...LINES, 'The export names the project in the file']);
    agentEdit(id, [LINES[2]!, LINES[0]!, LINES[1]!, 'The export names the project in the file']);
    agentEdit(id, [
      `  ${LINES[2]!.toUpperCase()}.`,
      LINES[0]!.replace(/ /g, '  '),
      `${LINES[1]!};`,
    ]);
    expect(lines(id)).toHaveLength(3);
    // The snapshot itself is unchanged by an agent's edit.
    expect(stored(id)?.lines).toEqual(LINES);
  });

  it('a ticket never readied is free to edit', () => {
    const id = create();
    agentEdit(id, [LINES[0]!]);
    expect(lines(id)).toEqual([LINES[0]]);
  });
});

describe('back to Planning (FR-109; guardrails G2 test 9)', () => {
  it('an agent sends it back, edits and readies again: the first lines stay protected', () => {
    allowAgentReady(d, 'TST'); // DKT-60 FR-304
    const id = create();
    ownerReady(id);
    d.write(agent, (w, s) =>
      s.items.setStatus(w, { id, expected_version: version(id), status: 'planning' }),
    );
    expect(stored(id)?.lines).toEqual(LINES);
    agentEditFails(id, [LINES[0]!]);
    agentEdit(id, [...LINES, 'A fourth synthetic line']);
    readinessPass(d, id); // a check after the edit, so it is current
    d.write(agent, (w, s) =>
      s.items.setStatus(w, { id, expected_version: version(id), status: 'ready' }),
    );
    expect(stored(id)?.lines).toEqual([...LINES, 'A fourth synthetic line']);
    agentEditFails(id, LINES);
  });

  it('the owner moving it back clears them', () => {
    const id = create();
    ownerReady(id);
    d.write(OWNER, (w, s) =>
      s.items.ownerPatch(w, { id, expected_version: version(id), status: 'planning' }),
    );
    expect(stored(id)).toBeNull();
    agentEdit(id, [LINES[0]!]);
  });
});

describe("the owner's edits (FR-109; guardrails G2 test 10)", () => {
  it('are free and replace the snapshot', () => {
    const id = create();
    ownerReady(id);
    d.write(OWNER, (w, s) =>
      s.items.ownerPatch(w, {
        id,
        expected_version: version(id),
        acceptance: [LINES[0]!, 'An owner line'],
      }),
    );
    expect(lines(id)).toEqual([LINES[0], 'An owner line']);
    expect(stored(id)).toMatchObject({ lines: [LINES[0], 'An owner line'], by: 'owner' });
    agentEditFails(id, [LINES[0]!]);
  });

  it('undoing the edit puts the snapshot back', () => {
    const id = create();
    ownerReady(id);
    d.write(OWNER, (w, s) =>
      s.items.ownerPatch(w, { id, expected_version: version(id), acceptance: ['Only one'] }),
    );
    const { mutation_id } = d.row<{ mutation_id: string }>(
      "SELECT mutation_id FROM events WHERE item_id = ? AND type = 'item.updated' ORDER BY seq DESC LIMIT 1",
      id,
    );
    d.write(OWNER, (w, s) => s.undo.undo(w, { mutation_id }));
    expect(lines(id)).toEqual(LINES);
    expect(stored(id)?.lines).toEqual(LINES);
  });
});

describe('move_acceptance (FR-110; guardrails G2 test 7)', () => {
  const finishPartly = (id: string, text: string) => {
    const run = d.write(agent, (w, s) =>
      s.runs.claim(w, { id, agent_label: 'dkt-67-test' }),
    ).run_id;
    d.write({ ...agent, run_id: run }, (w, s) => s.items.setStatus(w, { id, status: 'progress' }));
    d.write({ ...agent, run_id: run }, (w, s) =>
      s.runs.finish(w, {
        run_id: run,
        result: 'finished',
        summary: 'Merged the export',
        exit: {
          outcome: 'partial',
          left: [{ text, why: 'Needs the scale fixture', needs: 'The perf ticket' }],
        },
      }),
    );
    return run;
  };
  const settled = (id: string, run: string) =>
    d.services.views.itemDetail(d.read(), { id }).item.runs.find((r) => r.run_id === run)?.exit
      ?.settled;

  it('moves line 2 and its snapshot to another ticket, records both and settles a partial exit as moved', () => {
    const from = create();
    const to = create('TST', ['The perf ticket line']);
    ownerReady(from);
    ownerReady(to);
    const run = finishPartly(from, LINES[1]!);
    const producer = d.agent('codex', { label: 'dkt-45-producer' });
    d.write(producer, (w, s) =>
      s.items.update(w, {
        id: from,
        expected_version: version(from),
        move_acceptance: { lines: [2], to },
      }),
    );
    expect(lines(from)).toEqual([LINES[0], LINES[2]]);
    expect(lines(to)).toEqual(['The perf ticket line', LINES[1]]);
    expect(stored(from)?.lines).toEqual([LINES[0], LINES[2]]);
    expect(stored(to)?.lines).toEqual(['The perf ticket line', LINES[1]]);
    const events = d.rows<{ item_id: string; summary: string; data: string }>(
      "SELECT item_id, summary, data FROM events WHERE type = 'item.updated' AND item_id IN (?, ?) ORDER BY seq",
      from,
      to,
    );
    expect(events.map((e) => e.item_id).sort()).toEqual([from, to].sort());
    const target = events.find((e) => e.item_id === to)!;
    expect(target.summary).toBe(
      `codex · dkt-45-producer moved 1 acceptance line from ${from} to ${to}`,
    );
    expect(JSON.parse(events.find((e) => e.item_id === from)!.data)).toMatchObject({
      changed: { acceptance: { old: LINES, new: [LINES[0], LINES[2]] } },
      moved_acceptance: { to, lines: [LINES[1]] },
    });
    expect(settled(from, run)).toMatchObject({ how: 'moved', by: 'codex · dkt-45-producer' });
    // The moved line is now protected on its new ticket, and no longer on the old one.
    agentEditFails(to, ['The perf ticket line']);
    agentEdit(from, [LINES[0]!, LINES[2]!]);
  });

  it('a line moved to a ticket with no snapshot starts one there', () => {
    const from = create();
    const to = create('TST', ['Unreadied line']);
    ownerReady(from);
    d.write(agent, (w, s) =>
      s.items.update(w, {
        id: from,
        expected_version: version(from),
        move_acceptance: { lines: [3], to },
      }),
    );
    expect(stored(to)).toMatchObject({ lines: [LINES[2]], by: 'claude · dkt-67-test' });
    agentEditFails(to, ['Unreadied line']);
  });

  it('refuses bad positions, the same ticket, another project, a closed ticket, and acceptance alongside', () => {
    const from = create();
    const other = create('OTH');
    const closed = create();
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(closed);
    const open = create();
    ownerReady(from);
    const move = (m: { lines: number[]; to: string }, extra = {}) =>
      d.fails(
        agent,
        (w, s) =>
          s.items.update(w, {
            id: from,
            expected_version: version(from),
            move_acceptance: m,
            ...extra,
          }),
        'validation',
      ).message;
    expect(move({ lines: [4], to: open })).toContain('There is no acceptance line 4');
    expect(move({ lines: [0], to: open })).toContain('There is no acceptance line 0');
    expect(move({ lines: [], to: open })).toContain('at least one line');
    expect(move({ lines: [1, 1], to: open })).toContain('listed twice');
    expect(move({ lines: [1], to: from })).toContain('another ticket');
    expect(move({ lines: [1], to: other })).toContain(`within TST`);
    expect(move({ lines: [1], to: closed })).toContain('is done');
    expect(move({ lines: [1], to: open }, { acceptance: LINES })).toContain('not both');
    expect(lines(from)).toEqual(LINES);
  });
});

describe('a split carries the moved lines’ snapshot (FR-110)', () => {
  it('the new ticket stores the moved lines; the original keeps the rest', () => {
    const id = create();
    ownerReady(id);
    const { item } = d.write(agent, (w, s) =>
      s.items.split(w, {
        id,
        expected_version: version(id),
        move: [3],
        relation: 'none',
        type: 'Implementation',
        title: 'Synthetic perf ticket',
      }),
    );
    expect(stored(item.id)).toMatchObject({ lines: [LINES[2]], by: 'owner' });
    expect(stored(id)?.lines).toEqual([LINES[0], LINES[1]]);
    agentEditFails(item.id, ['Something else']);
    agentEdit(id, [LINES[0]!, LINES[1]!]);
  });
});

describe('partial exits and the close refusal (FR-111)', () => {
  const finishPartly = (id: string, text: string) => {
    const run = d.write(agent, (w, s) =>
      s.runs.claim(w, { id, agent_label: 'dkt-67-test' }),
    ).run_id;
    d.write({ ...agent, run_id: run }, (w, s) => s.items.setStatus(w, { id, status: 'progress' }));
    d.write({ ...agent, run_id: run }, (w, s) =>
      s.runs.finish(w, {
        run_id: run,
        result: 'finished',
        summary: 'Merged the export',
        exit: { outcome: 'partial', left: [{ text, why: 'Out of scope', needs: 'Perf work' }] },
      }),
    );
    return run;
  };
  const producer = () => d.agent('codex', { label: 'dkt-45-producer' });

  it('a partial exit naming a stored line is not settled by a note alone', () => {
    const id = create();
    ownerReady(id);
    finishPartly(id, LINES[2]!);
    d.write(producer(), (w, s) => s.evidence.addNote(w, { id, text: 'Dropping the perf line.' }));
    const err = d.fails(
      producer(),
      (w, s) => s.items.setStatus(w, { id, status: 'done' }),
      'validation',
    );
    expect(err.details).toMatchObject({ reason: 'items_left' });
  });

  it('a note, then the move: the exit reads as settled by the move', () => {
    const id = create();
    const other = create();
    ownerReady(id);
    const run = finishPartly(id, LINES[2]!);
    d.write(producer(), (w, s) => s.evidence.addNote(w, { id, text: 'Belongs elsewhere.' }));
    d.write(producer(), (w, s) =>
      s.items.update(w, {
        id,
        expected_version: version(id),
        move_acceptance: { lines: [3], to: other },
      }),
    );
    const exit = d.services.views
      .itemDetail(d.read(), { id })
      .item.runs.find((r) => r.run_id === run)?.exit;
    expect(exit?.settled).toMatchObject({ how: 'moved' });
  });

  it('a partial exit naming a line that was never stored is still settled by a note', () => {
    const id = create();
    ownerReady(id);
    finishPartly(id, 'Tidy the synthetic logs');
    d.write(producer(), (w, s) =>
      s.evidence.addNote(w, { id, text: 'Logs are fine as they are.' }),
    );
    d.write(producer(), (w, s) => s.items.setStatus(w, { id, status: 'done' }));
  });

  it('the refusal and its ways forward never mention removal', () => {
    const id = create();
    ownerReady(id);
    finishPartly(id, LINES[2]!);
    const err = d.fails(
      producer(),
      (w, s) => s.items.setStatus(w, { id, status: 'done' }),
      'validation',
    );
    expect(err.message).not.toMatch(/remov|delet/i);
    expect(JSON.stringify(err.details)).not.toMatch(/remov|delet/i);
    expect(err.message).toContain('move_acceptance');
    expect(err.details?.ways_forward).toEqual(['move_acceptance', 'split', 'link', 'ask_owner']);
  });
});

it('the system actor is never refused (the write path, not an agent)', () => {
  const id = create();
  ownerReady(id);
  d.write(SYSTEM_ACTOR, (w, s) =>
    s.items.update(w, { id, expected_version: version(id), acceptance: [LINES[0]!] }),
  );
  expect(lines(id)).toEqual([LINES[0]]);
});
