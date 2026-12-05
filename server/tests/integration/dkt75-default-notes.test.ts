/**
 * DKT-75 (DKT-60 FR-202, FR-209): a project without notes works from
 * Docket's default, and every project sees when the default changes.
 *
 * - Each notes save, and each approved notes proposal, records the default
 *   its title line names (`default_version`).
 * - A newer default notes text flags `default_changed` and gives the
 *   producer `workflow_default_update`; notes based on no default get the
 *   not-based line naming the reconciliation ticket.
 * - The constitution's "based on Docket starter X" line is read read-only
 *   from main by the host helper, at the recorded path, else
 *   `docs/CONSTITUTION.md`, else `.specify/memory/constitution.md`, and a
 *   newer starter raises the same notice.
 * - Agents can't propose a change to a template, whatever the caller.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { DEFAULT_BUNDLED_ROOT, syncBundledFiles } from '../../src/jobs/bundled.js';
import { git, hashGitDir } from '../fixtures/radar-repo.js';
import { insertItem, tempDir, type TempDir } from '../helpers.js';
import { gitSettings, hostGitPass } from '../host-git.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0;
const STARTER = readFileSync(
  join(DEFAULT_BUNDLED_ROOT, 'docs/templates/WORKFLOW-starter.md'),
  'utf8',
);
const CONSTITUTION = readFileSync(
  join(DEFAULT_BUNDLED_ROOT, 'docs/templates/CONSTITUTION-starter.md'),
  'utf8',
);

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'RCP');
  insertItem(d.server.runtime.db, { id: 'RCP-1', status: 'ready' });
  syncBundledFiles(d.server.runtime);
});
afterEach(() => d.cleanup());

const putNotes = (content_md: string, expected_version: number) =>
  d.write(OWNER_ACTOR, (w, s) =>
    s.agentFiles.putWorkflow(w, { key: 'RCP', content_md, expected_version }),
  );
const recorded = () =>
  d.sql
    .prepare(
      'SELECT version_no, default_version FROM project_workflows WHERE project_key = ? ORDER BY version_no',
    )
    .all('RCP');
const digest = () => d.services.digest.get(d.read(), { project: 'RCP' });
/** The owner edits the default notes to name a newer version. */
const shipDefault = (version: string) =>
  d.write(OWNER_ACTOR, (w, s) => {
    const cur = s.agentFiles.get(d.read(), { key: 'template:workflow' });
    s.agentFiles.put(w, {
      key: 'template:workflow',
      layer: 'service',
      content: STARTER.replace('Docket default 1.1', `Docket default ${version}`),
      expected_version: cur.layers.service?.current_version_no ?? 0,
    });
  });

describe('default_version is recorded on every save (FR-209)', () => {
  it('Make it <Project>’s saves version 1 based on default 1.1; a rewrite is based on none', () => {
    putNotes(STARTER, 0);
    putNotes(
      STARTER.replace(
        '# Workflow (Docket default 1.1)',
        '# Workflow (Docket default 1.1) · RCP edits',
      ),
      1,
    );
    putNotes('# Our rules\n\n- Squash on merge.\n', 2);
    putNotes('', 3);
    expect(recorded()).toEqual([
      { version_no: 1, default_version: 'Docket default 1.1' },
      { version_no: 2, default_version: 'Docket default 1.1' },
      { version_no: 3, default_version: null },
      { version_no: 4, default_version: null },
    ]);
    const wf = d.services.agentFiles.workflow(d.read(), { key: 'RCP' });
    expect(wf).toMatchObject({ source: 'default', default_version: 'Docket default 1.1' });
    expect(wf.versions.map((v) => v.default_version)).toEqual([
      null,
      null,
      'Docket default 1.1',
      'Docket default 1.1',
    ]);
  });

  it('an approved notes proposal records the default its text names', () => {
    const { proposal_id } = d.write(d.agent('claude', { label: 'p' }), (w, s) =>
      s.agentProposals.propose(w, {
        project: 'RCP',
        file: 'workflow',
        content: STARTER,
        reason: 'Adopt the default.',
        based_on_version_id: null,
      }),
    );
    d.write(OWNER_ACTOR, (w, s) => s.agentProposals.approve(w, { id: proposal_id }));
    expect(recorded()).toEqual([{ version_no: 1, default_version: 'Docket default 1.1' }]);
  });
});

describe('the default changed (FR-209)', () => {
  it('flags default_changed and tells the producer, until the notes take it in', () => {
    putNotes(STARTER, 0);
    expect(d.services.agentFiles.workflow(d.read(), { key: 'RCP' }).default_changed).toBe(false);
    expect(digest().workflow_default_update).toBeUndefined();

    shipDefault('1.2');
    expect(d.services.agentFiles.workflow(d.read(), { key: 'RCP' })).toMatchObject({
      source: 'project',
      default_version: 'Docket default 1.2',
      default_changed: true,
    });
    expect(digest().workflow_default_update).toBe(
      "Docket default 1.2 is out; RCP's notes are based on 1.1: propose only its change (propose_agent_file_change file workflow)",
    );
    // Only a full snapshot carries it.
    expect(
      d.services.digest.get(d.read(), { project: 'RCP', cursor: digest().cursor })
        .workflow_default_update,
    ).toBeUndefined();

    putNotes(STARTER.replace('Docket default 1.1', 'Docket default 1.2'), 1);
    expect(d.services.agentFiles.workflow(d.read(), { key: 'RCP' }).default_changed).toBe(false);
    expect(digest().workflow_default_update).toBeUndefined();
  });

  it('compares versions part by part: 1.10 is newer than 1.9', () => {
    putNotes(STARTER.replace('Docket default 1.1', 'Docket default 1.9'), 0);
    shipDefault('1.10');
    expect(d.services.agentFiles.workflow(d.read(), { key: 'RCP' }).default_changed).toBe(true);
  });
});

