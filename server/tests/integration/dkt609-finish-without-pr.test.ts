import { PROBLEM_KINDS } from '@docket/shared';
import {
  HANDLING_LIMIT_MS,
  PROBLEM_RESOLVERS,
  producerWakeProblem,
} from '../../src/domain/needs-you-routing.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startDomain, forceStatus, type Domain } from '../us1-helpers.js';
import { pageTicketFacts } from '../../src/domain/workflow/facts.js';

let d: Domain;
const id = 'RCP-16';
const branch = 'worker/rcp-16';
const now = () => d.clock.now().toISOString();
const worker = () => d.agent('worker', { label: 'builder' });
const status = () => d.row<{ status: string }>('SELECT status FROM items WHERE id=?', id).status;
const notices = () =>
  d.rows<{ reason: string }>(
    "SELECT reason FROM chat_wakes WHERE chat_id='ch_e_RCP-1' ORDER BY event_cursor",
  );

beforeEach(() => {
  d = startDomain({ env: { DOCKET_ENGINE_WRITES: 'build' } });
  d.sql.prepare("DELETE FROM links WHERE to_id=? AND type='blocks'").run(id);
  forceStatus(d, 'RCP-1', 'progress');
  forceStatus(d, id, 'ready');
  d.sql.prepare("UPDATE items SET type='Implementation',status_pin=NULL WHERE id=?").run(id);
  d.sql
    .prepare(
      "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
    )
    .run(now(), now());
  d.sql
    .prepare(
      "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_hosted','ch_e_RCP-1','[]','codex','done','sess-hosted')",
    )
    .run();
  d.write(d.agent('hosted'), (w, s) => s.runs.claim(w, { id: 'RCP-1', agent_label: 'producer' }));
});
afterEach(() => d.cleanup());

function claim() {
  const run_id = d.write(worker(), (w, s) =>
    s.runs.claim(w, {
      id,
      branch,
      agent_label: 'builder',
      workspace: { branch, path: '/work/ticket' },
    }),
  ).run_id;
  const actor = { ...worker(), run_id };
  d.services.runs.heartbeat(d.read(actor), {
    run_id,
    workspace: { dirty: false, head_sha: 'a'.repeat(40), pushed_sha: 'a'.repeat(40) },
  });
  expect(status()).toBe('progress');
  return actor;
}
function finish(actor: ReturnType<typeof claim>) {
  const end = () =>
    d.write(
      actor,
      (w, s) =>
        s.runs.finish(w, {
          run_id: actor.run_id,
          result: 'finished',
          summary: 'Checked the export',
        }),
      'finish-' + actor.run_id,
    );
  end();
  end();
}
function block() {
  d.sql
    .prepare(
      "INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at) VALUES ('lnk_609','RCP-12',?,'blocks','producer',?,?)",
    )
    .run(id, now(), now());
}
function unpushed(actor: ReturnType<typeof claim>) {
  d.write(actor, (w, s) =>
    s.evidence.reportCommit(w, {
      id,
      run_id: actor.run_id,
      branch,
      sha: 'b'.repeat(40),
      pushed: false,
    }),
  );
}

it.each(['Implementation', 'Bug'])(
  'returns a clean %s to Ready and sends one actionable notice on replay',
  (type) => {
    d.sql.prepare('UPDATE items SET type=? WHERE id=?').run(type, id);
    const actor = claim();
    d.write(actor, (w, s) =>
      s.checklist.setPlan(w, { id, mode: 'patch', steps: [{ text: 'Keep this step' }] }),
    );
    d.write(actor, (w, s) => s.evidence.addNote(w, { id, text: 'Keep this note' }));
    finish(actor);
    expect(notices()).toHaveLength(1);
    expect(notices()[0]!.reason).toContain('Checked the export');
    expect(notices()[0]!.reason).toMatch(/pull request/i);
    expect(notices()[0]!.reason).toMatch(/producer/i);
    expect(status()).toBe('ready');
    expect(pageTicketFacts(d.server.runtime.db, [id]).get(id)?.facts.work_in_progress).toBe(false);
    expect(
      d.row(
        "SELECT summary FROM events WHERE item_id=? AND type='note.added' ORDER BY seq DESC LIMIT 1",
        id,
      ),
    ).toMatchObject({ summary: expect.stringContaining('Keep this note') });
    expect(d.row('SELECT text FROM work_steps WHERE item_id=?', id)).toMatchObject({
      text: 'Keep this step',
    });
    expect(d.row('SELECT branches FROM items WHERE id=?', id)).toMatchObject({
      branches: expect.stringContaining(branch),
    });
    expect(claim().run_id).not.toBe(actor.run_id);
  },
);

it('waits on a recorded dependency before offering a restart', () => {
  const actor = claim();
  block();
  finish(actor);
  expect(notices()).toHaveLength(1);
  expect(notices()[0]!.reason).toContain('RCP-12');
  expect(notices()[0]!.reason).toMatch(/producer/i);
  expect(pageTicketFacts(d.server.runtime.db, [id]).get(id)?.facts.blocker_open).toBe(true);
});

it.each([false, true])('makes unpushed work a Problem even with a blocker (%s)', (blocked) => {
  const actor = claim();
  if (blocked) block();
  unpushed(actor);
  finish(actor);
  expect(status()).toBe('progress');
  expect(notices()).toHaveLength(1);
  expect.soft(notices()[0]!.reason).toMatch(/push/i);
  expect(notices()[0]!.reason).not.toContain('RCP-12');
  expect(notices()[0]!.reason).toMatch(/producer/i);
  expect(pageTicketFacts(d.server.runtime.db, [id]).get(id)?.problems).toBe(1);
});

