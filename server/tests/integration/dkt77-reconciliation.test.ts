/**
 * DKT-77 (DKT-60 FR-204–FR-206, FR-210; DKT-56 onboarding modes §3.2–§3.4):
 * the reconciliation ticket's shape from `template:reconciliation`, the
 * Transition section, the `workflow_transition_stale` Problem, and the
 * one-time startup step for live projects whose notes aren't based on a
 * Docket default.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reconciliationTicket } from '../../src/domain/default-notices.js';
import {
  createReconciliationTicket,
  parseReconciliationTemplate,
  reconcileExistingProjects,
  transitionTicket,
  withTransition,
} from '../../src/domain/reconciliation.js';
import { DOCKET_ACTOR } from '../../src/domain/release-migration.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startupHousekeeping } from '../../src/jobs/startup.js';
import { DEFAULT_BUNDLED_ROOT, syncBundledFiles } from '../../src/jobs/bundled.js';
import { addProject, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

const read = (name: string) =>
  readFileSync(join(DEFAULT_BUNDLED_ROOT, 'docs/templates', name), 'utf8');
const TEMPLATE = read('RECONCILIATION.md');
const STARTER = read('WORKFLOW-starter.md');
/** A short notes text based on the default, with room for the Transition section. */
const BASED = '# Workflow (Docket default 1.0)\n\n## Switches\n\n- Ready authority: producer\n';
const OWN_NOTES = '# Gameflow workflow 4.3\n\n## Moving work to Ready\n\nThe producer readies.\n';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'GF');
  addProject(d, 'DKT');
  addProject(d, 'RCP');
  syncBundledFiles(d.server.runtime);
});
afterEach(() => d.cleanup());

const saveNotes = (key: string, content_md: string, expected_version = 0) =>
  d.write(OWNER_ACTOR, (w, s) =>
    s.agentFiles.putWorkflow(w, { key, content_md, expected_version }),
  );
const reconciliations = (project: string) =>
  d.rows<{ id: string; status: string; source: string }>(
    `SELECT i.id, i.status, json_extract(e.data, '$.reconciliation') AS source
       FROM events e JOIN items i ON i.id = e.item_id
      WHERE e.type = 'item.created' AND i.project_key = ? AND json_extract(e.data, '$.reconciliation') IS NOT NULL`,
    project,
  );
const runStartup = () => startupHousekeeping(d.server.runtime);

