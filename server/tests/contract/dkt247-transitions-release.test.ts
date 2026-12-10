import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { legacyRelease } from '../release-helpers.js';
import { releaseGates } from '../../src/domain/release.js';
import * as transitions from '../../src/domain/workflow/transitions.js';
import {
  captureCutoverDisagreements,
  keepsCutoverStatus,
} from '../../src/domain/workflow/cutover.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'release' } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const sql = () => h.server.runtime.db.sqlite;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const state = (id: string) =>
  evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString(), {
    config: h.server.runtime.config,
  });

async function ownerApi() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (path: string, body?: unknown, method = 'POST') => {
    const response = await h.server.app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie,
        'x-docket-csrf': cookies.docket_csrf!.value,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

async function releaseFixture() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Release writer epic',
        status: 'planning',
        outcome_md: 'Release the completed build.',
        acceptance: ['The release is reviewed.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Release writer build',
        epic,
        status: 'planning',
        outcome_md: 'Build the feature.',
        acceptance: ['Feature works.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const runId = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  return { epic, ticket, runId };
}

const RELEASE_HEAD = 'a'.repeat(40);
const RESULTING_MAIN = 'b'.repeat(40);
function recordMergedReleaseHead(ticket: string) {
  const at = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      `INSERT INTO github_prs (id, repo, number, title, head_branch, state, head_sha, merged_sha,
        ci, opened_at, remote_updated_at, merged_at, created_at, updated_at)
       VALUES ('test/release#1', 'test/release', 1, 'Build release', 'feature/build', 'merged', ?, ?,
        'passed', ?, ?, ?, ?, ?)`,
    )
    .run(RELEASE_HEAD, RESULTING_MAIN, at, at, at, at, at);
  sql()
    .prepare(
      `INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at)
       VALUES ('test/release#1|ticket', 'test/release#1', ?, 'primary', ?, ?)`,
    )
    .run(ticket, at, at);
}

function trigger(id: string) {
  h.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'release fact arrived', args: {} },
    (w) => {
      const seq = w.event({
        type: 'note.added',
        summary: 'Release fact arrived',
        item_id: id,
        project_key: 'RCP',
      });
      return applyTransitions(w, [id], { event_seq: seq }, w.now, h.server.runtime.config);
    },
  );
}

