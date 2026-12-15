/**
 * DKT-151 R7 (DKT-154, FR-017, SC-005): at startup each open epic's untouched
 * generated Release placeholder is canceled and archived as Docket, with
 * Activity naming DKT-151, idempotently; any sign of shaping, work or review
 * keeps it, and it keeps gating its epic.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RELEASE_RETIRED_REASON, type Status } from '@docket/shared';
import { newId } from '../../src/domain/ids.js';
import {
  DOCKET_ACTOR,
  retireReleasePlaceholdersAtStart,
  untouchedPlaceholders,
} from '../../src/domain/release-migration.js';
import { epicReleaseState } from '../../src/domain/release.js';
import { legacyRelease } from '../release-helpers.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let logs: string[];

beforeEach(() => {
  d = startDomain({ seed: false, now: new Date('2026-12-01T08:00:00.000Z') });
  addProject(d, 'TST');
  logs = [];
});
afterEach(() => d.cleanup());

const planner = () => d.agent('claude', { label: 'planner' });
const epicIn = (status: Status = 'progress') => {
  const { id } = d.write(planner(), (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Epic',
      title: 'Synthetic epic',
      priority: 2,
      status: 'planning',
    }),
  );
  d.sql.prepare('UPDATE items SET status = ? WHERE id = ?').run(status, id);
  return id;
};
/** An open epic with a generated placeholder and its generated accept item. */
const placeholder = (epicStatus: Status = 'progress', status: Status = 'inbox') => {
  const epic = epicIn(epicStatus);
  return { epic, release: legacyRelease(d.server.runtime.write, epic, { status, accept: true }) };
};
const retire = () =>
  retireReleasePlaceholdersAtStart(d.server.runtime.write, d.server.runtime.config, (l) =>
    logs.push(l),
  );
const row = (id: string) =>
  d.row<{ status: Status; archived: number }>(
    'SELECT status, archived_at IS NOT NULL AS archived FROM items WHERE id = ?',
    id,
  );
const t = () => d.clock.now().toISOString();
const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const OWNER = { kind: 'owner', client: null, label: null, session_id: null, run_id: null } as const;
/** A fixture row through the write path, which fills its ID, times and version. */
const insert = (table: string, values: Record<string, unknown>) =>
  d.server.runtime.write.run({ actor: DOCKET_ACTOR, operation: 'test', args: {} }, (w) => {
    w.insert(table as never, { id: newId(PREFIX[table] as never), ...values } as never);
    w.event({
      type: 'item.updated',
      summary: `Fixture ${table}`,
      item_id: (values.item_id ?? values.from_id) as string,
      project_key: 'TST',
      data: {},
    });
  });
const PREFIX: Record<string, string> = {
  work_steps: 'wst',
  agent_checks: 'chk',
  hr_items: 'hr',
  acceptance_criteria: 'acc',
  links: 'lnk',
};

