import { describe, expect, it } from 'vitest';
import {
  SHARED_PART_KINDS,
  sharedPartKey,
  normaliseSharedPartKey,
  splitPartMember,
  knockOnResultSchema,
  declaredChangeInput,
  declarationSchema,
} from '@docket/shared';
import {
  KNOCK_ON_RULE_VERSION,
  KNOCK_ON_RULES,
  assertAcyclicKnockOnCatalog,
  evaluateKnockOns,
} from '../../src/domain/knock-on-rules.js';

describe('DKT-305 typed shared-part contract', () => {
  it('keeps all five legacy kinds and normalises five new kinds without changing their target', () => {
    expect(SHARED_PART_KINDS).toEqual([
      'table',
      'model',
      'endpoint',
      'file',
      'other',
      'agent_file',
      'workflow',
      'tool',
      'budget',
      'doc',
    ]);
    const examples = [
      ['Table: Decks', 'table:decks'],
      ['model:Token', 'model:Token'],
      ['endpoint:post /decks/', 'endpoint:POST /decks'],
      ['file:src/decks.ts', 'file:src/decks.ts'],
      ['other:Workflow_Notes', 'other:workflow-notes'],
      [
        'agent_file:global/skill:docket-planner--planning-plan',
        'agent_file:global/skill:docket-planner--planning-plan',
      ],
      [
        'agent_file:project/dkt/skill:docket-planner',
        'agent_file:project/DKT/skill:docket-planner',
      ],
      ['workflow:dkt', 'workflow:DKT'],
      ['tool:declare_shared_changes', 'tool:declare_shared_changes'],
      ['budget:tool-list', 'budget:tool-list'],
      ['budget:skill:docket-planner--planning-plan', 'budget:skill:docket-planner--planning-plan'],
      ['doc:global/docs/BUILD_SPEC.md#5.21', 'doc:global/docs/BUILD_SPEC.md#5.21'],
      ['doc:project/dkt/docs/BUILD_SPEC.md#5.21', 'doc:project/DKT/docs/BUILD_SPEC.md#5.21'],
    ] as const;
    for (const [input, canonical] of examples) {
      expect(sharedPartKey.parse(input)).toBe(canonical);
      expect(normaliseSharedPartKey(canonical)).toMatchObject({ ok: true, key: canonical });
      expect(declaredChangeInput.parse({ part: input, change: 'change' }).part).toBe(canonical);
      const read = declarationSchema.parse({
        item_id: 'DKT-1',
        state: 'declared',
        changes: [
          {
            part: canonical,
            kind: canonical.slice(0, canonical.indexOf(':')),
            change: 'change',
            note: null,
          },
        ],
        declared_by: 'fixture',
        declared_at: '2026-12-08T00:00:00.000Z',
      });
      expect(
        declaredChangeInput.parse({ part: read.changes[0]!.part, change: read.changes[0]!.change })
          .part,
      ).toBe(canonical);
    }
  });

  it('rejects malformed new names and preserves legacy member semantics', () => {
    for (const key of [
      'agent_file:global/a/../b',
      'agent_file:project/dkt',
      'workflow:DKT/x',
      'tool:Not_Snake_Case',
      'budget:project/DKT/',
      'doc:global/docs/BUILD_SPEC.md',
      'doc:global/docs/BUILD_SPEC.md#',
      'doc:global/docs//BUILD_SPEC.md#5.21',
    ])
      expect(normaliseSharedPartKey(key).ok).toBe(false);
    const registered = new Set([
      'model:Token',
      'model:Token.v2',
      'doc:global/docs/BUILD_SPEC.md#5.21',
    ]);
    expect(splitPartMember('model:Token.v2.expiresAt', (key) => registered.has(key))).toEqual({
      part: 'model:Token.v2',
      member: 'expiresAt',
    });
    expect(
      splitPartMember('doc:global/docs/BUILD_SPEC.md#5.21', (key) => registered.has(key)),
    ).toEqual({ part: 'doc:global/docs/BUILD_SPEC.md#5.21', member: null });
    expect(
      splitPartMember('tool:declare_shared_changes.x', (key) => registered.has(key)),
    ).toBeNull();
  });
});

