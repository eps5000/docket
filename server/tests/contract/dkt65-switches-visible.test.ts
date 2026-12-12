/**
 * DKT-65 (DKT-60 FR-101–FR-105; BUILD_SPEC §5.48): the Workflow switches are
 * visible everywhere, and a project working without Workflow notes is flagged.
 *
 * - `get_context` always prints the `rules:` line, at every budget, also when
 *   the notes are truncated; "none · owner-only defaults apply" without notes.
 * - `workflow_missing`: raised once a project with no non-empty notes has a
 *   ticket Ready or In progress (archived ones don't count), cleared by saving
 *   notes, and an acknowledgement holds until the notes are emptied again.
 * - `workflow_switch_unreadable` names the line it can't read.
 * - The digest gives agents a problems row and the owner a row naming the project.
 * - At startup, notes without a Switches block get one proposal adding it
 *   (producer, off, 4); a second start files none.
 */
import { DOCKET_DEFAULT_SWITCHES, parseSwitches, switchValues, type Problem } from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { readContext } from '../../src/domain/contracts.js';
import { SWITCHES_PROPOSED_BY, withSwitchesBlock } from '../../src/domain/switches-proposal.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startupHousekeeping } from '../../src/jobs/startup.js';
import { insertItem, insertProject } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const rt = () => h!.server.runtime;
const sql = () => rt().db.sqlite;
const read = () => readContext(rt().db, OWNER_ACTOR, rt().clock());

function saveNotes(project: string, content_md: string) {
  rt().write.run({ actor: OWNER_ACTOR, operation: 'test_notes', args: {} }, (w) =>
    saveWorkflowEdit(w, { project, content_md, note: null, author: 'owner', how: 'You saved' }),
  );
}

/** The owner's open problems of a kind in a project's Needs you (acknowledged ones left out). */
function open(kind: Problem['kind'], scope = 'RCP'): Problem[] {
  return rt()
    .services.views.needsYou(read(), { scope })
    .problems.filter((p) => p.kind === kind);
}

function acknowledge(problem_id: string) {
  rt().write.run({ actor: OWNER_ACTOR, operation: 'test_ack', args: {} }, (w) =>
    rt().services.problems.acknowledge(w, { problem_id }),
  );
}

const ctxOf = (structured: Record<string, unknown>) => structured.context as { rules?: string };

const switchesNotes = (lines: string[]) =>
  [
    '# Workflow',
    '',
    'Our rules.',
    '',
    '## Switches',
    ...lines,
    '',
    '## Branches',
    '- One per ticket.',
  ].join('\n');

describe('the rules: line in get_context (FR-103, FR-105)', () => {
  it('reads "none · owner-only defaults apply" without notes, at every budget', async () => {
    h = await startHarness();
    for (const budget of ['small', 'medium', 'large']) {
      const { structured, text } = expectOk(await h.call('get_context', { id: 'RCP-12', budget }));
      expect(ctxOf(structured).rules).toBe('none · owner-only defaults apply');
      expect(text.split('\n').slice(0, 4)).toContain('rules: none · owner-only defaults apply');
    }
  });

  it('names the switches and their source, also at budget small with truncated notes', async () => {
    h = await startHarness();
    const long = `${switchesNotes(['- Ready authority: owner', '- Solo mode: off', '- Epic run cap: 3'])}\n\n${'- A long rule the budget has to cut. '.repeat(240)}`;
    expect(long.length).toBeLessThanOrEqual(10_000);
    saveNotes('RCP', long);
    const { structured, text } = expectOk(
      await h.call('get_context', { id: 'RCP-12', budget: 'small' }),
    );
    expect(text).toContain('truncated');
    expect(ctxOf(structured).rules).toBe(
      'Workflow notes v1 · Ready by owner · solo off · epic run cap 3 · production updates agents (default)',
    );
    expect(text).toContain(
      'rules: Workflow notes v1 · Ready by owner · solo off · epic run cap 3 · production updates agents (default)',
    );
  });

  it('says when the notes have no block, or leave a switch out, or a line is unreadable', async () => {
    h = await startHarness();
    saveNotes('RCP', '# Rules\n\nBe kind.\n');
    const rules = async () =>
      ctxOf(expectOk(await h!.call('get_context', { id: 'RCP-12', budget: 'small' })).structured)
        .rules;
    expect(await rules()).toBe(
      'Workflow notes v1, no Switches block: Docket defaults · Ready by producer · solo off · epic run cap 4 · production updates agents',
    );
    saveNotes('RCP', switchesNotes(['- Ready authority: anyone', '- Solo mode: on']));
    expect(await rules()).toBe(
      'Workflow notes v2 · Ready by owner (line 6 unreadable) · solo on · epic run cap 4 (default) · production updates agents (default)',
    );
  });
});

