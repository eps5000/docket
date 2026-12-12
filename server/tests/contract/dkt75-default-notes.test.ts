/**
 * DKT-75 (DKT-60 FR-202, FR-101; MCP_SPEC §5.2, §5.18): a project without
 * notes of its own gets Docket's default notes in `get_context`, labelled,
 * within the notes budget, while its switches stay owner-only until the
 * owner approves the kit; the `rules:` line and the digest say so.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { syncBundledFiles } from '../../src/jobs/bundled.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const LABEL =
  'workflow: Docket default 1.1 (RCP has no notes of its own; owner-only switches until the kit is approved)';
const RULES =
  'Docket default 1.1 (no notes of its own) · owner-only until the kit is approved · Ready by owner · solo off · epic run cap 4 · production updates owner';
const LIMITS = { small: 1_000, medium: 3_000, large: 8_000 } as const;

async function withDefaults() {
  h = await startHarness();
  syncBundledFiles(h.server.runtime);
  return h;
}

describe('get_context without notes (FR-202, FR-101)', () => {
  it('delivers Docket’s default, labelled, within every budget, with the owner-only rules line', async () => {
    const harness = await withDefaults();
    for (const budget of ['small', 'medium', 'large'] as const) {
      const { structured, text } = expectOk(
        await harness.call('get_context', { id: 'RCP-12', budget }),
      );
      const ctx = structured.context as {
        rules: string;
        workflow: { source: string; default_version: string; version_no: number } | null;
      };
      expect(ctx.rules, budget).toBe(RULES);
      expect(text, budget).toContain(`rules: ${RULES}`);
      expect(text.length / 4, budget).toBeLessThanOrEqual(LIMITS[budget]);
      if (ctx.workflow) {
        expect(ctx.workflow).toMatchObject({
          source: 'default',
          default_version: 'Docket default 1.1',
          version_no: 0,
        });
        expect(text).toContain(LABEL);
      } else {
        // Left out at this budget: the marker names the default, not a version 0.
        expect(text).toContain('workflow notes Docket default 1.1');
      }
    }
    const { text } = expectOk(await harness.call('get_context', { id: 'RCP-12', budget: 'large' }));
    expect(text).toContain(`${LABEL}\n  # Workflow (Docket default 1.1)`);
  });

  it('the project’s own notes replace the default and its rules line', async () => {
    const harness = await withDefaults();
    const rt = harness.server.runtime;
    rt.write.run({ actor: OWNER_ACTOR, operation: 'test_notes', args: {} }, (w) =>
      saveWorkflowEdit(w, {
        project: 'RCP',
        content_md: '# Rules\n\n## Switches\n- Ready authority: producer\n',
        note: null,
        author: 'owner',
        how: 'You saved',
      }),
    );
    const { structured, text } = expectOk(
      await harness.call('get_context', { id: 'RCP-12', budget: 'large' }),
    );
    expect((structured.context as { rules: string }).rules).toMatch(
      /^Workflow notes v1 · Ready by producer/,
    );
    expect(text).toContain('workflow: RCP v1');
    expect(text).not.toContain('Docket default 1.1 (RCP has no notes');
  });
});

describe('get_digest (FR-202)', () => {
  it('tells coordinators and producers the project has no notes and agents use the default', async () => {
    const harness = await withDefaults();
    const { structured, text } = expectOk(await harness.call('get_digest', { project: 'RCP' }));
    const line =
      "RCP has no Workflow notes; agents use Docket's default 1.1, with owner-only switches until the owner approves the kit (Problems)";
    expect(structured.workflow).toBe(line);
    expect(text).toContain(`workflow: ${line}`);
  });
});