describe('the template', () => {
  it('reads each section of the shipped template into a field', () => {
    const t = parseReconciliationTemplate(TEMPLATE);
    expect(t.title).toBe("Reconcile <Project>'s existing workflow with Docket's default");
    expect(t.outcome).toMatch(/^The owner has decided, item by item/);
    expect(t.description).toContain('<inventory>');
    expect(t.description).toContain('Source: onboarding <session id>');
    expect(t.acceptance).toHaveLength(5);
    expect(t.acceptance[0]).toMatch(/^Every workflow input found at onboarding/);
    expect(t.checks).toHaveLength(3);
    expect(t.checks[1]).toMatch(/^Coverage pass by a read-only verifier/);
    expect(t.human_review).toEqual(['Decide each proposal in `reconciliation.md`.']);
    expect(t.document).toMatch(/^# Reconciliation: <Project>\n/);
    expect(t.document).toContain('### R-01');
    expect(t.document).not.toContain('````');
  });
});

describe('the ticket (FR-204)', () => {
  it('is a standalone priority-1 Design in Planning, made by Docket, with its checks, review and document', () => {
    const id = d.write(OWNER_ACTOR, (w, s) =>
      createReconciliationTicket(w, s, {
        project: 'GF',
        name: 'Gameflow',
        inputs: [
          { path: '.specify/memory/constitution.md', kind: 'constitution', version: '5.0.0' },
          { path: 'docs/WORKFLOW.md', kind: 'workflow document' },
        ],
        source: 'onboarding',
        source_line: 'onboarding onb_1',
      }),
    )!;
    const item = d.row<Record<string, unknown>>('SELECT * FROM items WHERE id = ?', id);
    expect(item).toMatchObject({
      type: 'Design',
      title: "Reconcile Gameflow's existing workflow with Docket's default",
      status: 'planning',
      priority: 1,
      epic_id: null,
    });
    expect(item.outcome_md).toMatch(/Gameflow's existing workflow material moves into/);
    expect(item.description_md).toContain(
      '- `.specify/memory/constitution.md` · constitution · 5.0.0\n- `docs/WORKFLOW.md` · workflow document',
    );
    expect(item.description_md).toContain(
      '**Compared against:** Workflow notes Docket default 1.0, constitution starter 1.0.0.',
    );
    expect(item.description_md).toContain('Source: onboarding onb_1');
    expect(item.description_md).not.toMatch(/<(Project|inventory|session id)>/);
    expect(
      d.rows('SELECT text FROM acceptance_criteria WHERE item_id = ? ORDER BY position', id),
    ).toHaveLength(5);
    expect(
      d.rows<{ state: string; added_by: string }>(
        'SELECT state, added_by FROM agent_checks WHERE item_id = ?',
        id,
      ),
    ).toEqual(Array(3).fill({ state: 'todo', added_by: 'docket' }));
    expect(d.rows('SELECT text, added_by FROM hr_items WHERE item_id = ?', id)).toEqual([
      { text: 'Decide each proposal in `reconciliation.md`.', added_by: 'docket' },
    ]);
    expect(d.rows('SELECT name, kind FROM documents WHERE item_id = ?', id)).toEqual([
      { name: 'reconciliation.md', kind: 'planning' },
    ]);
    expect(
      d.row<{ actor_kind: string; label: string }>(
        "SELECT actor_kind, label FROM events WHERE type = 'item.created' AND item_id = ?",
        id,
      ),
    ).toEqual({ actor_kind: 'system', label: 'Docket' });
    expect(reconciliations('GF')).toEqual([{ id, status: 'planning', source: 'onboarding' }]);
    // DKT-75 finds it by its type_info marker, not only by its title.
    expect(
      d.row<{ type_info: string; version: number }>(
        'SELECT type_info, version FROM items WHERE id = ?',
        id,
      ),
    ).toEqual({
      type_info: '{"kind":"reconciliation"}',
      version: 1,
    });
    d.sql.prepare("UPDATE items SET title = 'Renamed by the owner' WHERE id = ?").run(id);
    expect(reconciliationTicket(d.server.runtime.db, 'GF')).toBe(id);
  });
});

describe('the Transition section (FR-206)', () => {
  it('is appended naming the ticket and its paths, replaces one already there, and fits the notes', () => {
    const once = withTransition(BASED, 'GF-140', ['.specify/memory/constitution.md'])!;
    expect(once).toMatch(
      /\n## Transition \(remove when GF-140 is decided\)\n\nThis project is moving onto Docket's default\. Its existing material is listed on GF-140: `\.specify\/memory\/constitution\.md`\./,
    );
    expect(transitionTicket(once)).toBe('GF-140');
    const again = withTransition(once, 'GF-141', ['docs/WORKFLOW.md'])!;
    expect(again.match(/## Transition/g)).toHaveLength(1);
    expect(transitionTicket(again)).toBe('GF-141');
    const many = Array.from({ length: 20 }, (_, i) => `docs/p${i}.md`);
    expect(withTransition(BASED, 'GF-140', many)).toContain('and 12 more.');
    // Nearly full notes get the compact form; full ones get none.
    const compact = withTransition('x'.repeat(9_700), 'GF-140', many)!;
    expect(compact.length).toBeLessThanOrEqual(10_000);
    expect(
      compact.endsWith(
        '\n## Transition (remove when GF-140 is decided)\n\nUntil GF-140 is decided, where a document it lists gives a different rule, follow that document (owner protections still apply) and add the conflict to GF-140.\n',
      ),
    ).toBe(true);
    expect(withTransition('x'.repeat(9_900), 'GF-140', many)).toBeNull();
  });

  it('raises workflow_transition_stale when the ticket it names is Done, and only then', () => {
    const id = d.write(DOCKET_ACTOR, (w, s) =>
      createReconciliationTicket(w, s, {
        project: 'RCP',
        name: 'Recipes',
        inputs: [],
        source: 'onboarding',
        source_line: 'onboarding onb_1',
      }),
    )!;
    saveNotes('RCP', withTransition(BASED, id, ['CONSTITUTION.md'])!);
    const stale = () =>
      d.services.views
        .needsYou(d.read(OWNER_ACTOR), { scope: 'all' })
        .problems.filter((p) => p.kind === 'workflow_transition_stale');
    expect(stale()).toEqual([]);
    forceStatus(d, id, 'done');
    expect(stale()).toEqual([
      expect.objectContaining({
        id: `workflow_transition_stale:RCP:v1:${id}`,
        item_id: null,
        related: [id],
        reason: `RCP's Workflow notes still have the Transition section, but ${id} is Done`,
        explanation: expect.objectContaining({ who: 'owner' }),
      }),
    ]);
    // Removing the section clears it.
    saveNotes('RCP', STARTER, 1);
    expect(stale()).toEqual([]);
  });
});

describe('the one-time startup step (FR-205, FR-210)', () => {
  it("gives a project whose notes aren't based on a default one ticket in Planning, at the top of Needs you", async () => {
    saveNotes('GF', OWN_NOTES);
    const first = await runStartup();
    expect(first.reconciliations).toHaveLength(1);
    const [made] = reconciliations('GF');
    expect(made).toMatchObject({ status: 'planning', source: 'upgrade' });
    expect(first.reconciliations).toEqual([made!.id]);
    const item = d.row<{ title: string; description_md: string }>(
      'SELECT title, description_md FROM items WHERE id = ?',
      made!.id,
    );
    expect(item.title).toBe("Reconcile Project GF's existing workflow with Docket's default");
    expect(item.description_md).toContain('`Workflow notes` · Docket Workflow notes · v1');
    expect(item.description_md).toContain("Source: Docket's upgrade to the default workflow");
    // The Needs you line: the owner's Planning queue, first by priority.
    const needs = d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' });
    expect(needs.planning_queue[0]).toMatchObject({ id: made!.id });
  });

  it('a second start creates none, even after the ticket is Done', async () => {
    saveNotes('GF', OWN_NOTES);
    await runStartup();
    const [made] = reconciliations('GF');
    forceStatus(d, made!.id, 'done');
    expect((await runStartup()).reconciliations).toEqual([]);
    expect(reconciliations('GF')).toHaveLength(1);
  });

  it('gives none to empty notes or notes based on a default, by column or by title line at run time', async () => {
    saveNotes('RCP', '   \n');
    saveNotes('DKT', STARTER);
    // As if DKT adopted the default before migration 0038's backfill ran: the title line decides.
    d.sql
      .prepare("UPDATE project_workflows SET default_version = NULL WHERE project_key = 'DKT'")
      .run();
    expect((await runStartup()).reconciliations).toEqual([]);
    expect(reconciliations('DKT')).toEqual([]);
    expect(reconciliations('RCP')).toEqual([]);
    expect(d.row<{ n: number }>("SELECT count(*) AS n FROM items WHERE type = 'Design'").n).toBe(0);
  });

  it('runs as one write that creates nothing for a project that already has one', () => {
    saveNotes('GF', OWN_NOTES);
    d.write(DOCKET_ACTOR, (w, s) =>
      createReconciliationTicket(w, s, {
        project: 'GF',
        name: 'Gameflow',
        inputs: [],
        source: 'onboarding',
        source_line: 'onboarding onb_1',
      }),
    );
    expect(d.write(DOCKET_ACTOR, (w, s) => reconcileExistingProjects(w, s))).toEqual([]);
  });
});
