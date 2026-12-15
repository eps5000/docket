import { afterEach, beforeEach, expect, it } from 'vitest';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { reviewWorkOf } from '../../src/domain/workflow/review-work.js';
import { lastBuildClose } from '../../src/domain/workflow/last-build-close.js';
import { reviewedBugClosedSincePacket } from '../../src/domain/packets.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { insertItem } from '../helpers.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { seedFreshGithubSource } from './fresh-github-source.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

type Owner = 'epic' | 'ticket';
type ReviewCase =
  'undecided' | 'approved' | 'stale-looking approval' | 'sent back' | 'moved' | 'old bare deferral';
type Row = {
  owner: Owner;
  kind: ReviewCase;
  laterBuild: boolean;
  afterReview: boolean;
  merged: boolean;
};

const EARLY = '2026-11-12T10:00:00.000Z';
const BUILD = '2026-11-13T10:00:00.000Z';
const APPROVAL = '2026-11-13T12:00:00.000Z';
const LATER_BUILD = '2026-11-14T11:00:00.000Z';
const CURRENT_APPROVAL = '2026-11-14T11:30:00.000Z';
let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'release' } });
});
afterEach(() => h.close());
const sql = () => h.server.runtime.db.sqlite;
const state = (id: string) =>
  evaluate(h.server.runtime.db, id, h.server.clock.now().toISOString(), {
    config: h.server.runtime.config,
  });

async function ownerPost(path: string, body: unknown) {
  const unlock = await h.server.app.request(ORIGIN + '/api/session/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  return h.server.app.request(ORIGIN + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie:
        'docket_owner=' +
        cookies.docket_owner!.value +
        '; docket_csrf=' +
        cookies.docket_csrf!.value,
      'x-docket-csrf': cookies.docket_csrf!.value,
    },
    body: JSON.stringify(body),
  });
}

function reconcile(id: string) {
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'table evidence', args: {} }, (w) => {
    const event_seq = w.event({
      type: 'note.added',
      summary: 'Table evidence arrived',
      item_id: id,
      project_key: 'RCP',
    });
    return applyTransitions(w, [id], { event_seq }, w.now, h.server.runtime.config);
  });
}