it('allows two restarts and makes the next no-progress finish a Problem', () => {
  for (let n = 1; n <= 3; n++) {
    const actor = claim();
    finish(actor);
    expect(notices()).toHaveLength(n);
    expect.soft(status()).toBe(n < 3 ? 'ready' : 'progress');
  }
  expect(notices()[2]!.reason).toMatch(/restart/i);
  expect(pageTicketFacts(d.server.runtime.db, [id]).get(id)?.problems).toBe(1);
});

function recordOutput() {
  d.sql.prepare('DELETE FROM agent_checks WHERE item_id=?').run(id);
  d.sql
    .prepare(
      "INSERT INTO agent_checks (id,item_id,position,text,state,evidence,added_by,created_at,updated_at) VALUES ('chk_609',?,1,'Record findings','pass','Exports use UTF-8','builder',?,?)",
    )
    .run(id, now(), now());
}

it('closes a no-code Exploration with findings before evaluating lower-priority waits', () => {
  d.sql.prepare("UPDATE items SET type='Exploration' WHERE id=?").run(id);
  d.sql.prepare('DELETE FROM hr_items WHERE item_id=?').run(id);
  const actor = claim();
  block();
  d.services.runs.heartbeat(d.read(actor), { run_id: actor.run_id, workspace: { dirty: true } });
  recordOutput();
  finish(actor);
  expect(status()).toBe('done');
  expect(notices()).toHaveLength(1);
  expect(notices()[0]!.reason).not.toMatch(/push|restart|RCP-12/i);
});

it('sends a single digest note when the epic producer has no hosted chat', () => {
  d.sql.prepare("DELETE FROM chat_turns WHERE id='ct_hosted'").run();
  const actor = claim();
  finish(actor);
  expect(notices()).toHaveLength(0);
  const notes = d.services.digest.get(d.read(d.agent('hosted')), { project: 'RCP' }).producer_notes;
  expect(notes?.total).toBe(1);
  expect(notes?.rows[0]?.text).toContain('Checked the export');
  expect(notes?.rows[0]?.text).toMatch(/pull request/i);
});

it('does not close an Exploration whose acceptance requires a PR', () => {
  d.sql.prepare("UPDATE items SET type='Exploration' WHERE id=?").run(id);
  d.sql.prepare('DELETE FROM hr_items WHERE item_id=?').run(id);
  d.sql
    .prepare(
      "INSERT INTO acceptance_criteria (id,item_id,position,text,created_at,updated_at) VALUES ('acc_609',?,1,'Merge the pull request',?,?)",
    )
    .run(id, now(), now());
  const actor = claim();
  recordOutput();
  finish(actor);
  expect(status()).toBe('ready');
  expect(notices()).toHaveLength(1);
});

it('closes a Design with a recorded document and evidenced output', () => {
  d.sql.prepare("UPDATE items SET type='Design' WHERE id=?").run(id);
  d.sql.prepare('DELETE FROM hr_items WHERE item_id=?').run(id);
  const actor = claim();
  d.sql
    .prepare(
      "INSERT INTO documents (id,project_key,item_id,name,kind,created_at,updated_at) VALUES ('doc_609','RCP',?,'proposal.md','planning',?,?)",
    )
    .run(id, now(), now());
  recordOutput();
  finish(actor);
  expect(status()).toBe('done');
  expect(notices()).toHaveLength(1);
});

it('routes an exhausted restart budget to the producer without a second wake', () => {
  const kind = 'worker_restart_exhausted';
  expect(PROBLEM_KINDS).toContain(kind);
  expect(PROBLEM_RESOLVERS[kind][0]).toBe('producer');
  expect(PROBLEM_RESOLVERS[kind][1]).not.toMatch(/redispatch|return .*ready/i);
  expect(HANDLING_LIMIT_MS[kind]).toBe(4 * 60 * 60 * 1000);
  expect(
    producerWakeProblem({ kind, item_id: id } as Parameters<typeof producerWakeProblem>[0]),
  ).toBe(false);
});

it('publishes a finished lead at its restart ceiling only while the ticket is stalled', () => {
  const actor = claim();
  d.write(actor, (w) => {
    w.update('runs', actor.run_id, { state: 'finished', end_reason: 'finished' });
    w.event({
      type: 'run.ended',
      item_id: id,
      project_key: 'RCP',
      summary: 'The producer must review the work.',
      data: {
        is_lead: true,
        run_id: actor.run_id,
        ticket_ending: { disposition: 'problem', problem: 'worker_restart_exhausted', restarts: 2 },
      },
    });
  });
  const problems = () =>
    d.services.views
      .needsYou(d.read(), { scope: 'RCP' })
      .agent_problems?.filter((p) => p.kind === 'worker_restart_exhausted' && p.item_id === id) ??
    [];
  expect(problems()).toMatchObject([
    {
      run_id: actor.run_id,
      explanation: { who: 'agent', who_text: expect.stringMatching(/producer/i) },
    },
  ]);
  expect(d.row('SELECT state FROM runs WHERE id=?', actor.run_id)).toEqual({ state: 'finished' });
  forceStatus(d, id, 'ready');
  expect(problems()).toHaveLength(0);
});
