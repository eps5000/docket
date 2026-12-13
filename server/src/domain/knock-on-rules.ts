/**
 * DKT-305's fixed catalog. This module is a pure contract: DKT-309 supplies
 * registry mappings and aliases; DKT-310 calls it in readiness and Ready writes.
 * No runtime gate is installed by DKT-308 alone.
 */
import type { KnockOnResult } from '@docket/shared';

export const KNOCK_ON_RULE_VERSION = 2;
export const KNOCK_ON_RULES = [
  {
    id: 'K1',
    trigger: 'tool:<name>',
    required: 'exact MCP spec section, tool-list budget, teaching agent files',
    reason: 'A tool contract needs its spec, catalog budget and teaching files.',
  },
  {
    id: 'K2',
    trigger: 'agent_file:<scope>/skill:<key>',
    required: 'corresponding skill budget',
    reason: 'Every changed capped skill file needs a budget declaration.',
  },
  {
    id: 'K3',
    trigger: 'workflow:<project>',
    required: 'registered governing section and role agent files',
    reason: 'Workflow rules and the instructions teaching them must agree.',
  },
  {
    id: 'K4',
    trigger: 'budget:<key> with raised cap',
    required: 'docs/decisions decision file',
    reason:
      'A possible cap raise needs a ticket-keyed decision file; use cap unchanged at the start of the budget change note only when the measured cap did not change.',
  },
  {
    id: 'K5',
    trigger: 'registered migration file',
    required: 'registered migration test fixture',
    reason: 'A schema migration needs focused upgrade proof.',
  },
  {
    id: 'K6',
    trigger: 'other declared part',
    required: 'none',
    reason: 'No additional deterministic dependency.',
  },
] as const;

const MCP_SPEC = 'doc:global/docs/MCP_SPEC.md#5.15';
const BUILD_DECISION = 'doc:global/docs/decisions/README.md#decision-records';
const WORKER_SHARED = 'agent_file:global/skill:docket-worker--shared-parts';
const PLANNER_SHARED = 'agent_file:global/skill:docket-planner--shared-changes';
const PLANNER_READINESS = 'agent_file:global/skill:docket-planner--readiness-check';
const PRODUCER_VERIFIER = 'agent_file:global/skill:docket-producer--verifier';

/** Exact built-in tool mappings. Unknown tools need a catalog row before Ready. */
export const TOOL_KNOCK_ONS: Readonly<Record<string, readonly string[]>> = {
  declare_shared_changes: [MCP_SPEC, 'budget:tool-list', WORKER_SHARED, PLANNER_SHARED],
  list_shared_parts: [MCP_SPEC, 'budget:tool-list', WORKER_SHARED, PLANNER_SHARED],
  get_context: [MCP_SPEC, 'budget:tool-list', WORKER_SHARED, PLANNER_READINESS, PRODUCER_VERIFIER],
};

/** One project Workflow record, with the sections and role pointers it teaches. */
export const WORKFLOW_KNOCK_ONS: Readonly<Record<string, readonly string[]>> = {
  DKT: [
    'doc:global/docs/BUILD_SPEC.md#5.49',
    'doc:global/docs/BUILD_SPEC.md#5.52',
    'agent_file:global/skill:docket-planner--planning-plan',
    'agent_file:global/skill:docket-producer--verifier',
    WORKER_SHARED,
  ],
};

export interface CatalogEdge {
  trigger: string;
  required: readonly string[];
}

