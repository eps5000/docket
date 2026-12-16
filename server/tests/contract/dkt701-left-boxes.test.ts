/**
 * DKT-701: the owner's line for each cloud box left behind, and "This box is gone". Every line is
 * made from Docket's own record (no runner answer is read) and said in the page's own words.
 * Fake provider only, made-up credentials.
 */
import { boxName } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { API_ROUTES } from '@docket/shared';
// @ts-expect-error The host runner is intentionally shipped as JavaScript.
import * as core from '../../../tools/docket-chats/lib/workers/box-state.mjs';
import { boxProviders } from '../../src/domain/provider-health.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, ORIGIN, type TestServer } from '../integration/harness.js';

const CAPABILITY = 'host_test_capability_1234567890123456';
const MINUTE = 60_000;
const OTHER = 'zzzzzzzz';
/** The decision core's notices (box-state.mjs), which the runner puts first in its reason. */
const NOTICES = {
  kept: 'Box kept: work may not be on origin',
  cant_delete: 'Box cannot be deleted after one hour',
  cant_list: 'Box listing unreadable for more than one hour',
  record_unknown: 'Box record not understood; box and slot kept',
};
let s: TestServer;
let n = 0;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const later = (minutes: number) => {
  s.clock.current = new Date(s.clock.now().getTime() + minutes * MINUTE);
};
const instance = () => s.runtime.secrets.instanceId();
const leases = new Map<string, string>();

type Left = {
  dispatch_id: string;
  item_id: string;
  state: string;
  provider: string | null;
  box_name: string;
};
type Line = {
  ticket: string;
  work: string;
  why: string;
  cost: string;
  todo: string;
  canClear: boolean;
};
type Words = { leftBoxLine(box: Left): Line };
const words = async () =>
  (await import(
    new URL('../../../web/src/routes/agents/leftBoxes.ts', import.meta.url).href
  )) as Words;

async function host(path: string, body?: object, lease?: string, boxes = true) {
  const response = await s.request(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'x-docket-host-capability': CAPABILITY,
      ...(boxes ? { 'x-docket-runner-boxes': 'yes' } : {}),
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify({ idempotency_key: `h-${++n}`, ...body }) } : {}),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
async function csrf() {
  const page = await s.request('/api/needs-you', { headers: { origin: ORIGIN } });
  const cookie = page.headers.get('set-cookie') ?? '';
  return { origin: ORIGIN, cookie, 'x-docket-csrf': /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '' };
}
/** The owner's "This box is gone", as the page sends it. */
async function gone(id: string, withCsrf = true) {
  const response = await s.request(`/api/dispatches/${id}/box-gone`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(withCsrf ? await csrf() : { origin: ORIGIN }),
    },
    body: JSON.stringify({ idempotency_key: `owner-${++n}` }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
async function workers() {
  const response = await s.request('/api/workers?project=RCP');
  expect(response.status, await response.clone().text()).toBe(200);
  return API_ROUTES['workers.list'].response.schema.parse(await response.json()) as {
    left_boxes?: Left[];
    machines: { id: string; used_slots?: number; left_slots?: number }[];
  };
}
/** What the page says for each box left behind, by ticket. */
async function lines() {
  const { leftBoxLine } = await words();
  return Object.fromEntries(
    ((await workers()).left_boxes ?? []).map((box) => {
      const line = leftBoxLine(box);
      // A local date and time, as everywhere in Workers.
      return [
        box.item_id,
        { ...line, why: line.why.replace(/[A-Z][a-z]{2} \d{1,2} \d\d:\d\d/g, '{time}') },
      ];
    }),
  );
}
const usedSlots = async () => (await workers()).machines.find((m) => m.id === 'wm_box')?.used_slots;
const plannerUsed = () => boxProviders(s.runtime.db, now()).get('wm_box')!.used;
const row = (id: string) =>
  sql().prepare('SELECT * FROM dispatches WHERE id = ?').get(id) as Record<string, unknown>;

/** A worker on a box: claimed and its box created through the runner's routes, on its branch. */
async function boxWorker(k: number, fields: { branch?: string | null } = {}) {
  const item = `RCP-${k}`;
  const id = `dp_${k}`;
  insertItem(s.runtime.db, { id: item, title: `Ticket ${k}`, status: 'progress' });
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = ?").run(item);
  const branch = fields.branch === undefined ? `eps5000/rcp-${k}-work` : fields.branch;
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,created_at,updated_at)
       VALUES (?,?,'codex',?,1,'open',?,'report',?,?,?)`,
    )
    .run(
      `run_${k}`,
      item,
      `rcp-${k}`,
      now(),
      branch ? JSON.stringify({ branch }) : null,
      now(),
      now(),
    );
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,run_id,created_at)
       VALUES (?,'RCP',?,'implementer','wm_box','codex','queued','Ready','docket',?,?)`,
    )
    .run(id, item, `run_${k}`, now());
  const claim = await host(`/agent/dispatches/${id}/claim`, { runner_id: 'runner' });
  expect(claim.status, JSON.stringify(claim.body)).toBe(200);
  const lease = claim.body.lease_token as string;
  leases.set(id, lease);
  const created = await host(
    '/agent/boxes/events',
    {
      dispatch_id: id,
      lease_token: lease,
      box_name: boxName(id, instance()),
      provider: 'fake',
      event: 'created',
    },
    lease,
  );
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  await host(`/agent/dispatches/${id}/state`, { state: 'working' }, lease);
  return id;
}
async function park(id: string, reason?: string) {
  const parked = await host(
    `/agent/dispatches/${id}/state`,
    { state: 'parked', ...(reason ? { reason } : {}) },
    leases.get(id),
  );
  expect(parked.status, JSON.stringify(parked.body)).toBe(200);
  sql()
    .prepare("UPDATE runs SET state = 'parked', parked_at = ? WHERE id = ?")
    .run(now(), row(id).run_id);
}
/** Its worker ended (the runner's end) or was lost (supervision), as Docket records them. */
function end(id: string, state: 'ended' | 'lost', outcome: string | null = 'ended') {
  sql()
    .prepare('UPDATE dispatches SET state = ?, end_outcome = ?, ended_at = ? WHERE id = ?')
    .run(state, state === 'lost' ? null : outcome, now(), id);
}
const sweepDeleted = (id: string) =>
  host('/agent/boxes/deleted', {
    dispatch_id: id,
    box_name: boxName(id, instance()),
    provider: 'fake',
  });
