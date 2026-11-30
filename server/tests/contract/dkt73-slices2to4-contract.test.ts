/**
 * DKT-60 slices 2-4 contract (DKT-73; MCP_SPEC §5.18, §6; BUILD_SPEC §5.49):
 * the new fields are accepted by their tools' schemas and answer
 * `unavailable` "<field> is not available yet" without changing anything,
 * until the ticket that owns each rule lands (DKT-77, DKT-78, DKT-83, DKT-88,
 * DKT-89, DKT-90). The error codes, Problem kind, Release gates, events,
 * template keys, enums with their guidance, and the new routes are in the
 * shared contract.
 */
import {
  AGENT_FILE_KEY_RE,
  ERROR_CODES,
  EVENT_TYPES,
  HTTP_STATUS,
  LESSON_CAUSE_STEPS,
  LESSON_CAUSE_STEP_GUIDANCE,
  LESSON_ROUTES,
  LESSON_ROUTE_GUIDANCE,
  LESSON_TAGS,
  LESSON_TAG_GUIDANCE,
  MIDFLIGHT_REASONS,
  MIDFLIGHT_REASON_GUIDANCE,
  MIDFLIGHT_TIE_BREAK,
  PROBLEM_KINDS,
  RELEASE_GATES,
  RELEASE_GATE_LABELS,
  SERVER_INSTRUCTIONS,
  TEMPLATE_KEYS,
  TOOL_DESCRIPTIONS,
  createInstallBody,
  epicPostmortemInputSchema,
  getDigestOutput,
  getTool,
  installStateResponse,
  notesDefaultVersion,
  onboardingKitInputSchema,
  onboardingSessionSchema,
  renderResult,
  type ToolErrorShape,
} from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { syncBundledFiles } from '../../src/jobs/bundled.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const version = (id: string) =>
  (
    h!.server.runtime.db.sqlite.prepare('SELECT version FROM items WHERE id = ?').get(id) as {
      version: number;
    }
  ).version;

function notAvailable(err: ToolErrorShape, field: string) {
  expect(err.message).toBe(
    `${field} is not available yet. Leave it out for now; nothing was changed.`,
  );
  expect(err.details).toEqual({ field });
}

describe('slices 2-4 codes, kinds, gates and events (MCP_SPEC §6)', () => {
  it('ready_owner_only (403) and readiness_unchecked (400) are listed in the server instructions', () => {
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining(['ready_owner_only', 'readiness_unchecked']),
    );
    expect(HTTP_STATUS.ready_owner_only).toBe(403);
    expect(HTTP_STATUS.readiness_unchecked).toBe(400);
    expect(SERVER_INSTRUCTIONS).toContain(
      '| acceptance_protected | ready_owner_only | readiness_unchecked).',
    );
    expect(TOOL_DESCRIPTIONS.set_status).toContain('ready_owner_only, readiness_unchecked');
  });

  it("the server instructions name the Workflow notes' Ready authority, not AGENTS.md", () => {
    expect(SERVER_INSTRUCTIONS).toContain("the Workflow notes' Ready authority lets you");
    expect(SERVER_INSTRUCTIONS).not.toContain('(AGENTS.md / CLAUDE.md) says you may');
  });

  it('create_item says an agent ticket in a started epic lands in Inbox', () => {
    expect(TOOL_DESCRIPTIONS.create_item).toContain(
      "An agent's ticket in a started epic lands in Inbox.",
    );
  });

  it('the Problem kind, the two Release gates and the four events exist', () => {
    expect(PROBLEM_KINDS).toContain('workflow_transition_stale');
    expect(RELEASE_GATES.slice(-2)).toEqual(['midflight_unclassified', 'postmortem_incomplete']);
    expect(RELEASE_GATE_LABELS.postmortem_incomplete).toBeTruthy();
    expect(EVENT_TYPES).toEqual(
      expect.arrayContaining([
        'item.self_ready_acknowledged',
        'item.midflight_reason_set',
        'item.postmortem_set',
        'onboarding.kit_approved',
      ]),
    );
  });
});

describe('the lists agents choose from carry use when and don’t use when (FR-409)', () => {
  it('every reason, cause step, tag and route has both, and the tie-break ends at planning_miss', () => {
    const lists = [
      [MIDFLIGHT_REASONS, MIDFLIGHT_REASON_GUIDANCE],
      [LESSON_CAUSE_STEPS, LESSON_CAUSE_STEP_GUIDANCE],
      [LESSON_TAGS, LESSON_TAG_GUIDANCE],
      [LESSON_ROUTES, LESSON_ROUTE_GUIDANCE],
    ] as const;
    for (const [list, guidance] of lists) {
      expect(Object.keys(guidance).sort()).toEqual([...list].sort());
      for (const g of Object.values(guidance)) {
        expect(g.use.length).toBeGreaterThan(10);
        expect(g.dont.length).toBeGreaterThan(10);
      }
    }
    expect(MIDFLIGHT_TIE_BREAK.map((t) => t.reason)).toEqual([
      'new_scope',
      'known_gap',
      'external',
      'defect',
      'planning_miss',
    ]);
    expect(MIDFLIGHT_REASON_GUIDANCE.planning_miss.planning_miss).toBe(true);
  });

  it('the postmortem schema keeps 5 lessons, the cause steps and the tags', () => {
    const lesson = { text: 'RCP-3 was two slices.', cause_step: 'breakdown', route: 'note' };
    expect(epicPostmortemInputSchema.safeParse({}).success).toBe(true);
    expect(epicPostmortemInputSchema.safeParse({ lessons: [lesson] }).success).toBe(true);
    expect(
      epicPostmortemInputSchema.safeParse({ lessons: Array.from({ length: 6 }, () => lesson) })
        .success,
    ).toBe(false);
    expect(
      epicPostmortemInputSchema.safeParse({ lessons: [{ ...lesson, cause_step: 'luck' }] }).success,
    ).toBe(false);
    expect(
      epicPostmortemInputSchema.safeParse({
        lessons: [{ ...lesson, tags: ['scope', 'seams', 'sizing', 'roles'] }],
      }).success,
    ).toBe(false);
  });
});