/** Reject cycles in resolved catalog rows before any runtime result is trusted. */
export function assertAcyclicKnockOnCatalog(edges: readonly CatalogEdge[]): void {
  const graph = new Map(edges.map(({ trigger, required }) => [trigger, required]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(key: string): void {
    if (visiting.has(key)) throw new Error(`Knock-on catalog cycle at ${key}`);
    if (visited.has(key)) return;
    visiting.add(key);
    for (const required of graph.get(key) ?? []) if (graph.has(required)) visit(required);
    visiting.delete(key);
    visited.add(key);
  }
  for (const key of graph.keys()) visit(key);
}

export interface KnockOnInput {
  /** Registered declaration keys; DKT-309 supplies legacy alias coverage. */
  declared: readonly string[];
  /** True only for budgets whose measured cap increased. */
  raisedCaps?: readonly string[];
  /** Existing budget parts: a missing budget reached through K1 or K2 may need a cap change. */
  registeredBudgetParts?: readonly string[];
  /** Registry's exact migration-to-fixture key mapping. */
  migrationTests?: Readonly<Record<string, string>>;
  /** DKT-309 supplies registered migration keys outside Docket's own path.
   * Until supplied, result.migration_detection explicitly remains pending. */
  registeredMigrationParts?: readonly string[];
  /** DKT-309 may supply additional exact tool or workflow mappings. */
  toolMappings?: Readonly<Record<string, readonly string[]>>;
  workflowMappings?: Readonly<Record<string, readonly string[]>>;
  /** False when changed-file evidence has not been supplied. */
  filesKnown?: boolean;
  /** Bounded display rows; the contract caps it at 20. */
  limit?: number;
  /** Override exact-key satisfaction for a registered legacy path/record alias. */
  isDeclared?: (key: string) => boolean;
}

/** Compute transitive requirements once, preserving the direct reason for each missing key. */
export function evaluateKnockOns(input: KnockOnInput): KnockOnResult {
  const declared = new Set(input.declared);
  const raised = new Set(input.raisedCaps ?? []);
  const registeredBudgets = new Set(input.registeredBudgetParts ?? []);
  const registeredMigrations = new Set(input.registeredMigrationParts ?? []);
  const queue = [...declared];
  const visited = new Set<string>();
  const missing = new Map<string, KnockOnResult['missing'][number]>();
  const unmapped = new Set<string>();
  const toolMappings = { ...TOOL_KNOCK_ONS, ...input.toolMappings };
  const workflowMappings = { ...WORKFLOW_KNOCK_ONS, ...input.workflowMappings };
  assertAcyclicKnockOnCatalog([
    ...Object.entries(toolMappings).map(([name, required]) => ({
      trigger: `tool:${name}`,
      required,
    })),
    ...Object.entries(workflowMappings).map(([project, required]) => ({
      trigger: `workflow:${project}`,
      required,
    })),
  ]);
  const satisfied = (key: string) => declared.has(key) || input.isDeclared?.(key) === true;

  function requireKey(trigger: string, required: string, reason: string): void {
    if (!satisfied(required) && !missing.has(required)) {
      missing.set(required, {
        trigger,
        required,
        reason,
        declare: `declare_shared_changes: add ${required}`,
      });
    }
    // A budget implied by another required part is not declared yet, but an
    // existing cap may change when the shaper adds it. Traverse K4 now so the
    // decision record is visible in the same refusal.
    if (required.startsWith('budget:') && !satisfied(required) && registeredBudgets.has(required))
      raised.add(required);
    queue.push(required);
  }

  while (queue.length > 0) {
    const trigger = queue.shift()!;
    if (visited.has(trigger)) continue;
    visited.add(trigger);
    if (trigger.startsWith('tool:')) {
      const mapped = toolMappings[trigger.slice(5)];
      if (!mapped) unmapped.add(trigger);
      else for (const key of mapped) requireKey(trigger, key, KNOCK_ON_RULES[0].reason);
    } else if (trigger.startsWith('agent_file:')) {
      const name = trigger.slice('agent_file:'.length);
      if (name.startsWith('global/skill:'))
        requireKey(trigger, `budget:${name.slice(7)}`, KNOCK_ON_RULES[1].reason);
      else if (/^project\/[^/]+\/skill:/.test(name))
        requireKey(trigger, `budget:${name}`, KNOCK_ON_RULES[1].reason);
    } else if (trigger.startsWith('workflow:')) {
      const mapped = workflowMappings[trigger.slice(9)];
      if (!mapped) unmapped.add(trigger);
      else for (const key of mapped) requireKey(trigger, key, KNOCK_ON_RULES[2].reason);
    } else if (trigger.startsWith('budget:') && raised.has(trigger)) {
      requireKey(trigger, BUILD_DECISION, KNOCK_ON_RULES[3].reason);
    } else if (
      registeredMigrations.has(trigger) ||
      /^file:server\/src\/db\/migrations\/[^/]+\.sql$/.test(trigger)
    ) {
      const fixture = input.migrationTests?.[trigger];
      if (!fixture) unmapped.add(trigger);
      else requireKey(trigger, fixture, KNOCK_ON_RULES[4].reason);
    }
  }

  const allMissing = [...missing.values()].sort(
    (a, b) => a.required.localeCompare(b.required) || a.trigger.localeCompare(b.trigger),
  );
  const limit = Number.isInteger(input.limit) && input.limit! > 0 ? Math.min(20, input.limit!) : 20;
  const unknown = [...unmapped].sort();
  // A mapping_needed result must show a key to map even when missing rows fill the limit.
  const displayedUnmapped = unknown.slice(0, limit);
  const displayed = allMissing.slice(0, limit - displayedUnmapped.length);
  const totalMissing = allMissing.length + unknown.length;
  const shown = displayed.length + displayedUnmapped.length;
  const state =
    unknown.length > 0
      ? 'mapping_needed'
      : allMissing.length > 0
        ? 'missing'
        : input.filesKnown === false
          ? 'unknown_files'
          : 'complete';
  return {
    rule_version: KNOCK_ON_RULE_VERSION,
    runtime: 'pending',
    migration_detection:
      input.registeredMigrationParts === undefined ? 'pending_registry' : 'catalogued',
    state,
    missing: displayed,
    unmapped: displayedUnmapped,
    total_missing: totalMissing,
    shown,
    next_action:
      state === 'mapping_needed'
        ? `Register the exact mapping${totalMissing > shown ? ` (${shown} of ${totalMissing} shown; more remain)` : ''}, then rerun the knock-on check.`
        : state === 'missing'
          ? `Use declare_shared_changes to add the named keys${totalMissing > shown ? ` (${shown} of ${totalMissing} shown; more remain)` : ''}, then rerun the check.`
          : state === 'unknown_files'
            ? 'Supply changed files, then rerun the check.'
            : 'No knock-on correction needed.',
  };
}