describe('retiring untouched Release placeholders (R7)', () => {
  it('cancels and archives one in Inbox or Planning, as Docket, naming DKT-151; once', () => {
    const inbox = placeholder();
    const planning = placeholder('ready', 'planning');
    expect(retire()).toEqual([
      { id: inbox.release, epic: inbox.epic },
      { id: planning.release, epic: planning.epic },
    ]);
    for (const { epic, release } of [inbox, planning]) {
      expect(row(release)).toEqual({ status: 'canceled', archived: 1 });
      const event = d.row<{ summary: string; label: string; data: string }>(
        "SELECT summary, label, data FROM events WHERE item_id = ? AND type = 'item.status_changed'",
        release,
      );
      expect(event.summary).toContain(
        `Docket retired ${release}, the untouched generated Release of ${epic}`,
      );
      expect(event.summary).toContain(RELEASE_RETIRED_REASON);
      expect(event.label).toBe('Docket');
      expect(JSON.parse(event.data)).toMatchObject({
        reason: 'Release moved to the epic (DKT-151)',
      });
      // Its epic now releases on itself.
      const epicRow = d.row<{ id: string; type: 'Epic'; status: Status }>(
        'SELECT id, type, status FROM items WHERE id = ?',
        epic,
      );
      expect(epicReleaseState(d.server.runtime.db, d.server.runtime.config, epicRow)?.on).toBe(
        'epic',
      );
    }
    expect(logs).toEqual([
      `Retired 2 untouched Release placeholders (${RELEASE_RETIRED_REASON}): ${inbox.release}, ${planning.release}.`,
    ]);
    // A second start finds nothing and writes nothing.
    const events = d.row<{ n: number }>('SELECT count(*) AS n FROM events').n;
    expect(retire()).toEqual([]);
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM events').n).toBe(events);
  });

  it('keeps every Release that was shaped, worked or reviewed, and those of closed epics', () => {
    const kept: Record<string, string> = {};
    const keep = (
      why: string,
      touch: (release: string, epic: string) => void,
      epicStatus?: Status,
    ) => {
      const { epic, release } = placeholder(epicStatus);
      touch(release, epic);
      kept[why] = release;
    };
    keep('led', (r) => {
      // Claimed, then moved back by hand: the run remains.
      d.sql
        .prepare("UPDATE items SET status = 'ready', shared_none_at = ? WHERE id = ?")
        .run(t(), r);
      d.write(planner(), (w, s) => s.runs.claim(w, { id: r, agent_label: 'releaser' }));
      d.sql.prepare("UPDATE items SET status = 'inbox' WHERE id = ?").run(r);
    });
    keep('steps', (r) =>
      insert('work_steps', {
        item_id: r,
        plan_version_no: 1,
        position: 1,
        text: 'Smoke',
        added_by: 'w',
      }),
    );
    keep('checks', (r) =>
      insert('agent_checks', { item_id: r, position: 1, text: 'Journeys', added_by: 'w' }),
    );
    keep('own review item', (r) =>
      insert('hr_items', { item_id: r, position: 2, text: 'Walk the journey', added_by: 'owner' }),
    );
    keep('accept decided', (r) =>
      d.sql.prepare("UPDATE hr_items SET state = 'deferred' WHERE item_id = ?").run(r),
    );
    keep('acceptance', (r) =>
      insert('acceptance_criteria', { item_id: r, position: 1, text: 'Users can pay' }),
    );
    keep('outcome', (r) =>
      d.sql.prepare("UPDATE items SET outcome_md = 'Ship it' WHERE id = ?").run(r),
    );
    keep('linked', (r) =>
      insert('links', { from_id: r, to_id: epicIn('ready'), type: 'blocks', created_by: 'owner' }),
    );
    // Review of PR #423: the old ambiguous migration's Needs shaping mark, and any edit
    // to the title or description, keep it.
    keep('needs shaping', (r) =>
      d.sql
        .prepare('UPDATE items SET shaping = ? WHERE id = ?')
        .run(JSON.stringify({ asked_by: 'agent', by: 'Docket', at: t(), note: 'Choose' }), r),
    );
    keep('title edited by the owner', (r) =>
      d.write(OWNER, (w, s) =>
        s.items.ownerPatch(w, { id: r, expected_version: version(r), title: 'Ship it' }),
      ),
    );
    keep('description edited by an agent', (r) =>
      d.write(planner(), (w, s) =>
        s.items.update(w, {
          id: r,
          expected_version: version(r),
          description_md: 'Owns the smoke run.',
        }),
      ),
    );
    keep('not generated', (r) =>
      d.sql.prepare('UPDATE items SET type_info = NULL WHERE id = ?').run(r),
    );
    keep('ready', (r) => d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(r));
    keep('epic done', () => {}, 'done');
    keep('epic canceled', () => {}, 'canceled');
    expect(retire()).toEqual([]);
    for (const [why, id] of Object.entries(kept)) {
      expect({ why, ...row(id) }).toEqual({ why, status: row(id).status, archived: 0 });
      expect(row(id).status, why).not.toBe('canceled');
    }
    expect(untouchedPlaceholders(d.server.runtime.db)).toEqual([]);
  });
});