describe('templates and the onboarding kit (FR-201, FR-203, FR-207, FR-208)', () => {
  it('AGENT_FILE_KEY_RE accepts exactly the four template keys', () => {
    for (const key of TEMPLATE_KEYS) expect(AGENT_FILE_KEY_RE.test(key)).toBe(true);
    expect(AGENT_FILE_KEY_RE.test('template:other')).toBe(false);
    expect(AGENT_FILE_KEY_RE.test('guide:onboarding')).toBe(true);
  });

  it('notes titled "Workflow (Docket default X)" are based on default X', () => {
    expect(notesDefaultVersion('# Workflow (Docket default 1.0)\n\n## Switches')).toBe(
      'Docket default 1.0',
    );
    expect(notesDefaultVersion('\r\nWorkflow (Docket default 1.1)\r\n')).toBe('Docket default 1.1');
    expect(notesDefaultVersion('# GF workflow v7')).toBeNull();
    expect(notesDefaultVersion('')).toBeNull();
  });

  it('the kit, session kit, install-state workflow, seeds and digest fields have schemas', () => {
    const kit = {
      mode: 'existing',
      signals: [{ kind: 'constitution', path: '.specify/memory/constitution.md' }],
      constitution_path: '.specify/memory/constitution.md',
      inputs: [{ path: 'docs/WORKFLOW.md', kind: 'workflow_doc', version: '0051e43d' }],
    };
    expect(onboardingKitInputSchema.safeParse(kit).success).toBe(true);
    expect(onboardingKitInputSchema.safeParse({ ...kit, mode: 'other' }).success).toBe(false);
    const out = getTool('onboard_project').output.safeParse({
      project: { key: 'RCP', name: 'Recipes', created: false },
      session_id: 'onb_1',
      guide: '…',
      existing: { items: 1, jira_items: 0, documents: 0 },
      kit: {
        defaults: {
          workflow: 'Docket default 1.0',
          constitution: 'starter 1.0.0',
          agents_paragraph: 'paragraph 1.0',
        },
        notes_version: 0,
        project_copies: [],
      },
    });
    expect(out.success).toBe(true);
    const session = onboardingSessionSchema.shape.kit.safeParse({
      ...kit,
      constitution_document_id: null,
      paragraph_document_id: null,
      reconciliation_item_id: 'RCP-9',
      approved_at: null,
    });
    expect(session.success).toBe(true);
    expect(installStateResponse.shape.workflow.safeParse('default').success).toBe(true);
    expect(
      createInstallBody.safeParse({
        clients: ['claude'],
        target_kind: 'repo',
        project: 'RCP',
        method: 'command',
        seeds: {
          constitution: { path: 'docs/CONSTITUTION.md', content: '# Constitution' },
          agents_paragraph: { content: '**RCP**: recipes.' },
        },
      }).success,
    ).toBe(true);
    const digest = getDigestOutput.shape;
    for (const f of ['workflow', 'workflow_default_update', 'admission'] as const)
      expect(digest[f].safeParse(undefined).success).toBe(true);
  });

  it('set_status warnings take a coded { code, text, items } next to plain strings, rendered by text', () => {
    const warnings = getTool('set_status').output.shape.warnings;
    const coded = {
      code: 'merged_pr_missing',
      text: 'RCP-3 waits for RCP-2 to merge: link its PR with link_artifact.',
      items: ['RCP-3'],
    };
    expect(warnings.safeParse(['RCP-99 doesn\u2019t exist', coded]).success).toBe(true);
    expect(warnings.safeParse([{ ...coded, code: 'other' }]).success).toBe(false);
    const text = renderResult('set_status', {
      item: { id: 'RCP-2', status: 'done', version: 4 },
      warnings: ['RCP-99 doesn\u2019t exist', coded],
    } as never);
    expect(text).toContain('\n! RCP-99 doesn\u2019t exist');
    expect(text).toContain('\n! RCP-3 waits for RCP-2 to merge: link its PR with link_artifact.');
  });
});