function decided(packet: string, hr: string, kind: 'approve' | 'changes' | 'defer', at: string) {
  sql()
    .prepare(
      'INSERT INTO packet_items (id, packet_id, hr_item_id, text_snapshot, created_at, updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run('pi_' + packet + '_' + hr, packet, hr, 'Review ' + hr, at, at);
  sql()
    .prepare(
      'INSERT INTO review_decisions (id,packet_id,hr_item_id,kind,decided_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    )
    .run('rd_' + hr, packet, hr, kind, at, at, at);
  sql()
    .prepare('UPDATE hr_items SET last_decision=? WHERE id=?')
    .run(JSON.stringify({ kind, round: packet.endsWith('_1') ? 1 : 2, at, result_ref: null }), hr);
}

function moved(id: string, hr: string, n: number) {
  const home = 'RCP-' + (90000 + n);
  const copy = 'hr_home_' + n;
  insertItem(h.server.runtime.db, { id: home, status: 'planning' });
  sql()
    .prepare(
      "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES (?,?,0,'Later review','declared','owner',?,?)",
    )
    .run(copy, home, APPROVAL, APPROVAL);
  sql().prepare('UPDATE hr_items SET follow_up_item_id=? WHERE id=?').run(home, hr);
  sql()
    .prepare(
      'INSERT INTO review_item_transfers (id,source_hr_item_id,source_item_id,destination_item_id,destination_hr_item_id,reason,moved_by,moved_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run('rtr_' + hr, hr, id, home, copy, 'Later work', 'owner', APPROVAL);
}

async function fixture(row: Row, n: number) {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: row.owner === 'epic' ? 'Epic' : 'Implementation',
        title: 'Review table ' + n,
        status: 'planning',
        outcome_md: 'Review the result.',
        acceptance: ['The result is checked.'],
        ...(row.owner === 'ticket' ? { shared: 'none' } : {}),
      }),
    ).structured.item as { id: string }
  ).id;
  if (row.owner === 'epic') {
    const child = 'RCP-' + (80000 + n);
    insertItem(h.server.runtime.db, { id: child, status: 'done' });
    sql()
      .prepare('UPDATE items SET epic_id=?, closed_at=? WHERE id=?')
      .run(id, row.laterBuild ? LATER_BUILD : BUILD, child);
    sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(id);
  }
  sql().prepare("UPDATE items SET status='progress' WHERE id=?").run(id);
  const runId = expectOk(await h.call('claim_lead', { id, agent_label: 'table-producer-' + n }))
    .structured.run_id as string;
  const a = 'hr_table_' + n + '_a';
  const b = 'hr_table_' + n + '_b';
  const aState =
    row.kind === 'approved' || row.kind === 'stale-looking approval'
      ? 'approved'
      : row.kind === 'moved' || row.kind === 'old bare deferral'
        ? 'deferred'
        : 'declared';
  const bMoved = ['undecided', 'approved', 'stale-looking approval', 'sent back'].includes(
    row.kind,
  );
  sql()
    .prepare(
      'INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES (?,?,0,?,?,?, ?,?),(?,?,1,?,?,?, ?,?)',
    )
    .run(
      a,
      id,
      'Try path A',
      aState,
      'producer',
      EARLY,
      EARLY,
      b,
      id,
      'Try path B',
      bMoved ? 'deferred' : 'approved',
      'producer',
      EARLY,
      EARLY,
    );
  const first = 'pkt_table_' + n + '_1';
  const second = 'pkt_table_' + n + '_2';
  const aAt = row.kind === 'stale-looking approval' ? EARLY : APPROVAL;
  sql()
    .prepare(
      "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at) VALUES (?,?,1,'table','producer','decided',?,?),(?,?,2,'table','producer','decided',?,?)",
    )
    .run(first, id, aAt, aAt, second, id, CURRENT_APPROVAL, CURRENT_APPROVAL);
  if (row.kind !== 'undecided') {
    const kind =
      row.kind === 'approved' || row.kind === 'stale-looking approval'
        ? 'approve'
        : row.kind === 'sent back'
          ? 'changes'
          : 'defer';
    decided(first, a, kind, aAt);
  }
  decided(second, b, bMoved ? 'defer' : 'approve', CURRENT_APPROVAL);
  if (row.kind === 'moved') moved(id, a, n * 2);
  if (bMoved) moved(id, b, n * 2 + 1);
  if (row.afterReview) {
    sql()
      .prepare(
        "INSERT INTO agent_checks (id,item_id,position,text,state,after_review,added_by,created_at,updated_at) VALUES (?,?,1,'After review journey','todo',1,'producer',?,?)",
      )
      .run('chk_after_' + n, id, APPROVAL, APPROVAL);
  }
  if (row.owner === 'ticket') {
    if (row.laterBuild)
      sql()
        .prepare(
          'INSERT INTO commits (id,item_id,sha,reported_by,reported_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        )
        .run(
          'commit_table_' + n,
          id,
          n.toString(16).padStart(40, '0'),
          'table-agent',
          LATER_BUILD,
          LATER_BUILD,
          LATER_BUILD,
        );
    sql()
      .prepare(
        "INSERT INTO agent_checks (id,item_id,position,text,state,evidence,after_review,added_by,created_at,updated_at) VALUES (?,?,0,'Build journey','pass','Fixture evidence',0,'producer',?,?)",
      )
      .run('chk_build_' + n, id, APPROVAL, APPROVAL);
    const pr = 'example/repo#' + (2000 + n);
    const prState = row.merged ? 'merged' : 'open';
    sql()
      .prepare(
        'INSERT INTO github_prs (id,repo,number,title,head_branch,state,ci,opened_at,merged_at,remote_updated_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        pr,
        'example/repo',
        2000 + n,
        'Table PR',
        'table',
        prState,
        'passed',
        APPROVAL,
        row.merged ? CURRENT_APPROVAL : null,
        CURRENT_APPROVAL,
        CURRENT_APPROVAL,
        CURRENT_APPROVAL,
      );
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES (?,?,?,'primary',?,?)",
      )
      .run('gpl_' + n, pr, id, CURRENT_APPROVAL, CURRENT_APPROVAL);
    return { id, runId, a, b, pr, check: row.afterReview ? 'chk_after_' + n : null };
  }
  return { id, runId, a, b, pr: null, check: row.afterReview ? 'chk_after_' + n : null };
}