const finding = (id: string, value: string) =>
  host('/agent/boxes/findings', {
    dispatch_id: id,
    box_name: boxName(id, instance()),
    provider: 'fake',
    finding: value,
  });

beforeEach(() => {
  leases.clear();
  s = createTestServer({ env: { DOCKET_RUN_ADMISSION: '4', DOCKET_HOST_RECEIPT_KEY: CAPABILITY } });
  s.clock.current = new Date('2026-12-16T10:00:00.000Z');
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', title: 'Weekly planner', status: 'progress' });
  sql().prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-1'").run();
  sql().prepare("UPDATE worker_settings SET started_by = 'docket' WHERE project_key = 'RCP'").run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,hourly_price_usd,weekly_cap_usd) VALUES ('wm_box','Boxes','box',?,4,0,0.24,20)",
    )
    .run(
      JSON.stringify({ provider: 'fake', create: ['f'], reach: ['f'], list: ['f'], delete: ['f'] }),
    );
  sql().prepare(`INSERT INTO settings VALUES ('worker_runner_boxes', '{"on":true}', '', '')`).run();
});
afterEach(async () => s.cleanup());

describe('DKT-701 the line for each box left behind', () => {
  it("shows a box whose worker ended or was lost, from Docket's own record, with no runner", async () => {
    const ended = await boxWorker(2);
    const lost = await boxWorker(3);
    const working = await boxWorker(4);
    end(ended, 'ended');
    end(lost, 'lost');
    // Nothing the runner says is read: it hasn't sent a heartbeat at all.
    const shown = await lines();
    expect(Object.keys(shown).sort()).toEqual(['RCP-2', 'RCP-3']);
    expect(shown['RCP-2']).toEqual({
      ticket: 'RCP-2',
      work: 'branch eps5000/rcp-2-work',
      why: `Its worker ended at {time}. The box isn't reported deleted.`,
      cost: 'It may still cost money: $0.24 an hour.',
      todo: "The runner deletes it once its work is on origin. If it can't reach Boxes any more, delete the box there, then press This box is gone.",
      canClear: true,
    });
    expect(shown['RCP-3']).toMatchObject({
      why: `Its worker was lost at {time}. The box isn't reported deleted.`,
      canClear: true,
    });
    expect(row(working).state).toBe('working');
  });

  it("shows a parked worker's box after 15 minutes, never before, and has no button for it", async () => {
    const id = await boxWorker(2);
    await park(id);
    later(14);
    expect(await lines()).toEqual({});
    later(1);
    expect((await lines())['RCP-2']).toEqual({
      ticket: 'RCP-2',
      work: 'branch eps5000/rcp-2-work',
      why: `Its worker parked at {time}. The box isn't reported deleted.`,
      cost: 'It may still cost money: $0.24 an hour.',
      todo: 'It clears when the worker carries on and its runner deletes the box: message the worker to wake it. Or delete the box at Boxes once its work is on branch eps5000/rcp-2-work; the runner then sees it gone.',
      canClear: false,
    });
  });

  it("shows a parked worker's box at once for each notice of the runner, with its why and what to do", async () => {
    const cases = {
      kept: {
        why: 'The runner kept it: its work may not be on origin.',
        todo: 'Message the worker to push its work to branch eps5000/rcp-2-work; the runner then deletes the box. Or save the work yourself, then delete the box at Boxes; the runner sees it gone.',
      },
      cant_delete: {
        why: 'Deleting it has failed for an hour.',
        todo: 'Delete the box at Boxes; the runner sees it gone at its next listing.',
      },
      cant_list: {
        why: "The runner can't list Boxes for more than an hour.",
        todo: "Check that Boxes works from this PC: until the runner can list it again, it can't delete the box or see it gone.",
      },
      record_unknown: {
        why: "The runner can't read its record of the box, so it keeps the box and its slot.",
        todo: 'Update the docket-chats runner on this PC so that it can read the record; until then the box and its slot stay.',
      },
    } as const;
    for (const [notice, said] of Object.entries(cases)) {
      const id = await boxWorker(2);
      await park(id, `${NOTICES[notice as keyof typeof NOTICES]}; worker parked its run`);
      expect((await lines())['RCP-2'], notice).toMatchObject({
        why: `Its worker parked at {time}. ${said.why}`,
        todo: said.todo,
        canClear: false,
      });
      sql().prepare("DELETE FROM dispatches WHERE id = 'dp_2'").run();
      sql().prepare("DELETE FROM worker_boxes WHERE dispatch_id = 'dp_2'").run();
      sql().prepare("DELETE FROM resource_register WHERE dispatch_id = 'dp_2'").run();
      sql().prepare("DELETE FROM runs WHERE id = 'run_2'").run();
      sql().prepare("DELETE FROM items WHERE id = 'RCP-2'").run();
    }
  });

  it("knows the runner's notice texts", async () => {
    const server = (await import('../../src/domain/left-boxes.js')) as { BOX_NOTICES?: object };
    expect((core as { NOTICE_TEXT?: object }).NOTICE_TEXT).toMatchObject(NOTICES);
    expect(server.BOX_NOTICES).toEqual(NOTICES);
  });

  it('says what each finding of the sweep means and what to do', async () => {
    const cases = {
      work_not_on_origin: {
        why: "The runner kept it: its work isn't all on origin.",
        todo: "Save its work to branch eps5000/rcp-2-work, then delete the box at Boxes. The runner sees it gone at its next sweep; if it can't list Boxes any more, press This box is gone.",
      },
      work_unreadable: {
        why: "The runner kept it: it couldn't read its work.",
        todo: "Save its work to branch eps5000/rcp-2-work, then delete the box at Boxes. The runner sees it gone at its next sweep; if it can't list Boxes any more, press This box is gone.",
      },
      delete_failed: {
        why: 'Deleting it has failed for an hour.',
        todo: "Delete the box at Boxes. The runner sees it gone at its next sweep; if it can't list Boxes any more, press This box is gone.",
      },
    };
    const id = await boxWorker(2);
    end(id, 'ended');
    for (const [value, said] of Object.entries(cases)) {
      expect((await finding(id, value)).status).toBe(200);
      expect((await lines())['RCP-2'], value).toMatchObject({
        why: `Its worker ended at {time}. ${said.why}`,
        todo: said.todo,
        canClear: true,
      });
    }
  });

  it('names a box without a price, and a worker without a known branch', async () => {
    sql()
      .prepare('UPDATE worker_machines SET hourly_price_usd = NULL, weekly_cap_usd = NULL')
      .run();
    const id = await boxWorker(2, { branch: null });
    end(id, 'ended');
    expect((await lines())['RCP-2']).toMatchObject({
      work: 'no known branch',
      cost: 'It may still cost money (no hourly price is set).',
    });
  });

  it("shows nothing for a box that is reported deleted, for a working worker, or for another Docket's box", async () => {
    const deleted = await boxWorker(2);
    const working = await boxWorker(3);
    const theirs = await boxWorker(4);
    expect(
      (
        await host(
          '/agent/boxes/events',
          {
            dispatch_id: deleted,
            lease_token: leases.get(deleted),
            box_name: boxName(deleted, instance()),
            provider: 'fake',
            event: 'deleted',
          },
          leases.get(deleted),
        )
      ).status,
    ).toBe(200);
    end(deleted, 'ended');
    // docket-dev restored from production's backup holds production's rows, with its names.
    sql()
      .prepare('UPDATE dispatches SET box_name = ? WHERE id = ?')
      .run(boxName(theirs, OTHER), theirs);
    end(theirs, 'ended');
    expect(row(working).state).toBe('working');
    expect(await lines()).toEqual({});
  });
});