describe('workflow_missing (FR-105)', () => {
  it('is raised once the project has Ready or In progress work, and cleared by saving notes', async () => {
    h = await startHarness();
    const [p] = open('workflow_missing');
    expect(p).toMatchObject({
      id: 'workflow_missing:RCP:v0',
      item_id: null,
      reason: 'RCP has no Workflow notes, so owner-only defaults apply',
    });
    expect(p!.explanation!.who).toBe('owner');
    expect(p!.explanation!.what).toContain('owner-only defaults apply');
    saveNotes('RCP', '# Rules\n');
    expect(open('workflow_missing')).toEqual([]);
  });

  it("isn't raised for a project with no live work, counting archived or Epic rows as none", async () => {
    h = await startHarness();
    insertProject(rt().db, 'NEW');
    expect(open('workflow_missing', 'NEW')).toEqual([]);
    insertItem(rt().db, { id: 'NEW-1', status: 'planning' });
    insertItem(rt().db, { id: 'NEW-2', status: 'ready' });
    sql()
      .prepare("UPDATE items SET archived_at = ? WHERE id = 'NEW-2'")
      .run('2026-11-01T00:00:00.000Z');
    insertItem(rt().db, { id: 'NEW-3', status: 'progress' });
    sql().prepare("UPDATE items SET type = 'Epic' WHERE id = 'NEW-3'").run();
    expect(open('workflow_missing', 'NEW')).toEqual([]);
    insertItem(rt().db, { id: 'NEW-4', status: 'progress' });
    expect(open('workflow_missing', 'NEW').map((p) => p.id)).toEqual(['workflow_missing:NEW:v0']);
  });

  it('an acknowledgement holds until the notes become empty again', async () => {
    h = await startHarness();
    acknowledge('workflow_missing:RCP:v0');
    expect(open('workflow_missing')).toEqual([]);
    saveNotes('RCP', '# Rules\n');
    saveNotes('RCP', '   \n');
    expect(open('workflow_missing').map((p) => p.id)).toEqual(['workflow_missing:RCP:v2']);
    acknowledge('workflow_missing:RCP:v2');
    expect(open('workflow_missing')).toEqual([]);
  });
});

describe('workflow_switch_unreadable (FR-101)', () => {
  it('names each line it cannot read, and clears when the line is fixed', async () => {
    h = await startHarness();
    saveNotes(
      'RCP',
      switchesNotes(['- Ready authority: anyone', '- Solo mode: off', '- Epic run cap: 99']),
    );
    const rows = open('workflow_switch_unreadable');
    expect(rows.map((p) => p.id)).toEqual([
      'workflow_switch_unreadable:RCP:v1:6',
      'workflow_switch_unreadable:RCP:v1:8',
    ]);
    expect(rows[0]!.reason).toBe(
      `Line 6 of RCP's Workflow notes, "- Ready authority: anyone", can't be read; only you move work to Ready`,
    );
    expect(rows[1]!.reason).toContain('the epic run cap is 4');
    saveNotes('RCP', switchesNotes(['- Ready authority: owner']));
    expect(open('workflow_switch_unreadable')).toEqual([]);
  });
});

