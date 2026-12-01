/**
 * DKT-74 (DKT-60 FR-201): the kit's four templates ship as bundled agent
 * files. The loader reads them from the checkout (the image layout) with
 * their default version labels; the owner edits each as the default only;
 * installs, drift and proposals leave them out.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AGENT_SETUP_LIMITS,
  INSTALLED_FILE_KEY_RE,
  TEMPLATE_KEYS,
  proposeAgentFileChangeInput,
  templateVersionLabel,
  type TemplateKey,
  type ToolError,
} from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  effectiveAgentFiles,
  isInstalledKey,
  templateDefault,
} from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import {
  DEFAULT_BUNDLED_ROOT,
  TEMPLATE_SOURCES,
  readBundledFiles,
  syncBundledFiles,
} from '../../src/jobs/bundled.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const LABELS: Record<TemplateKey, string> = {
  'template:workflow': 'Docket default 1.0',
  'template:constitution': 'starter 1.1.0',
  'template:agents-paragraph': 'paragraph 1.0',
  'template:reconciliation': 'reconciliation 1.0',
};

const shipped = () => readBundledFiles(DEFAULT_BUNDLED_ROOT);
const content = (key: TemplateKey) => shipped().files.find((f) => f.key === key)!.content;

describe('the bundled loader reads the four templates', () => {
  it('reads each template from docs/templates with its default version label', () => {
    const { files, problems } = shipped();
    expect(problems).toEqual([]);
    expect(files.filter((f) => f.key.startsWith('template:')).map((f) => f.key)).toEqual([
      ...TEMPLATE_KEYS,
    ]);
    for (const key of TEMPLATE_KEYS) {
      const text = content(key);
      expect(text).toBe(readFileSync(join(DEFAULT_BUNDLED_ROOT, TEMPLATE_SOURCES[key]), 'utf8'));
      expect(templateVersionLabel(key, text), key).toBe(LABELS[key]);
    }
  });

  it('ships the approved texts: the default notes, starter 1.1.0, the §2.5 paragraph, the ticket and its document', () => {
    const notes = content('template:workflow');
    expect(notes.split('\n')[0]).toBe('# Workflow (Docket default 1.0)');
    expect(notes).toContain('## Switches');
    expect(notes.length).toBeLessThanOrEqual(10_000);

    const constitution = content('template:constitution');
    expect(constitution).toMatch(/^# `<Project>` Constitution\n/);
    expect(constitution).toContain('**Based on**: Docket starter 1.1.0');
    // DKT-160: starter 1.1.0 adds XIX, and stays within the bundled-file limit (larger is skipped).
    expect(constitution.length).toBeLessThanOrEqual(AGENT_SETUP_LIMITS.agent_file_content);
    const principle = /### XIX\. Deterministic Tools Before Agent Instructions\n\n(.+)\n/.exec(
      constitution,
    )?.[1];
    expect(principle).toMatch(/^When a flow or check needs no judgment, build it as deterministic/);
    // Docket's own constitution carries the same principle (XXV) and names the current starter.
    const own = readFileSync(join(DEFAULT_BUNDLED_ROOT, 'docs', 'CONSTITUTION.md'), 'utf8');
    expect(own).toContain(
      `### XXV. Deterministic Tools Before Agent Instructions\n\n${principle}\n`,
    );
    expect(templateVersionLabel('template:constitution', own)).toBe(
      LABELS['template:constitution'],
    );

    const paragraph = content('template:agents-paragraph');
    expect(paragraph).toMatch(/^<!--/);
    expect(paragraph).toContain('**`<Project>`**: `<one line: what it is and who it serves>`.');
    expect(paragraph).toContain('(`propose_agent_file_change`); the owner approves.');

    const ticket = content('template:reconciliation');
    expect(ticket).toContain("# Reconcile <Project>'s existing workflow with Docket's default");
    const sections = [...ticket.split('````markdown')[0]!.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(sections).toEqual([
      'Outcome',
      'Description',
      'Acceptance',
      'Agent checks',
      'Human review',
      'reconciliation.md',
    ]);
    expect(ticket).toContain('Source: onboarding <session id>');
    expect(ticket).toContain('- Decide each proposal in `reconciliation.md`.');
    expect(ticket).toMatch(/````markdown\n# Reconciliation: <Project>\n[\s\S]*\n````\n$/);
  });

  it('labels: an edit that keeps the version line keeps the label; one without it has none', () => {
    expect(templateVersionLabel('template:workflow', '# Workflow (Docket default 1.1)\n')).toBe(
      'Docket default 1.1',
    );
    expect(templateVersionLabel('template:constitution', 'Based on: Docket starter 2.0.0.')).toBe(
      'starter 2.0.0',
    );
    expect(templateVersionLabel('template:workflow', '# Our rules\n')).toBeNull();
    expect(templateVersionLabel('template:reconciliation', '# Reconcile\n')).toBeNull();
  });

  it('reports each missing template and loads the rest', () => {
    const { problems } = readBundledFiles(join(DEFAULT_BUNDLED_ROOT, 'no-such-root'));
    for (const key of TEMPLATE_KEYS) {
      expect(problems.join('\n')).toContain(`no bundled ${key} loaded`);
    }
  });
});

describe('templates in the agent files service', () => {
  let d: Domain;
  beforeEach(() => {
    d = startDomain({ seed: false });
    addProject(d, 'RCP');
    syncBundledFiles(d.server.runtime);
  });
  afterEach(() => d.cleanup());

  const list = (project?: string) =>
    d.services.agentFiles.list(d.read(OWNER_ACTOR), project ? { project } : {}).files;

  it('lists them last, in their order, as kind template with their names', () => {
    const rows = list().filter((f) => f.kind === 'template');
    expect(rows.map((f) => [f.key, f.name])).toEqual([
      ['template:workflow', 'Workflow notes'],
      ['template:constitution', 'Constitution'],
      ['template:agents-paragraph', 'AGENTS.md paragraph'],
      ['template:reconciliation', 'Reconciliation ticket'],
    ]);
    expect(
      list()
        .slice(-4)
        .map((f) => f.kind),
    ).toEqual(Array(4).fill('template'));
    for (const key of TEMPLATE_KEYS) {
      expect(templateDefault(d.server.runtime.db, key)!.label).toBe(LABELS[key]);
    }
  });

  it('the owner edits each as the default (the label follows the text); a project copy is refused', () => {
    for (const key of TEMPLATE_KEYS) {
      const edited = `${content(key)}\nOne owner line.\n`;
      const detail = d.write(OWNER_ACTOR, (w, s) =>
        s.agentFiles.put(w, { key, layer: 'service', content: edited, expected_version: 0 }),
      );
      expect(detail.effective_layer).toBe('service');
      expect(templateDefault(d.server.runtime.db, key)).toEqual({
        content: edited,
        label: LABELS[key],
      });
      let err: ToolError | undefined;
      try {
        d.write(OWNER_ACTOR, (w, s) =>
          s.agentFiles.put(w, {
            key,
            layer: 'project',
            project: 'RCP',
            content: edited,
            expected_version: 0,
          }),
        );
      } catch (e) {
        err = e as ToolError;
      }
      expect(err?.code, key).toBe('validation');
      expect(err?.message).toContain('template for new projects');
    }
    d.write(OWNER_ACTOR, (w, s) =>
      s.agentFiles.revert(w, { key: 'template:workflow', layer: 'service' }),
    );
    expect(templateDefault(d.server.runtime.db, 'template:workflow')!.content).toBe(
      content('template:workflow'),
    );
  });

  it('installs, drift and proposals leave them out', () => {
    for (const key of TEMPLATE_KEYS) {
      expect(isInstalledKey(key)).toBe(false);
      // Drift reports and manifests name installed files only.
      expect(INSTALLED_FILE_KEY_RE.test(key)).toBe(false);
      // propose_agent_file_change refuses them.
      const proposal = proposeAgentFileChangeInput.safeParse({
        project: 'RCP',
        file: key,
        content: 'x',
        reason: 'test',
        based_on_version_id: 'afv_01M8MPMZT06Q7ZK4Y18BER58AK',
      });
      expect(proposal.success, key).toBe(false);
    }
    // What an install sends, and what get_agent_files lists.
    const installed = effectiveAgentFiles(d.server.runtime.db, 'RCP').map((f) => f.key);
    expect(installed.some((k) => k.startsWith('template:'))).toBe(false);
    expect(installed).toContain('agents_block');
    const inEffect = d.services.agentProposals
      .files(d.read(OWNER_ACTOR), { project: 'RCP' })
      .files.map((f) => f.key);
    expect(inEffect.some((k) => k.startsWith('template:'))).toBe(false);
  });
});

describe('the image ships them', () => {
  it('the Dockerfile copies each template to /app and .dockerignore lets it in', () => {
    const dockerfile = readFileSync(join(DEFAULT_BUNDLED_ROOT, 'docker/Dockerfile'), 'utf8');
    const ignore = readFileSync(join(DEFAULT_BUNDLED_ROOT, '.dockerignore'), 'utf8').split(/\r?\n/);
    for (const key of TEMPLATE_KEYS) {
      const rel = TEMPLATE_SOURCES[key].replace(/\\/g, '/');
      expect(dockerfile, key).toContain(`COPY --chown=root:root ${rel} /app/${rel}`);
      expect(ignore, key).toContain(`!${rel}`);
    }
  });
});
