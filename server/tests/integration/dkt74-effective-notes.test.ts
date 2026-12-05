/**
 * DKT-74 (DKT-60 FR-201, FR-202): a project's effective Workflow notes, from
 * the shipped templates loaded at startup: its own non-empty notes, else
 * Docket's default (`template:workflow`, the owner's edit or Docket's
 * version) with source `default` and the version label.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { effectiveNotes } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { DEFAULT_BUNDLED_ROOT, syncBundledFiles } from '../../src/jobs/bundled.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const STARTER = readFileSync(
  join(DEFAULT_BUNDLED_ROOT, 'docs/templates/WORKFLOW-starter.md'),
  'utf8',
);

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'RCP');
  syncBundledFiles(d.server.runtime);
});
afterEach(() => d.cleanup());

const notes = () => effectiveNotes(d.server.runtime.db, 'RCP');
const saveNotes = (content_md: string, expected_version: number) =>
  d.write(OWNER_ACTOR, (w, s) =>
    s.agentFiles.putWorkflow(w, { key: 'RCP', content_md, expected_version }),
  );

describe('effective notes', () => {
  it('a project without notes gets Docket default 1.1, labelled as the default', () => {
    expect(notes()).toEqual({
      project: 'RCP',
      source: 'default',
      content_md: STARTER,
      version_no: 0,
      default_version: 'Docket default 1.1',
    });
  });

  it('its own notes win, with the default they name; clearing them brings the default back', () => {
    saveNotes(STARTER.replace('- Epic run cap: 4', '- Epic run cap: 2'), 0);
    expect(notes()).toMatchObject({
      source: 'project',
      version_no: 1,
      default_version: 'Docket default 1.1',
    });
    expect(notes()!.content_md).toContain('- Epic run cap: 2');

    saveNotes('# Our rules\n\n- Squash on merge.\n', 1);
    expect(notes()).toMatchObject({ source: 'project', version_no: 2, default_version: null });

    saveNotes('', 2);
    expect(notes()).toMatchObject({ source: 'default', version_no: 0 });
  });

  it("the default is the owner's edit of template:workflow, with that text's label", () => {
    const edited = STARTER.replace('Docket default 1.1', 'Docket default 1.2');
    d.write(OWNER_ACTOR, (w, s) =>
      s.agentFiles.put(w, {
        key: 'template:workflow',
        layer: 'service',
        content: edited,
        expected_version: 0,
      }),
    );
    expect(notes()).toMatchObject({
      source: 'default',
      content_md: edited,
      default_version: 'Docket default 1.2',
    });
  });

  it('null only when the project has no notes and no default is loaded', () => {
    const bare = startDomain({ seed: false });
    try {
      addProject(bare, 'RCP');
      bare.write(SYSTEM_ACTOR, (w, s) =>
        s.agentFiles.syncBundled(w, { files: [{ key: 'agents_block', content: '## Docket\n' }] }),
      );
      expect(effectiveNotes(bare.server.runtime.db, 'RCP')).toBeNull();
    } finally {
      bare.cleanup();
    }
  });
});