describe('no notes, and notes not based on the default (FR-202, FR-209)', () => {
  it('the digest says agents use Docket’s default with owner-only switches', () => {
    expect(digest().workflow).toBe(
      "RCP has no Workflow notes; agents use Docket's default 1.1, with owner-only switches until the owner approves the kit (Problems)",
    );
  });

  it('notes based on no default name the reconciliation ticket, once there is one', () => {
    putNotes('# Our rules\n\n- Squash on merge.\n', 0);
    expect(digest().workflow).toBe(
      "RCP's notes aren't based on Docket's default; no reconciliation ticket yet",
    );
    insertItem(d.server.runtime.db, {
      id: 'RCP-2',
      title: "Reconcile Project RCP's existing workflow with Docket's default",
      status: 'planning',
    });
    d.sql.prepare("UPDATE items SET type = 'Design' WHERE id = 'RCP-2'").run();
    expect(digest().workflow).toBe(
      "RCP's notes aren't based on Docket's default; reconciliation RCP-2",
    );
    // A ticket marked as the reconciliation wins over a title match.
    insertItem(d.server.runtime.db, {
      id: 'RCP-3',
      title: 'Bring RCP onto the kit',
      status: 'planning',
    });
    d.sql
      .prepare(
        `UPDATE items SET type = 'Design', type_info = '{"kind":"reconciliation"}' WHERE id = 'RCP-3'`,
      )
      .run();
    expect(digest().workflow).toContain('reconciliation RCP-3');
    // Notes based on the default carry no line.
    putNotes(STARTER, 1);
    expect(digest().workflow).toBeUndefined();
  });

  it('get_agent_files gives Docket’s default as the notes in effect, with no version to base on', () => {
    const [notes] = d.services.agentProposals.files(d.read(), {
      project: 'RCP',
      file: 'workflow',
    }).files;
    expect(notes).toMatchObject({
      key: 'workflow',
      source: 'default',
      version_id: null,
      content: STARTER,
    });
  });
});

describe('templates are never proposed (FR-201)', () => {
  it('the service refuses a template key, whatever the caller', () => {
    const err = d.fails(
      d.agent('claude'),
      (w, s) =>
        s.agentProposals.propose(w, {
          file: 'template:workflow',
          content: STARTER,
          reason: 'Tune the default.',
          based_on_version_id: null,
        } as never),
      'validation',
    );
    expect(err.message).toContain('template for new projects');
  });
});

describe.skipIf(!HAS_GIT)('the constitution’s starter, read from main (FR-209)', () => {
  let tmp: TempDir;
  let repo: string;
  beforeEach(() => {
    tmp = tempDir('docket-dkt75-');
    repo = join(tmp.dir, 'app');
    mkdirSync(join(repo, '.specify', 'memory'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'README.md'), '# App\n');
    writeFileSync(
      join(repo, '.specify', 'memory', 'constitution.md'),
      CONSTITUTION.replace('Docket starter 1.1.0 |', 'Docket starter 0.9.0 |'),
    );
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Start');
    d.sql
      .prepare("UPDATE projects SET repo_path = ?, main_branch = 'main' WHERE key = 'RCP'")
      .run(repo);
  });
  afterEach(() => tmp.cleanup());

  const notice = () => d.services.digest.get(d.read(), { project: 'RCP' }).workflow_default_update;

  it('asks for the recorded path, else docs/CONSTITUTION.md, else Spec Kit’s', () => {
    const asked = () =>
      (gitSettings(d.server).projects as { constitution: unknown }[])[0]!.constitution;
    expect(asked()).toEqual({ paths: ['docs/CONSTITUTION.md', '.specify/memory/constitution.md'] });
    d.sql
      .prepare("UPDATE projects SET constitution_path = 'docs/rules.md' WHERE key = 'RCP'")
      .run();
    expect(asked()).toEqual({ paths: ['docs/rules.md'] });
  });

  it('reads the starter line without writing to the repo, and raises the notice when newer', async () => {
    const before = hashGitDir(repo);
    const sent = await hostGitPass(d.server);
    expect(hashGitDir(repo)).toEqual(before);
    const record = sent.find((r) => r.kind === 'constitution');
    expect(record).toMatchObject({
      state: 'present',
      path: '.specify/memory/constitution.md',
      starter: '0.9.0',
    });
    // Only the path asked for and the version leave the host.
    expect(JSON.stringify(record)).not.toContain('Principles');
    expect(notice()).toBe(
      "starter 1.1.0 is out; RCP's constitution (.specify/memory/constitution.md) is based on 0.9.0: take it in by an amendment PR",
    );
    expect(d.services.agentFiles.workflow(d.read(), { key: 'RCP' })).toBeDefined();
  });

  it('docs/CONSTITUTION.md wins over Spec Kit’s once it exists; current starter, no notice', async () => {
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, 'docs', 'CONSTITUTION.md'), CONSTITUTION);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Move it');
    const sent = await hostGitPass(d.server);
    expect(sent.find((r) => r.kind === 'constitution')).toMatchObject({
      state: 'present',
      path: 'docs/CONSTITUTION.md',
      starter: '1.1.0',
    });
    expect(notice()).toBeUndefined();
  });

  it('says nothing without a fresh read', async () => {
    await hostGitPass(d.server, { ageMs: 60 * 60_000 });
    expect(notice()).toBeUndefined();
  });
});