it('uses real next actions across two review items, later Build, after-review checks and PR merge', async () => {
  seedFreshGithubSource(h.server.runtime.db, h.server.clock.now().toISOString());
  const kinds: ReviewCase[] = [
    'undecided',
    'approved',
    'stale-looking approval',
    'sent back',
    'moved',
    'old bare deferral',
  ];
  let n = 0;
  for (const owner of ['epic', 'ticket'] as const)
    for (const kind of kinds)
      for (const laterBuild of [false, true])
        for (const afterReview of [false, true])
          for (const merged of owner === 'ticket' ? [false, true] : [true]) {
            // A separately old approval without later Build is still possible: its packet
            // predates the last Build close. Ticket approvals remain decided in that case.
            const row: Row = { owner, kind, laterBuild, afterReview, merged };
            const f = await fixture(row, ++n);
            const work = reviewWorkOf(
              h.server.runtime.db,
              f.id,
              owner === 'epic' ? lastBuildClose(h.server.runtime.db, f.id) : null,
              { requiresBuild: owner === 'epic', packetOpen: false, packetOutdated: false },
            );
            expect(work.items, JSON.stringify(row)).toHaveLength(2);
            if (owner === 'ticket' && kind === 'stale-looking approval')
              expect(
                work.currentApprovals.map((item) => item.id),
                JSON.stringify(row),
              ).toContain(f.a);
            if (owner === 'epic' && kind === 'stale-looking approval')
              expect(
                work.eligible.map((item) => item.id),
                JSON.stringify(row),
              ).toContain(f.a);
            const next = state(f.id);
            const action = next.next_action ?? '';
            if (next.status === 'done') {
              reconcile(f.id);
              expect(
                state(f.id).status,
                JSON.stringify({ row, before: next, after: state(f.id) }),
              ).toBe('done');
              if (
                owner === 'ticket' &&
                kind === 'stale-looking approval' &&
                laterBuild &&
                merged &&
                !afterReview
              ) {
                expect(work.currentApprovals.map((item) => item.id)).toContain(f.a);
                expect(next.next_action ?? '').not.toMatch(/review packet|owner review/i);
              }
            } else if (/move the [0-9]+ deferred review/i.test(action)) {
              expect(next.next_owner, JSON.stringify(row)).toBe('owner');
              expect(
                (
                  await ownerPost('/api/deferred/' + f.a + '/follow-up', {
                    move: { reason: 'Later work', destination: { create_ticket: true } },
                  })
                ).status,
                JSON.stringify(row),
              ).toBe(200);
            } else if (
              /send a fresh review packet|send a review packet|replace out-of-date round/i.test(
                action,
              )
            ) {
              expect(next.next_owner, JSON.stringify(row)).toBe('producer');
              if (
                owner === 'epic' &&
                kind === 'stale-looking approval' &&
                laterBuild &&
                !afterReview
              ) {
                expect(action).toMatch(/fresh review packet/i);
                expect(work.eligible.map((item) => item.id)).toContain(f.a);
              }
              expectOk(
                await h.call('submit_packet', {
                  id: f.id,
                  run_id: f.runId,
                  hr_item_ids: work.eligible.map((item) => item.id),
                  estimate: '5 min',
                  built_from_commit: 'a'.repeat(40),
                  how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
                  checked: [],
                }),
              );
            } else if (/check|evidence/i.test(action) && f.check) {
              expectOk(
                await h.call('update_check', {
                  id: f.id,
                  run_id: f.runId,
                  check_id: f.check,
                  state: 'pass',
                  evidence: 'Review environment journey passed.',
                }),
              );
            } else if (owner === 'ticket' && !merged && /PR|merge/i.test(action)) {
              sql()
                .prepare("UPDATE github_prs SET state='merged', merged_at=? WHERE id=?")
                .run(h.server.clock.now().toISOString(), f.pr);
              reconcile(f.id);
              const after = state(f.id);
              if (work.eligible.length > 0) {
                expect(after.next_owner, JSON.stringify({ row, before: next, after })).toBe(
                  'producer',
                );
                expect(after.next_action, JSON.stringify(row)).toMatch(/packet/i);
                expectOk(
                  await h.call('submit_packet', {
                    id: f.id,
                    run_id: f.runId,
                    hr_item_ids: work.eligible.map((item) => item.id),
                    estimate: '5 min',
                    built_from_commit: 'a'.repeat(40),
                    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
                    checked: [],
                  }),
                );
              } else if (work.unplaced.length > 0) {
                expect(after.next_owner, JSON.stringify(row)).toBe('owner');
                expect(
                  (
                    await ownerPost('/api/deferred/' + f.a + '/follow-up', {
                      move: { reason: 'Later work', destination: { create_ticket: true } },
                    })
                  ).status,
                  JSON.stringify(row),
                ).toBe(200);
              } else if (f.check) {
                expectOk(
                  await h.call('update_check', {
                    id: f.id,
                    run_id: f.runId,
                    check_id: f.check,
                    state: 'pass',
                    evidence: 'Review environment journey passed.',
                  }),
                );
              } else {
                expect(after.status, JSON.stringify({ row, before: next, after })).toBe('done');
              }
            } else {
              throw new Error(
                'No executable next action for ' + JSON.stringify({ row, next, work }),
              );
            }
          }
  expect(n).toBe(72);
});