describe('DKT-267 Release writer', () => {
  it('keeps a pre-cutover status disagreement on an ordinary later event', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Historical parent',
          status: 'planning',
          outcome_md: 'Keep the earlier planning.',
          acceptance: ['Planning stays visible.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const item = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Historical draft',
          epic,
          status: 'planning',
          outcome_md: 'Preserve the historical value.',
          acceptance: ['Stored status remains visible.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    sql().prepare("UPDATE items SET status = 'inbox' WHERE id = ?").run(item);
    expect(state(item).status).toBe('planning');
    sql().prepare("DELETE FROM workflow_meta WHERE key = 'cutover_disagreements_captured'").run();
    expect(
      captureCutoverDisagreements(
        h.server.runtime.db,
        h.server.runtime.config,
        h.server.runtime.clock().toISOString(),
      ),
    ).toBeGreaterThan(0);
    trigger(item);
    expect(status(item)).toBe('inbox');
    expect(state(item).flags.disagrees).toBe(true);
    sql().prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(item);
    expect(keepsCutoverStatus(h.server.runtime.db, item, 'planning')).toBe(false);
    sql().prepare("UPDATE items SET status = 'inbox' WHERE id = ?").run(item);
    expect(keepsCutoverStatus(h.server.runtime.db, item, 'inbox')).toBe(true);
    const importedLater = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          epic,
          title: 'Later imported work',
          status: 'planning',
          outcome_md: 'Added after cut-over.',
          acceptance: ['Tracked.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    expect(
      sql()
        .prepare('SELECT 1 FROM workflow_cutover_disagreements WHERE item_id = ?')
        .get(importedLater),
    ).toBeUndefined();
    sql().exec('SAVEPOINT cutover_project_delete');
    try {
      sql().prepare("DELETE FROM projects WHERE key = 'RCP'").run();
      expect(
        sql().prepare('SELECT 1 FROM workflow_cutover_disagreements WHERE item_id = ?').get(item),
      ).toBeUndefined();
    } finally {
      sql().exec('ROLLBACK TO cutover_project_delete; RELEASE cutover_project_delete');
    }
  });
  it('releases a pinned legacy disagreement to the engine and restores the pin and snapshot on undo', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Historical planning parent',
          status: 'planning',
          outcome_md: 'Plan the work.',
          acceptance: ['Planning is recorded.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const item = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Historical pinned ticket',
          epic,
          status: 'planning',
          outcome_md: 'Keep the historical value until released.',
          acceptance: ['Owner can hand it back to the engine.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    sql()
      .prepare(
        "UPDATE items SET status = 'inbox', status_pin = 'inbox', status_pin_at = ?, status_pin_by = 'owner' WHERE id = ?",
      )
      .run(h.server.runtime.clock().toISOString(), item);
    expect(state(item).status).toBe('planning');
    sql().prepare("DELETE FROM workflow_meta WHERE key = 'cutover_disagreements_captured'").run();
    captureCutoverDisagreements(
      h.server.runtime.db,
      h.server.runtime.config,
      h.server.runtime.clock().toISOString(),
    );
    expect(keepsCutoverStatus(h.server.runtime.db, item, 'inbox')).toBe(true);
    const owner = await ownerApi();
    const cleared = await owner(`/api/items/${item}/status-pin`, undefined, 'DELETE');
    expect(cleared.status).toBe(200);
    expect(status(item)).toBe('planning');
    expect(keepsCutoverStatus(h.server.runtime.db, item, 'inbox')).toBe(false);
    expect(sql().prepare('SELECT status_pin FROM items WHERE id = ?').get(item)).toEqual({
      status_pin: null,
    });
    const undone = await owner(`/api/mutations/${String(cleared.body.mutation_id)}/undo`, {});
    expect(undone.status).toBe(200);
    expect(status(item)).toBe('inbox');
    expect(sql().prepare('SELECT status_pin FROM items WHERE id = ?').get(item)).toEqual({
      status_pin: 'inbox',
    });
    expect(keepsCutoverStatus(h.server.runtime.db, item, 'inbox')).toBe(true);
    trigger(item);
    expect(status(item)).toBe('inbox');
  });
  it('keeps a sent packet out of owner review while a new bug remains', async () => {
    const { epic, runId } = await releaseFixture();
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk release'],
        run_id: runId,
      }),
    );
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    const bug = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Bug',
          title: 'Late release bug',
          epic,
          status: 'planning',
          outcome_md: 'Fix the bug.',
          acceptance: ['Fixed.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(bug);
    expect(state(epic).substatus).not.toBe('owner_review');
  });
  it('lets an epic reach Done while its postmortem remains pending', async () => {
    const { epic } = await releaseFixture();
    const gates = releaseGates(
      h.server.runtime.db,
      h.server.runtime.config,
      { id: epic, epic_id: null, type: 'Epic' },
      undefined,
      'done',
    );
    expect(gates.map((gate) => gate.gate)).not.toContain('postmortem_incomplete');
  });
  it('keeps the existing typed mid-flight epic-close refusal under definition writes', async () => {
    const { epic, ticket, runId } = await releaseFixture();
    const epicCreated = sql().prepare('SELECT created_at FROM items WHERE id = ?').get(epic) as {
      created_at: string;
    };
    sql()
      .prepare(
        'INSERT INTO workflow_event_summary (item_id, first_progress_at) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET first_progress_at = excluded.first_progress_at',
      )
      .run(ticket, epicCreated.created_at);
    const bug = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Bug',
          title: 'Late crash',
          epic,
          status: 'planning',
          outcome_md: 'Fix the crash.',
          acceptance: ['Crash is fixed.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    const story = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Story',
          title: 'Late behavior',
          epic,
          status: 'planning',
          outcome_md: 'Build the behavior.',
          acceptance: ['Behavior works.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    expect([status(bug), status(story)]).toEqual(['inbox', 'inbox']);
    const joinedAt = new Date(Date.parse(epicCreated.created_at) + 1000).toISOString();
    sql()
      .prepare(
        'UPDATE workflow_event_summary SET last_join_at = ?, last_join_epic_id = ? WHERE item_id IN (?, ?)',
      )
      .run(joinedAt, epic, bug, story);
    const refused = await h.call('set_status', {
      id: epic,
      status: 'done',
      run_id: runId,
    });
    expect(refused.isError).toBe(true);
    expect((refused.structuredContent as { code: string }).code).toBe('validation');
    const refusalText = (refused.content[0] as { text: string }).text;
    expect(refusalText).toContain(`Can't close epic ${epic}`);
    expect(refusalText).toContain(`${bug} (bug)`);
    expect(refusalText).toContain(`${story} (implementation)`);
  });
  it('keeps flag-off Release facts after a decided finding', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const { epic, runId } = await releaseFixture();
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    sql()
      .prepare(
        "INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at) VALUES (?, 'RCP', '{\"counts\":{},\"planning_misses\":[]}', '{}', '[]', 'producer', ?, ?)",
      )
      .run(epic, h.server.runtime.clock().toISOString(), h.server.runtime.clock().toISOString());
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    const owner = await ownerApi();
    const finding = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [
        { hr_item_id: review[0]!.id, kind: 'changes', into: 'bug', note: 'Fix review defect' },
      ],
    });
    expect(finding.status).toBe(200);
    const bug = (finding.body.created as { id: string }[])[0]!.id;
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(bug);
    const facts = computeFacts(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
    expect(facts.release_packet_sent).toBe(true);
    expect(facts.owner_bug_findings_open).toBe(false);
    expect(facts.owner_scope_findings_open).toBe(false);
  });

  it('reaches the legacy status writer only with Release writes disabled', async () => {
    const enabled = await releaseFixture();
    expectOk(
      await h.call('declare_human_review', {
        id: enabled.epic,
        items: ['Walk the release'],
        run_id: enabled.runId,
      }),
    );
    const writer = vi.spyOn(transitions, 'manualStatusMove');
    const packetArgs = (epic: string, runId: string) => ({
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    });
    expectOk(await h.call('submit_packet', packetArgs(enabled.epic, enabled.runId)));
    expect(writer).not.toHaveBeenCalled();

    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const disabled = await releaseFixture();
    expectOk(
      await h.call('declare_human_review', {
        id: disabled.epic,
        items: ['Walk the release'],
        run_id: disabled.runId,
      }),
    );
    sql()
      .prepare(
        "INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at) VALUES (?, 'RCP', '{\"counts\":{},\"planning_misses\":[]}', '{}', '[]', 'producer', ?, ?)",
      )
      .run(
        disabled.epic,
        h.server.runtime.clock().toISOString(),
        h.server.runtime.clock().toISOString(),
      );
    writer.mockClear();
    expectOk(await h.call('submit_packet', packetArgs(disabled.epic, disabled.runId)));
    expect(writer).toHaveBeenCalledWith(expect.anything(), disabled.epic, 'review');
  });

  it('keeps a legacy status event with the flag empty while cleanup remains pending', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const { epic, runId } = await releaseFixture();
    expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    );
    const args = {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    };
    expectOk(await h.call('submit_packet', args));
    sql()
      .prepare(
        "INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at) VALUES (?, 'RCP', '{\"counts\":{},\"planning_misses\":[]}', '{}', '[]', 'producer', ?, ?)",
      )
      .run(epic, h.server.runtime.clock().toISOString(), h.server.runtime.clock().toISOString());
    const owner = await ownerApi();
    expect((await owner(`/api/review/${epic}`, undefined, 'GET')).body.release_engine).toBe(false);
    const event = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({ status: { old: 'progress', new: 'review' } });
    expect(JSON.parse(event.data)).not.toHaveProperty('engine');
  });

  it('keeps a grandfathered Release ticket on its legacy completion path with release enabled', async () => {
    const { epic } = await releaseFixture();
    const release = legacyRelease(h.server.runtime.write, epic, { status: 'ready' });
    expect(state(release).phase).toBe('release');
    sql()
      .prepare(
        "INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at) VALUES (?, 'RCP', '{\"counts\":{},\"planning_misses\":[]}', '{}', '[]', 'producer', ?, ?)",
      )
      .run(epic, h.server.runtime.clock().toISOString(), h.server.runtime.clock().toISOString());
    expectOk(await h.call('declare_shared_changes', { id: release, none: true }));
    const releaseRun = expectOk(
      await h.call('claim_lead', { id: release, agent_label: 'release-producer' }),
    ).structured.run_id as string;
    expectOk(await h.call('set_status', { id: release, status: 'progress', run_id: releaseRun }));
    const closed = expectOk(
      await h.call('set_status', {
        id: release,
        status: 'done',
        run_id: releaseRun,
        changed_files: [],
        branch: 'feature/release',
      }),
    ).structured.item as { status: string };
    expect(closed.status).toBe('done');
    expect(status(epic)).toBe('done');
    const event = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(release) as { data: string };
    expect(JSON.parse(event.data)).not.toHaveProperty('engine');
  });

  it('enters release_checks only with a nonempty completed Build graph', async () => {
    const { epic, ticket } = await releaseFixture();
    expect(status(epic)).toBe('progress');
    expect(state(epic).substatus).toBe('release_checks');
    sql().prepare('DELETE FROM items WHERE id = ?').run(ticket);
    expect(state(epic).substatus).not.toBe('release_checks');
  });

  it.each([
    ['resulting main', `Main ${RESULTING_MAIN.slice(0, 12)}`, 'deployed version 0.4.1-dev.626'],
    ['merged PR head', `Commit ${RELEASE_HEAD}`, 'deployed version 0.4.1-dev.626'],
    ['image digest', `Main ${RESULTING_MAIN}`, `image digest sha256:${'c'.repeat(64)}`],
  ])(
    'closes an epic with no human review through recorded production smoke (%s)',
    async (_kind, revision, deployed) => {
      await h.close();
      h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
      const { epic, ticket, runId } = await releaseFixture();
      recordMergedReleaseHead(ticket);
      sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
      const checks = expectOk(
        await h.call('set_checks', {
          id: epic,
          run_id: runId,
          checks: [
            {
              text: 'Stage the release and record smoke results',
              state: 'pass',
              evidence: 'Dev smoke passed',
            },
            {
              text: 'Production smoke on the deployed release',
              state: 'pass',
              evidence: `${revision}; ${deployed}; smoke passed`,
            },
          ],
        }),
      ).structured.checks as { id: string; text: string }[];
      expect(checks).toHaveLength(2);
      expect(status(epic)).toBe('done');
      expect(state(epic)).toMatchObject({ status: 'done', substatus: 'postmortem_pending' });
      const event = sql()
        .prepare(
          "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
        )
        .get(epic) as { data: string };
      expect(JSON.parse(event.data)).toMatchObject({
        engine: true,
        status: { old: 'progress', new: 'done' },
      });
    },
  );

  it('points a no-review epic without production smoke at the missing release evidence', async () => {
    const { epic, runId } = await releaseFixture();
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [
          { text: 'Stage and smoke the release', state: 'pass', evidence: 'Dev smoke passed' },
        ],
      }),
    );
    expect(state(epic).substatus).toBe('release_checks');
    expect(state(epic).next_action).toContain('"Production smoke"');
    expect(state(epic).next_action).toContain('commit 2b7dd6b2; deployed version 0.4.1-dev.626');
    const packet = await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    });
    expect(packet.structuredContent).toMatchObject({
      code: 'validation',
      details: { reason: 'nothing_declared' },
    });
    const refusal = packet.content.find((part) => part.type === 'text')?.text;
    expect(refusal).toContain('"Production smoke"');
    expect(refusal).toContain('commit 2b7dd6b2; deployed version 0.4.1-dev.626');
    const manual = await h.call('set_status', { id: epic, status: 'done', run_id: runId });
    expect(manual.structuredContent).toMatchObject({ code: 'engine_owned' });
    expect(manual.content.find((part) => part.type === 'text')?.text).toContain(
      '"Production smoke"',
    );
    expect(manual.content.find((part) => part.type === 'text')?.text).toContain(
      'commit 2b7dd6b2; deployed version 0.4.1-dev.626',
    );
  });

  it('does not close a no-review epic with failed production smoke', async () => {
    const { epic, runId } = await releaseFixture();
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [
          {
            text: 'Record production digest and smoke results',
            state: 'fail',
            evidence: 'Smoke failed',
          },
        ],
      }),
    );
    expect(status(epic)).toBe('progress');
    expect(state(epic).status).not.toBe('done');
  });

  it('does not close with an unfinished release check beside passing production smoke', async () => {
    const { epic, ticket, runId } = await releaseFixture();
    recordMergedReleaseHead(ticket);
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [
          {
            text: 'Production smoke on the deployed release',
            state: 'pass',
            evidence: `Commit ${RELEASE_HEAD}; deployed version 0.4.1-dev.626; smoke passed`,
          },
          { text: 'Verify the integrated journey', state: 'todo' },
        ],
      }),
    );
    expect(status(epic)).toBe('progress');
    expect(state(epic).status).not.toBe('done');
  });

  it('does not treat a dev-only check mentioning production as production smoke', async () => {
    const { epic, ticket, runId } = await releaseFixture();
    recordMergedReleaseHead(ticket);
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [
          {
            text: 'Smoke on docket-dev before production',
            state: 'pass',
            evidence: `Main ${RESULTING_MAIN}; deployed version 0.4.1-dev.626; dev smoke passed`,
          },
        ],
      }),
    );
    expect(status(epic)).toBe('progress');
    expect(state(epic).status).not.toBe('done');
  });

  it.each([
    [`Main ${'c'.repeat(40)}; deployed version 0.4.1-dev.626; smoke passed`, 'unlinked commit'],
    [`Main ${RESULTING_MAIN}; smoke passed`, 'missing deployed version'],
  ])('does not close with %s (%s)', async (evidence) => {
    const { epic, ticket, runId } = await releaseFixture();
    recordMergedReleaseHead(ticket);
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [{ text: 'Production smoke on the deployed release', state: 'pass', evidence }],
      }),
    );
    expect(status(epic)).toBe('progress');
    expect(state(epic).status).not.toBe('done');
  });

  it('keeps a declared-review epic waiting for owner acceptance despite passing smoke checks', async () => {
    const { epic, runId } = await releaseFixture();
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Judge the release'],
        run_id: runId,
      }),
    );
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [
          {
            text: 'Record production digest and smoke results',
            state: 'pass',
            evidence: 'Smoke passed',
          },
        ],
      }),
    );
    expect([status(epic), state(epic).substatus]).toEqual(['progress', 'release_checks']);
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    expect([status(epic), state(epic).substatus]).toEqual(['review', 'owner_review']);
  });

  it('moves a packet to Review, and acceptance waits in promoting', async () => {
    const { epic, runId } = await releaseFixture();
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    const packet = expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    ).structured;
    expect(packet.packet_id).toEqual(expect.any(String));
    expect([status(epic), state(epic).substatus]).toEqual(['review', 'owner_review']);
    const owner = await ownerApi();
    expect((await owner(`/api/review/${epic}`, undefined, 'GET')).body.release_engine).toBe(true);
    const manual = await h.call('set_status', { id: epic, status: 'progress', run_id: runId });
    expect((manual.structuredContent as { code: string }).code).toBe('engine_owned');
    sql()
      .prepare(
        "INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at) VALUES (?, 'RCP', '{\"counts\":{},\"planning_misses\":[]}', '{}', '[]', 'producer', ?, ?)",
      )
      .run(epic, h.server.runtime.clock().toISOString(), h.server.runtime.clock().toISOString());
    const accepted = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body.outcome).toBe('progress');
    expect([status(epic), state(epic).substatus]).toEqual(['review', 'promoting']);
    const events = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC",
      )
      .all(epic) as { data: string }[];
    expect(JSON.parse(events[0]!.data)).toMatchObject({
      engine: true,
      status: { old: 'progress', new: 'review' },
    });
  });

  it('requires a new owner packet after an agent-filed Review Bug is fixed', async () => {
    const { epic, ticket, runId } = await releaseFixture();
    sql()
      .prepare('UPDATE workflow_event_summary SET first_progress_at = ? WHERE item_id = ?')
      .run(h.server.clock.now().toISOString(), ticket);
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    const owner = await ownerApi();
    expect(
      (
        await owner(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    expect(state(epic).substatus).toBe('promoting');

    h.server.clock.advance(1_000);
    const bug = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Bug',
          title: 'Agent found an unreviewed defect',
          epic,
          outcome_md: 'Repair the defect.',
          acceptance: ['Regression test: agent-review-bug.test.ts'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    expect(sql().prepare('SELECT from_review FROM items WHERE id = ?').get(bug)).toEqual({
      from_review: null,
    });
    expectOk(
      await h.call('set_checks', {
        id: bug,
        checks: [
          {
            text: 'Regression test: agent-review-bug.test.ts',
            state: 'pass',
            evidence: 'RED 1234567; GREEN 89abcde',
          },
        ],
      }),
    );
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(bug) as {
        version: number;
      }
    ).version;
    expectOk(
      await h.call('update_item', {
        id: bug,
        expected_version: version,
        midflight_reason: 'defect',
        midflight_note: 'Found after the accepted packet.',
      }),
    );
    sql()
      .prepare("UPDATE items SET status = 'done', closed_at = ? WHERE id = ?")
      .run(h.server.clock.now().toISOString(), bug);
    trigger(epic);
    expect(
      computeFacts(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      }).review_bug_closed_since_packet,
    ).toBe(true);
    expect(state(epic)).toMatchObject({
      status: 'progress',
      substatus: 'release_checks',
      next_action: expect.stringContaining('send the release packet'),
    });
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'b'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version retest.'],
        checked: [],
      }),
    );
    expect([status(epic), state(epic).substatus]).toEqual(['review', 'owner_review']);
    expect(
      sql().prepare('SELECT round, state FROM packets WHERE item_id = ? ORDER BY round').all(epic),
    ).toEqual([
      { round: 1, state: 'decided' },
      { round: 2, state: 'open' },
    ]);
    expect(sql().prepare('SELECT state FROM hr_items WHERE id = ?').get(review[0]!.id)).toEqual({
      state: 'ready',
    });
  });

  it('keeps bug findings in Review and requires a new packet after the bug is Done', async () => {
    const { epic, ticket, runId } = await releaseFixture();
    sql()
      .prepare('UPDATE workflow_event_summary SET first_progress_at = ? WHERE item_id = ?')
      .run(h.server.clock.now().toISOString(), ticket);
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    const owner = await ownerApi();
    h.server.clock.advance(1_000);
    const findings = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [
        {
          hr_item_id: review[0]!.id,
          kind: 'changes',
          into: 'bug',
          note: 'Fix a broken release journey',
        },
      ],
    });
    expect(findings.status).toBe(200);
    expect([status(epic), state(epic).substatus]).toEqual(['review', 'fixing_findings']);
    const bug = (findings.body.created as { id: string }[])[0]!.id;
    expect(sql().prepare('SELECT epic_id FROM items WHERE id = ?').get(bug)).toEqual({
      epic_id: epic,
    });
    expect(sql().prepare('SELECT midflight_reason FROM items WHERE id = ?').get(bug)).toEqual({
      midflight_reason: 'defect',
    });
    expect(status(bug)).toBe('planning');
    const bugVersion = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(bug) as { version: number }
    ).version;
    expectOk(
      await h.call('update_item', {
        id: bug,
        expected_version: bugVersion,
        outcome_md: 'Restore the broken release journey.',
        acceptance: [
          'The journey works after the fix.',
          'Regression test: release-journey.test.ts',
        ],
        // DKT-365: a review-finding Bug is shaped with its estimate.
        estimate: { build: 1, review: 0.5, land: 0.25 },
      }),
    );
    expectOk(await h.call('declare_shared_changes', { id: bug, none: true }));
    expectOk(
      await h.call('set_checks', {
        id: bug,
        checks: [{ text: 'Regression test: release-journey.test.ts' }],
      }),
    );
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      h.server.runtime.services.items.setStatus(w, { id: bug, status: 'ready' }),
    );
    expect(state(bug)).toMatchObject({
      status: 'ready',
      substatus: 'claimable',
      next_owner: 'implementer',
      flags: { disagrees: false },
    });
    expect(pageTicketFacts(h.server.runtime.db, [bug]).get(bug)?.facts.scope_passed).toBe(true);
    expect(
      sql().prepare('SELECT count(*) AS n FROM scope_results WHERE item_id = ?').get(bug),
    ).toEqual({ n: 0 });
    expect(
      sql().prepare('SELECT count(*) AS n FROM readiness_results WHERE item_id = ?').get(bug),
    ).toEqual({ n: 0 });
    expectOk(await h.call('claim_lead', { id: bug, agent_label: 'finding-fixer' }, h.b));
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(bug);
    trigger(epic);
    expect(
      computeFacts(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      }),
    ).toMatchObject({
      owner_bug_findings_open: false,
      owner_bug_findings_since_packet: true,
    });
    expect(state(epic)).toMatchObject({
      status: 'review',
      substatus: 'fixing_findings',
      next_owner: 'producer',
      next_action: expect.stringContaining('send a new packet'),
    });
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'b'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version retest.'],
        checked: [],
      }),
    );
    expect([status(epic), state(epic).substatus]).toEqual(['review', 'owner_review']);
    expect(
      computeFacts(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      }).owner_bug_findings_since_packet,
    ).toBe(false);
  });

  it('returns a new-scope finding to Build while its ticket is arranged', async () => {
    const { epic, runId } = await releaseFixture();
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    const owner = await ownerApi();
    const findings = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [
        {
          hr_item_id: review[0]!.id,
          kind: 'changes',
          into: 'checklist',
          note: 'Add the missing export journey',
        },
      ],
    });
    expect(findings.status).toBe(200);
    expect([status(epic), state(epic).substatus]).toEqual(['progress', 'building']);
    expect(findings.body.created).toMatchObject([{ kind: 'implementation' }]);
    const scopeTicket = (findings.body.created as { id: string }[])[0]!.id;
    const decided = await owner(`/api/review/${epic}`, undefined, 'GET');
    expect(
      (decided.body.packet as { items: { decision: { result_ref: string } }[] }).items[0]!.decision
        .result_ref,
    ).toBe(`→ implementation ticket ${scopeTicket}`);
    expect(
      sql().prepare('SELECT type, epic_id, status FROM items WHERE id = ?').get(scopeTicket),
    ).toEqual({ type: 'Implementation', epic_id: epic, status: 'inbox' });
    const premature = await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'b'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version retest.'],
      checked: [],
    });
    expect(premature.isError).toBe(true);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(scopeTicket);
    trigger(epic);
    expect([status(epic), state(epic).substatus]).toEqual(['progress', 'release_checks']);
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'b'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version retest.'],
        checked: [],
      }),
    );
    expect([status(epic), state(epic).substatus]).toEqual(['review', 'owner_review']);
  });

  it('keeps an owner status pin through a Release finding and resumes on clear', async () => {
    const { epic, runId } = await releaseFixture();
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    sql()
      .prepare(
        "UPDATE items SET status_pin = 'review', status_pin_at = ?, status_pin_by = 'owner' WHERE id = ?",
      )
      .run(h.server.runtime.clock().toISOString(), epic);
    const owner = await ownerApi();
    expect(
      (
        await owner(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [
            {
              hr_item_id: review[0]!.id,
              kind: 'changes',
              into: 'checklist',
              note: 'Build the missing export',
            },
          ],
        })
      ).status,
    ).toBe(200);
    expect(status(epic)).toBe('review');
    expect(state(epic)).toMatchObject({
      substatus: 'building',
      flags: { pinned: true, disagrees: true },
    });
    const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
    });
    const cookies = parseSetCookies(unlock);
    const cleared = await h.server.app.request(`${ORIGIN}/api/items/${epic}/status-pin`, {
      method: 'DELETE',
      headers: {
        cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
        'x-docket-csrf': cookies.docket_csrf!.value,
      },
    });
    expect(cleared.status).toBe(200);
    expect([status(epic), state(epic).substatus]).toEqual(['progress', 'building']);
  });

  it('reads only the latest indexed packet and indexed scope ticket', async () => {
    const plans = [
      'SELECT * FROM packets WHERE item_id = ? ORDER BY round DESC LIMIT 1',
      `SELECT 1 FROM review_decisions d JOIN items i ON i.id = d.result_ref
       WHERE d.packet_id = ? AND d.kind = 'changes' AND d."into" = 'checklist'
         AND i.epic_id = ? AND i.type = 'Implementation' LIMIT 1`,
      `SELECT i.id FROM review_decisions d JOIN items i ON i.id = d.result_ref
       WHERE d.packet_id = ? AND d.kind = 'changes' AND d."into" = 'checklist'
         AND i.type = 'Implementation'`,
    ].flatMap(
      (query) =>
        sql()
          .prepare(`EXPLAIN QUERY PLAN ${query}`)
          .all(
            ...(query.includes('i.epic_id')
              ? ['pkt-test', 'RCP-1']
              : query.includes('review_decisions')
                ? ['pkt-test']
                : ['RCP-1']),
          ) as {
          detail: string;
        }[],
    );
    expect(
      plans.some((plan) => /USING (?:COVERING )?INDEX packets_item_round/.test(plan.detail)),
    ).toBe(true);
    expect(plans.filter((plan) => /\bSCAN (?:items|events|i|e)\b/i.test(plan.detail))).toEqual([]);
  });

  it('serializes packet send against the last Build ticket Done on distinct connections', async () => {
    const { epic, ticket, runId } = await releaseFixture();
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    );
    const other = await startHarness({
      seed: false,
      dataDir: h.server.dataDir,
      autoClaimParent: false,
      env: { DOCKET_ENGINE_WRITES: 'release' },
    });
    try {
      expect(other.server.runtime.db.sqlite).not.toBe(sql());
      const ticketRun = expectOk(
        await other.call('claim_lead', { id: ticket, agent_label: 'builder' }),
      ).structured.run_id as string;
      expectOk(
        await other.call('set_status', { id: ticket, status: 'progress', run_id: ticketRun }),
      );
      expectOk(
        await other.call('set_checks', {
          id: ticket,
          checks: [{ text: 'Build verified', state: 'pass', evidence: 'Exact head checked' }],
          run_id: ticketRun,
        }),
      );
      expectOk(
        await other.call('link_artifact', {
          id: ticket,
          kind: 'pr',
          label: 'Merged PR',
          state: 'merged',
          url: 'https://github.com/example/repo/pull/267',
          run_id: ticketRun,
        }),
      );
      const [packet, done] = await Promise.all([
        h.call('submit_packet', {
          id: epic,
          run_id: runId,
          estimate: '5 min',
          built_from_commit: 'a'.repeat(40),
          how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
          checked: [],
        }),
        other.call('set_status', {
          id: ticket,
          status: 'done',
          run_id: ticketRun,
          branch: 'feature/build',
          changed_files: [],
        }),
      ]);
      expectOk(done);
      if (packet.isError) {
        expect((packet.structuredContent as { code: string }).code).toBe('release_gates');
        expect(status(epic)).toBe('progress');
        expectOk(
          await h.call('submit_packet', {
            id: epic,
            run_id: runId,
            estimate: '5 min',
            built_from_commit: 'a'.repeat(40),
            how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
            checked: [],
          }),
        );
      }
      expect([status(ticket), status(epic)]).toEqual(['done', 'review']);
      expect(
        sql().prepare('SELECT count(*) AS n FROM packets WHERE item_id = ?').get(epic),
      ).toEqual({ n: 1 });
    } finally {
      await other.close();
    }
  });

  it('serializes owner accept against a reopened finding reaching Done on distinct connections', async () => {
    const { epic, runId } = await releaseFixture();
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version first.'],
        checked: [],
      }),
    );
    const owner = await ownerApi();
    const first = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [
        { hr_item_id: review[0]!.id, kind: 'changes', into: 'bug', note: 'Fix the review defect' },
      ],
    });
    expect(first.status).toBe(200);
    const bug = (first.body.created as { id: string }[])[0]!.id;
    const other = await startHarness({
      seed: false,
      dataDir: h.server.dataDir,
      autoClaimParent: false,
      env: { DOCKET_ENGINE_WRITES: 'release' },
    });
    try {
      expect(other.server.runtime.db.sqlite).not.toBe(sql());
      sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(bug);
      trigger(epic);
      expectOk(
        await h.call('submit_packet', {
          id: epic,
          run_id: runId,
          estimate: '5 min',
          built_from_commit: 'b'.repeat(40),
          how: ['Verify target: docket-dev http://127.0.0.1:7421 version second.'],
          checked: [],
        }),
      );
      // A late correction can reopen the finding after the packet was sent.
      sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(bug);
      const [accepted] = await Promise.all([
        owner(`/api/review/${epic}/decisions`, {
          round: 2,
          verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
        }),
        Promise.resolve().then(() =>
          other.server.runtime.write.run(
            { actor: OWNER_ACTOR, operation: 'finding reached Done', args: {} },
            (w) => {
              w.update('items', bug, { status: 'done' });
              const seq = w.event({
                type: 'item.status_changed',
                summary: 'Finding reached Done',
                item_id: bug,
                project_key: 'RCP',
                data: { status: { old: 'progress', new: 'done' } },
              });
              applyTransitions(w, [epic], { event_seq: seq }, w.now, other.server.runtime.config);
            },
          ),
        ),
      ]);
      expect(accepted.status).toBe(200);
      expect([status(bug), status(epic), state(epic).substatus]).toEqual([
        'done',
        'review',
        'promoting',
      ]);
    } finally {
      await other.close();
    }
  });

  it('undoes a scope finding, its ticket, and the engine status transition together', async () => {
    const { epic, runId } = await releaseFixture();
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version first.'],
        checked: [],
      }),
    );
    const owner = await ownerApi();
    const finding = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [
        {
          hr_item_id: review[0]!.id,
          kind: 'changes',
          into: 'checklist',
          note: 'Add the export journey',
        },
      ],
    });
    expect(finding.status).toBe(200);
    const ticket = (finding.body.created as { id: string }[])[0]!.id;
    expect(status(epic)).toBe('progress');
    const undone = await owner(`/api/mutations/${String(finding.body.mutation_id)}/undo`, {});
    expect(undone.status).toBe(200);
    expect(sql().prepare('SELECT id FROM items WHERE id = ?').get(ticket)).toBeUndefined();
    expect([status(epic), state(epic).substatus]).toEqual(['review', 'owner_review']);
  });

  it('returns a withdrawn built-in packet to release_checks through the engine', async () => {
    const { epic, runId } = await releaseFixture();
    expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Walk the release'],
        run_id: runId,
      }),
    );
    const packet = expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version first.'],
        checked: [],
      }),
    ).structured;
    const owner = await ownerApi();
    const refreshed = await owner(`/api/review/${epic}/refresh`, { packet_id: packet.packet_id });
    expect(refreshed.status).toBe(200);
    expect([status(epic), state(epic).substatus]).toEqual(['progress', 'release_checks']);
    const event = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({
      engine: true,
      status: { old: 'review', new: 'progress' },
    });
  });
});