describe('fixed knock-on catalog', () => {
  it('is versioned, covers exactly K1-K6 and rejects a cycle', () => {
    expect(KNOCK_ON_RULE_VERSION).toBe(2);
    expect(KNOCK_ON_RULES.map((rule) => rule.id)).toEqual(['K1', 'K2', 'K3', 'K4', 'K5', 'K6']);
    expect(() =>
      assertAcyclicKnockOnCatalog([
        { trigger: 'tool:a', required: ['budget:tool-list'] },
        { trigger: 'budget:tool-list', required: ['tool:a'] },
      ]),
    ).toThrow(/cycle/i);
    expect(() =>
      evaluateKnockOns({
        declared: ['tool:a'],
        toolMappings: { a: ['tool:b'], b: ['tool:a'] },
      }),
    ).toThrow(/cycle/i);
  });

  it('K1 and K2 name tool and agent-file dependencies with direct reasons', () => {
    const result = evaluateKnockOns({
      declared: [
        'tool:declare_shared_changes',
        'agent_file:global/skill:docket-worker--shared-parts',
      ],
    });
    expect(result.state).toBe('missing');
    expect(result.missing.map((row) => row.required)).toEqual(
      expect.arrayContaining([
        'doc:global/docs/MCP_SPEC.md#5.15',
        'budget:tool-list',
        'agent_file:global/skill:docket-planner--shared-changes',
        'budget:skill:docket-worker--shared-parts',
      ]),
    );
    expect(result.missing.every((row) => row.reason && row.declare.includes(row.required))).toBe(
      true,
    );
    expect(knockOnResultSchema.parse(result)).toEqual(result);
    const context = evaluateKnockOns({ declared: ['tool:get_context'] });
    expect(context.state).toBe('missing');
    expect(context.missing.map((row) => row.required)).toContain('budget:tool-list');
    expect(context.missing.map((row) => row.required)).toContain(
      'agent_file:global/skill:docket-producer--verifier',
    );
  });

  it('K3 and K4 apply workflow mapping and cap-raise decision files', () => {
    expect(KNOCK_ON_RULES.find((rule) => rule.id === 'K4')?.reason).toContain('decision file');
    expect(KNOCK_ON_RULES.find((rule) => rule.id === 'K4')?.reason).toContain('cap unchanged');
    const result = evaluateKnockOns({
      declared: ['workflow:DKT', 'budget:tool-list'],
      raisedCaps: ['budget:tool-list'],
    });
    expect(result.missing.map((row) => row.required)).toContain(
      'doc:global/docs/decisions/README.md#decision-records',
    );
    expect(result.missing.map((row) => row.required)).toContain(
      'doc:global/docs/BUILD_SPEC.md#5.52',
    );
    const held = evaluateKnockOns({ declared: ['budget:tool-list'] });
    expect(held.state).toBe('complete');
  });

  it('finds the K4 decision in the first pass when K1 and K2 imply an existing budget', () => {
    const result = evaluateKnockOns({
      declared: ['tool:get_context'],
      registeredBudgetParts: ['budget:tool-list', 'budget:skill:docket-worker--shared-parts'],
    });
    expect(result.missing).toContainEqual(
      expect.objectContaining({ trigger: 'tool:get_context', required: 'budget:tool-list' }),
    );
    expect(result.missing).toContainEqual(
      expect.objectContaining({
        trigger: 'budget:tool-list',
        required: 'doc:global/docs/decisions/README.md#decision-records',
      }),
    );
    expect(result.missing).toContainEqual(
      expect.objectContaining({
        trigger: 'agent_file:global/skill:docket-worker--shared-parts',
        required: 'budget:skill:docket-worker--shared-parts',
      }),
    );
  });

  it('K5 requires a registered migration fixture; unknown mapping is explicit', () => {
    const migration = 'file:server/src/db/migrations/0056_knock_on_parts.sql';
    const fixture = 'file:server/tests/unit/migration-knock-on-parts.test.ts';
    const mapped = evaluateKnockOns({
      declared: [migration],
      migrationTests: { [migration]: fixture },
    });
    expect(mapped.missing.map((row) => row.required)).toContain(fixture);
    expect(evaluateKnockOns({ declared: [migration] }).state).toBe('mapping_needed');
    expect(evaluateKnockOns({ declared: ['tool:unmapped_tool'] }).state).toBe('mapping_needed');
    const external = 'file:db/migrations/upgrade.sql';
    const externalResult = evaluateKnockOns({
      declared: [external],
      registeredMigrationParts: [external],
    });
    expect(externalResult.state).toBe('mapping_needed');
    expect(externalResult.unmapped).toContain(external);
    expect(evaluateKnockOns({ declared: [external] }).migration_detection).toBe('pending_registry');
    expect(externalResult.migration_detection).toBe('catalogued');
  });

  it('K6 leaves unrelated files and distinct sections alone; result is bounded', () => {
    expect(
      evaluateKnockOns({ declared: ['doc:global/docs/BUILD_SPEC.md#5.21', 'file:ci.yml'] }).state,
    ).toBe('complete');
    const result = evaluateKnockOns({
      declared: ['workflow:DKT', 'tool:declare_shared_changes'],
      limit: 2,
    });
    expect(result.shown).toBe(2);
    expect(result.total_missing).toBeGreaterThan(2);
    expect(result.missing).toHaveLength(2);
    expect(result.next_action).toMatch(/declare_shared_changes/);
    expect(knockOnResultSchema.parse(result)).toEqual(result);
    expect(() =>
      knockOnResultSchema.parse({ ...result, missing: Array(21).fill(result.missing[0]) }),
    ).toThrow();
    expect(evaluateKnockOns({ declared: [], filesKnown: false }).state).toBe('unknown_files');
    const unmapped = evaluateKnockOns({
      declared: Array.from({ length: 25 }, (_, n) => `tool:unknown_${n}`),
      limit: Number.NaN,
    });
    expect(unmapped.state).toBe('mapping_needed');
    expect(unmapped.unmapped).toHaveLength(20);
    expect(unmapped.total_missing).toBe(25);
    expect(unmapped.shown).toBe(20);
    expect(unmapped.next_action).toMatch(/more/i);
    expect(knockOnResultSchema.parse(unmapped)).toEqual(unmapped);
    const legacyCovered = evaluateKnockOns({
      declared: ['tool:declare_shared_changes'],
      isDeclared: (key) => key === 'doc:global/docs/MCP_SPEC.md#5.15',
    });
    expect(legacyCovered.missing.map((row) => row.required)).not.toContain(
      'doc:global/docs/MCP_SPEC.md#5.15',
    );
  });

  it('holds an unmapped Workflow record for an exact catalog mapping', () => {
    const result = evaluateKnockOns({ declared: ['workflow:UNKNOWN'] });
    expect(result.state).toBe('mapping_needed');
    expect(result.unmapped).toEqual(['workflow:UNKNOWN']);
    expect(result.total_missing).toBe(1);
    expect(result.shown).toBe(1);
    expect(knockOnResultSchema.parse(result)).toEqual(result);
  });
});
