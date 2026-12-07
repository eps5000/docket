import { describe, expect, it } from 'vitest';
import { measureTaskStart, taskContractSchema } from '../src/task-contract.js';

const representative = {
  contract_id: 'dkt277-c1',
  version: 1,
  task_id: 'DKT-280',
  parent_slice: 'DKT-277',
  fr_ids: ['FR-001', 'FR-002'],
  outcome: 'A validated task contract is available to later session tasks.',
  acceptance: [
    'A valid contract identifies exact ownership and budgets.',
    'Missing fields and conflicting files are refused.',
  ],
  allowed_files: [
    {
      path: 'shared/src/task-contract.ts',
      part: 'file:shared/src/task-contract.ts',
      owner: 'DKT-280',
    },
    {
      path: 'shared/tests/task-contract.test.ts',
      part: 'file:shared/tests/task-contract.test.ts',
      owner: 'DKT-280',
    },
  ],
  input: {
    name: 'approved DKT-277 plan',
    version: 'dv_01M97AVHG9JFPGQ1J1Z2A1C6J4',
    shape: 'contract row',
  },
  output: { name: 'task contract', version: '1', shape: 'taskContractSchema parsed value' },
  tests: {
    focused: ['pnpm --filter @docket/shared test -- task-contract.test.ts'],
    integration_owner: 'DKT-281',
  },
  spec_sections: [{ document: 'docs/BUILD_SPEC.md', section: '5.15' }],
  workspace: { branch: 'eps5000/dkt-280-task-contract', base_ref: 'origin/main' },
  model_tier: 'economy',
  budget: {
    fresh_input_tokens: 100_000,
    cached_input_tokens: 50_000,
    output_tokens: 2_000,
    active_minutes: 90,
  },
  stop_action: 'Stop and return exact counters to the producer for re-slicing.',
  handoff_recipients: ['DKT-281', 'DKT-282'],
};

describe('versioned task contract', () => {
  it('accepts a representative exact-file, interface, test, model and budget contract', () => {
    expect(taskContractSchema.parse(representative)).toEqual(representative);
  });

  it('rejects missing required budget and interface fields', () => {
    expect(taskContractSchema.safeParse({ ...representative, budget: undefined }).success).toBe(
      false,
    );
    expect(
      taskContractSchema.safeParse({ ...representative, input: { name: 'plan' } }).success,
    ).toBe(false);
  });

  it('requires a decision reference and task class above the economy policy tier', () => {
    for (const tier of ['balanced', 'quality']) {
      expect(taskContractSchema.safeParse({ ...representative, model_tier: tier }).success).toBe(
        false,
      );
      expect(
        taskContractSchema.safeParse({
          ...representative,
          model_tier: tier,
          model_escalation_decision_id: 'dec_pairing',
        }).success,
      ).toBe(false);
      expect(
        taskContractSchema.safeParse({
          ...representative,
          model_tier: tier,
          model_escalation_decision_id: 'dec_pairing',
          task_class: 'api-route',
        }).success,
      ).toBe(true);
    }
  });

  it('accepts a trial arm without a decision ID and keeps the two references exclusive', () => {
    expect(
      taskContractSchema.safeParse({
        ...representative,
        model_tier: 'quality',
        task_class: 'api-route',
        trial_arm: 'B',
      }).success,
    ).toBe(true);
    expect(
      taskContractSchema.safeParse({
        ...representative,
        model_tier: 'quality',
        trial_arm: 'B',
      }).success,
    ).toBe(false);
    expect(
      taskContractSchema.safeParse({
        ...representative,
        model_tier: 'quality',
        task_class: 'api-route',
        trial_arm: 'B',
        model_escalation_decision_id: 'dec_result',
      }).success,
    ).toBe(false);
    expect(
      taskContractSchema.safeParse({
        ...representative,
        model_tier: 'economy',
        task_class: 'api-route',
        trial_arm: 'B',
      }).success,
    ).toBe(true);
  });

  it('rejects duplicate or non-exact file ownership', () => {
    const duplicate = {
      ...representative,
      allowed_files: [...representative.allowed_files, representative.allowed_files[0]],
    };
    expect(taskContractSchema.safeParse(duplicate).success).toBe(false);
    expect(
      taskContractSchema.safeParse({
        ...representative,
        allowed_files: [{ path: 'shared/src/**', part: 'file:shared/src/**', owner: 'DKT-280' }],
      }).success,
    ).toBe(false);
  });

  it('counts task-specific and all-in start components without dropping overhead', () => {
    expect(
      measureTaskStart({
        system_tokens: 1_000,
        tool_catalog_tokens: 12_000,
        brief_tokens: 200,
        skills_tokens: 800,
        context_tokens: 500,
        other_tokens: 100,
      }),
    ).toMatchObject({ task_specific_tokens: 1_500, all_in_tokens: 14_600 });
    expect(() =>
      measureTaskStart({
        tool_catalog_tokens: 12_000,
        brief_tokens: 200,
        skills_tokens: 800,
        context_tokens: 500,
        other_tokens: 100,
      } as Parameters<typeof measureTaskStart>[0]),
    ).toThrow();
  });
});