describe('DKT-701 the line clears once the box is gone', () => {
  it("clears with the runner's report or the sweep's, with the slot, in the strip and the planner", async () => {
    const leased = await boxWorker(2);
    const swept = await boxWorker(3);
    end(leased, 'lost');
    end(swept, 'ended');
    expect(Object.keys(await lines()).sort()).toEqual(['RCP-2', 'RCP-3']);
    // The strip counts the slots that the planner counts.
    expect([await usedSlots(), plannerUsed()]).toEqual([2, 2]);
    const report = await host(
      '/agent/boxes/events',
      {
        dispatch_id: leased,
        lease_token: leases.get(leased),
        box_name: boxName(leased, instance()),
        provider: 'fake',
        event: 'deleted',
      },
      leases.get(leased),
    );
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect((await sweepDeleted(swept)).status).toBe(200);
    expect(await lines()).toEqual({});
    expect([await usedSlots(), plannerUsed()]).toEqual([0, 0]);
  });

  it('"This box is gone" clears the line, the slot, its cost and its register entry together', async () => {
    const id = await boxWorker(2);
    end(id, 'ended');
    await finding(id, 'work_unreadable');
    later(30);
    expect([await usedSlots(), plannerUsed()]).toEqual([1, 1]);
    const answer = await gone(id);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body).toMatchObject({ dispatch_id: id, box_state: 'deleted' });
    expect(await lines()).toEqual({});
    expect([await usedSlots(), plannerUsed()]).toEqual([0, 0]);
    expect(row(id)).toMatchObject({ box_state: 'deleted', box_finding: null, box_hours: 0.5 });
    expect(row(id).cost_usd).toBeCloseTo(0.12);
    expect(
      sql()
        .prepare("SELECT state FROM resource_register WHERE dispatch_id = ? AND kind = 'box'")
        .pluck()
        .all(id),
    ).toEqual(['released']);
    expect(
      sql().prepare('SELECT ended_at FROM worker_boxes WHERE dispatch_id = ?').pluck().get(id),
    ).toBe(now());
    // Again: the same answer, nothing changes.
    const again = await gone(id);
    expect([again.status, row(id).box_hours]).toEqual([200, 0.5]);
  });

  it("clears a lost worker's box the same way", async () => {
    const id = await boxWorker(2);
    end(id, 'lost');
    expect(Object.keys(await lines())).toEqual(['RCP-2']);
    expect([await usedSlots(), plannerUsed()]).toEqual([1, 1]);
    const answer = await gone(id);
    expect([answer.status, answer.body]).toEqual([
      200,
      expect.objectContaining({ dispatch_id: id, box_state: 'deleted' }),
    ]);
    expect(await lines()).toEqual({});
    expect([await usedSlots(), plannerUsed()]).toEqual([0, 0]);
  });

  it("is refused while the dispatch still works, for another Docket's box, and without the owner's CSRF", async () => {
    const parked = await boxWorker(2);
    const working = await boxWorker(3);
    const theirs = await boxWorker(4);
    const ended = await boxWorker(5);
    await park(parked, `${NOTICES.kept}; worker parked its run`);
    sql()
      .prepare('UPDATE dispatches SET box_name = ? WHERE id = ?')
      .run(boxName(theirs, OTHER), theirs);
    end(theirs, 'ended');
    end(ended, 'ended');
    for (const id of [parked, working]) {
      const refused = await gone(id);
      expect([refused.status, JSON.stringify(refused.body)], id).toEqual([
        409,
        expect.stringContaining(`${row(id).item_id}'s worker still holds this box`),
      ]);
    }
    const other = await gone(theirs);
    expect([other.status, JSON.stringify(other.body)]).toEqual([
      409,
      expect.stringContaining('This box belongs to another Docket'),
    ]);
    expect((await gone(ended, false)).status).toBe(403);
    for (const id of [parked, working, theirs, ended])
      expect(row(id).box_state, id).toBe('created');
    expect(Object.keys(await lines()).sort()).toEqual(['RCP-2', 'RCP-5']);
    // A worker that never had a box: nothing to clear.
    sql()
      .prepare('UPDATE dispatches SET box_name = NULL, box_state = NULL WHERE id = ?')
      .run(ended);
    const none = await gone(ended);
    expect([none.status, JSON.stringify(none.body)]).toEqual([
      409,
      expect.stringContaining("RCP-5's worker has no cloud box to clear"),
    ]);
  });

  it('answers again for a box already reported deleted, also while its worker is parked', async () => {
    const id = await boxWorker(2);
    const deleted = await host(
      '/agent/boxes/events',
      {
        dispatch_id: id,
        lease_token: leases.get(id),
        box_name: boxName(id, instance()),
        provider: 'fake',
        event: 'deleted',
      },
      leases.get(id),
    );
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    await park(id);
    later(30);
    const hours = row(id).box_hours;
    const answer = await gone(id);
    expect([answer.status, answer.body]).toEqual([
      200,
      expect.objectContaining({ dispatch_id: id, box_state: 'deleted' }),
    ]);
    expect(row(id)).toMatchObject({ box_state: 'deleted', box_hours: hours });
  });
});