it('counts two old bare placements as one owner action and accepts each Move', async () => {
  const f = await fixture(
    {
      owner: 'epic',
      kind: 'old bare deferral',
      laterBuild: false,
      afterReview: false,
      merged: true,
    },
    1000,
  );
  sql()
    .prepare(
      "UPDATE hr_items SET state='deferred', follow_up_item_id=NULL, last_decision=? WHERE id=?",
    )
    .run(JSON.stringify({ kind: 'defer', round: 2, at: CURRENT_APPROVAL, result_ref: null }), f.b);
  sql().prepare("UPDATE review_decisions SET kind='defer' WHERE hr_item_id=?").run(f.b);
  expect(state(f.id).next_action).toMatch(/move the 2 deferred review items/i);
  for (const [hr, count] of [
    [f.a, 2],
    [f.b, 1],
  ] as const) {
    expect(state(f.id).next_action).toMatch(new RegExp('move the ' + count + ' deferred review'));
    expect(
      (
        await ownerPost('/api/deferred/' + hr + '/follow-up', {
          move: { reason: 'Later work', destination: { create_ticket: true } },
        })
      ).status,
    ).toBe(200);
  }
  reconcile(f.id);
  expect(state(f.id).status).toBe('done');
});

it('replaces an open epic packet after Build closes without asking the owner to withdraw it', async () => {
  const f = await fixture(
    {
      owner: 'epic',
      kind: 'undecided',
      laterBuild: false,
      afterReview: false,
      merged: true,
    },
    1001,
  );
  const packet = 'pkt_table_outdated';
  sql()
    .prepare(
      "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at) VALUES (?,?,3,'table','producer','open',?,?)",
    )
    .run(packet, f.id, CURRENT_APPROVAL, CURRENT_APPROVAL);
  sql().prepare("UPDATE hr_items SET state='ready' WHERE id=?").run(f.a);
  sql()
    .prepare(
      'INSERT INTO packet_items (id,packet_id,hr_item_id,text_snapshot,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run('pi_table_outdated', packet, f.a, 'Try path A', CURRENT_APPROVAL, CURRENT_APPROVAL);
  sql()
    .prepare('UPDATE items SET closed_at=? WHERE epic_id=? AND status=?')
    .run('2026-11-14T12:00:00.000Z', f.id, 'done');
  const next = state(f.id);
  const open = sql().prepare('SELECT * FROM packets WHERE id=?').get(packet) as NonNullable<
    Parameters<typeof reviewedBugClosedSincePacket>[2]
  >;
  expect(
    {
      close: lastBuildClose(h.server.runtime.db, f.id),
      packet: open.created_at,
      outdated: reviewedBugClosedSincePacket(h.server.runtime.db, f.id, open, 'progress'),
    },
    JSON.stringify(next),
  ).toMatchObject({ outdated: true });
  expect(next.next_owner, JSON.stringify(next)).toBe('producer');
  expect(next.next_action).toMatch(/replace out-of-date round 3/i);
  expectOk(
    await h.call('submit_packet', {
      id: f.id,
      run_id: f.runId,
      hr_item_ids: [f.a],
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  expect(sql().prepare('SELECT state FROM packets WHERE id=?').get(packet)).toEqual({
    state: 'withdrawn',
  });
});