describe('slices 2-4 fields answer "not available yet" until their tickets land', () => {
  it('update_item midflight_reason (DKT-88) and postmortem (DKT-89), also in apply_batch', async () => {
    h = await startHarness();
    const v = version('RCP-17');
    notAvailable(
      expectToolError(
        await h.call('update_item', {
          id: 'RCP-17',
          expected_version: v,
          midflight_reason: 'planning_miss',
          midflight_note: 'The plan missed the units seam.',
        }),
        'unavailable',
      ),
      'update_item midflight_reason',
    );
    const epic = version('RCP-1');
    notAvailable(
      expectToolError(
        await h.call('update_item', { id: 'RCP-1', expected_version: epic, postmortem: {} }),
        'unavailable',
      ),
      'update_item postmortem',
    );
    const batch = expectOk(
      await h.call('apply_batch', {
        operations: [
          {
            op: 'update_item',
            args: {
              id: 'RCP-17',
              expected_version: v,
              midflight_reason: 'defect',
              midflight_note: 'n',
            },
          },
        ],
      }),
    ).structured as { results: { ok: boolean; error?: ToolErrorShape }[] };
    expect(batch.results[0]!.ok).toBe(false);
    expect(batch.results[0]!.error?.code).toBe('unavailable');
    expect(version('RCP-17')).toBe(v);
    expect(version('RCP-1')).toBe(epic);
    // Their shapes are checked first.
    expectToolError(
      await h.call('update_item', {
        id: 'RCP-17',
        expected_version: v,
        midflight_reason: 'luck',
      }),
      'validation',
    );
  });

  it('add_note readiness and tickets (DKT-83)', async () => {
    h = await startHarness();
    const run_id = expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'w1' }))
      .structured.run_id as string;
    notAvailable(
      expectToolError(
        await h.call('add_note', {
          id: 'RCP-17',
          text: 'Readiness check: pass.',
          readiness: 'pass',
          run_id,
        }),
        'unavailable',
      ),
      'add_note readiness',
    );
    expectToolError(
      await h.call('add_note', { id: 'RCP-17', text: 'x', readiness: 'maybe', run_id }),
      'validation',
    );
    expectOk(await h.call('add_note', { id: 'RCP-17', text: 'A plain note still works.', run_id }));
  });

  it('publish_decision provenance relayed and relayed_from (DKT-90)', async () => {
    h = await startHarness();
    const base = {
      project: 'RCP',
      scope: { kind: 'project' },
      title: 'Review only what the owner must do',
      decision: 'Human review holds only owner-only checks.',
    };
    notAvailable(
      expectToolError(
        await h.call('publish_decision', {
          ...base,
          provenance: 'relayed',
          relayed_from: 'owner in chat to the coordinator, 2026-11-27',
        }),
        'unavailable',
      ),
      'publish_decision provenance relayed',
    );
    expectToolError(
      await h.call('publish_decision', { ...base, relayed_from: 'x'.repeat(201) }),
      'validation',
    );
  });

  it('finish_onboarding kit (DKT-77)', async () => {
    h = await startHarness();
    syncBundledFiles(h.server.runtime);
    const started = expectOk(await h.call('onboard_project', { key: 'RCP' })).structured as {
      session_id: string;
    };
    notAvailable(
      expectToolError(
        await h.call('finish_onboarding', {
          session_id: started.session_id,
          summary: 'Surveyed the repo.',
          kit: { mode: 'fresh', signals: [], constitution_path: 'docs/CONSTITUTION.md' },
        }),
        'unavailable',
      ),
      'finish_onboarding kit',
    );
    expectToolError(
      await h.call('finish_onboarding', {
        session_id: started.session_id,
        summary: 'Surveyed the repo.',
        kit: { mode: 'other' },
      }),
      'validation',
    );
  });
});

describe('the slices 2-4 routes', () => {
  const post = (path: string, body: unknown) =>
    h!.server.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('Approve and install (DKT-78) and the self-ready acknowledgement (DKT-88) answer 501', async () => {
    h = await startHarness();
    expect((await post('/api/onboarding/onb_1/kit', { mode: 'existing' })).status).toBe(501);
    expect((await post('/api/items/RCP-17/self-ready/acknowledge', {})).status).toBe(501);
    expect((await post('/api/onboarding/onb_1/kit', { mode: 'other' })).status).toBe(400);
  });

  it('an install with seeds (DKT-78) and the owner reason correction (DKT-88) are not available yet', async () => {
    h = await startHarness();
    const install = await post('/api/installs', {
      clients: ['claude'],
      target_kind: 'repo',
      project: 'RCP',
      method: 'command',
      seeds: { agents_paragraph: { content: '**RCP**: recipes.' } },
    });
    expect(install.status).toBe(HTTP_STATUS.unavailable);
    expect(((await install.json()) as { error: ToolErrorShape }).error.details).toEqual({
      field: 'seeds',
    });
    const v = version('RCP-17');
    const patch = await h.server.request('/api/items/RCP-17', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_version: v, midflight_reason: 'external' }),
    });
    expect(patch.status).toBe(HTTP_STATUS.unavailable);
    expect(version('RCP-17')).toBe(v);
  });
});