describe('DKT-701 the strip tells running boxes from boxes left behind', () => {
  it('counts both in used_slots, and those left behind again in left_slots', async () => {
    const strip = async () => {
      const box = (await workers()).machines.find((m) => m.id === 'wm_box')!;
      return [box.used_slots, box.left_slots];
    };
    const ended = await boxWorker(2);
    end(ended, 'ended');
    // A provider with only a box left behind: no box of it runs work.
    expect(await strip()).toEqual([1, 1]);
    // And one with a running box beside it.
    const running = await boxWorker(3);
    expect(await strip()).toEqual([2, 1]);
    expect((await gone(ended)).status).toBe(200);
    expect(await strip()).toEqual([1, 0]);
    end(running, 'lost');
    expect(await strip()).toEqual([1, 1]);
    // A parked worker's kept box counts as left behind once its line shows: at once with a
    // notice, else 15 minutes after it parked.
    const kept = await boxWorker(4);
    const quiet = await boxWorker(5);
    await park(kept, `${NOTICES.kept}; worker parked its run`);
    await park(quiet);
    expect(await strip()).toEqual([3, 2]);
    later(15);
    expect(await strip()).toEqual([3, 3]);
  });
});

describe('DKT-701 only a runner that says it runs boxes gets one (G39)', () => {
  it('an older runner is offered its other work and never the box', async () => {
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,slots,sort,state) VALUES ('wm_pc','This PC','local',2,1,'ready')",
      )
      .run();
    for (const [k, machine] of [
      [2, 'wm_box'],
      [3, 'wm_pc'],
    ] as const) {
      insertItem(s.runtime.db, { id: `RCP-${k}`, status: 'ready' });
      sql()
        .prepare(
          `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at)
           VALUES (?,'RCP',?,'implementer',?,'codex','queued','Ready','docket',?)`,
        )
        .run(`dp_${k}`, `RCP-${k}`, machine, now());
    }
    const older = await host('/agent/dispatches/wait', undefined, undefined, false);
    expect((older.body.dispatch as { id: string } | null)?.id).toBe('dp_3');
    const refused = await host(
      '/agent/dispatches/dp_2/claim',
      { runner_id: 'old' },
      undefined,
      false,
    );
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([
      409,
      expect.stringContaining('Cloud boxes are not switched on yet'),
    ]);
    expect(
      (await host('/agent/dispatches/dp_3/claim', { runner_id: 'old' }, undefined, false)).status,
    ).toBe(200);
    const newer = await host('/agent/dispatches/wait');
    expect((newer.body.dispatch as { id: string } | null)?.id).toBe('dp_2');
  });
});