describe('the digest (FR-105)', () => {
  it('gives agents a Workflow problem without inventing owner duty', async () => {
    h = await startHarness();
    const { structured, text } = expectOk(await h.call('get_digest', { project: 'RCP' }));
    const d = structured as {
      owner: { rows: { kind: string; item_id: string | null; text: string }[] };
      problems: { rows: { id: string; kind: string; item_id: string | null; fix: string }[] };
    };
    expect(d.owner.rows.some((r) => r.kind === 'workflow_missing')).toBe(false);
    expect(d.problems.rows).toContainEqual(
      expect.objectContaining({ id: 'workflow_missing:RCP:v0', kind: 'workflow_missing' }),
    );
    expect(text).toContain('workflow_missing');
    saveNotes('RCP', '# Rules\n');
    const after = expectOk(await h.call('get_digest', { project: 'RCP' })).structured as typeof d;
    expect(after.owner.rows.some((r) => r.kind === 'workflow_missing')).toBe(false);
    expect(after.problems.rows.some((r) => r.kind === 'workflow_missing')).toBe(false);
  });
});

describe('the startup Switches proposal (FR-102)', () => {
  const proposals = () =>
    sql()
      .prepare(
        `SELECT project_key, content, based_on_version_id, proposed_by, state FROM agent_file_proposals
         WHERE file_key = 'workflow' ORDER BY project_key`,
      )
      .all() as {
      project_key: string;
      content: string;
      based_on_version_id: string;
      proposed_by: string;
      state: string;
    }[];

  it('files one proposal adding the block (producer, off, 4) per project, and none on a second start', async () => {
    h = await startHarness();
    saveNotes('RCP', '# Workflow\n\nOur rules.\n\n## Branches\n- One per ticket.\n');
    saveNotes('DOC', switchesNotes(['- Ready authority: owner']));
    expect((await startupHousekeeping(rt())).switches).toEqual(['RCP']);
    const [p] = proposals();
    expect(p).toMatchObject({
      project_key: 'RCP',
      proposed_by: SWITCHES_PROPOSED_BY,
      state: 'pending',
    });
    const parsed = parseSwitches(p!.content);
    expect(parsed.block).toBe(true);
    expect(switchValues(parsed)).toEqual(DOCKET_DEFAULT_SWITCHES);
    expect(p!.content).toBe(
      '# Workflow\n\nOur rules.\n\n## Switches\n- Ready authority: producer\n- Solo mode: off\n- Epic run cap: 4\n- Production updates: agents\n\n## Branches\n- One per ticket.\n',
    );
    // The owner sees it like any proposal, based on the version it was made from.
    const listed = rt().services.agentProposals.list(read(), { project: 'RCP' }).proposals;
    expect(listed).toHaveLength(1);
    expect(listed[0]!.changed_since).toBe(false);

    expect((await startupHousekeeping(rt())).switches).toEqual([]);
    expect(proposals()).toHaveLength(1);
  });

  it('never files again once declined, and skips projects with no notes', async () => {
    h = await startHarness();
    saveNotes('RCP', '# Rules\n');
    await startupHousekeeping(rt());
    sql()
      .prepare(
        "UPDATE agent_file_proposals SET state = 'declined', decided_at = '2026-11-06T11:00:00.000Z'",
      )
      .run();
    expect((await startupHousekeeping(rt())).switches).toEqual([]);
    expect(proposals().map((p) => p.project_key)).toEqual(['RCP']);
  });

  it('adds the block at the end when the notes have no sections', () => {
    expect(withSwitchesBlock('Be kind.\n')).toBe(
      'Be kind.\n\n## Switches\n- Ready authority: producer\n- Solo mode: off\n- Epic run cap: 4\n- Production updates: agents\n',
    );
  });
});
