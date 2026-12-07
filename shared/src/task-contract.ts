/** A small, versioned task boundary for a fresh implementer session (DKT-277 §5.1). */
import { z } from 'zod';

const itemId = z.string().regex(/^[A-Z]{2,5}-\d+$/);
const shortText = z.string().trim().min(1).max(500);
const exactPath = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[A-Za-z0-9._/-]+$/, 'Name one repository-relative file, not a glob.')
  .refine(
    (path) =>
      !path.startsWith('/') &&
      !path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..'),
    'Name one repository-relative file.',
  );

const interfaceSchema = z.strictObject({
  name: shortText,
  version: shortText,
  shape: shortText,
});

/** Parsed contracts are immutable by version; a changed contract receives a new version. */
export const taskContractSchema = z
  .strictObject({
    contract_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
    version: z.number().int().positive(),
    task_id: itemId,
    parent_slice: itemId,
    fr_ids: z
      .array(z.string().regex(/^FR-\d{3}$/))
      .min(1)
      .max(20),
    outcome: shortText,
    acceptance: z.array(shortText).min(2).max(6),
    allowed_files: z
      .array(
        z.strictObject({
          path: exactPath,
          part: shortText,
          owner: itemId,
        }),
      )
      .min(1)
      .max(60),
    input: interfaceSchema,
    output: interfaceSchema,
    tests: z.strictObject({
      focused: z.array(shortText).min(1).max(20),
      integration_owner: itemId,
    }),
    spec_sections: z
      .array(
        z.strictObject({
          document: z.enum(['docs/BUILD_SPEC.md', 'docs/MCP_SPEC.md', 'docs/UI_SPEC.md']),
          section: shortText,
        }),
      )
      .min(1)
      .max(12),
    workspace: z.strictObject({
      branch: shortText,
      base_ref: shortText,
      base_sha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
    }),
    model_tier: z.enum(['economy', 'balanced', 'quality']),
    /** Arm B is paired to this document version after it is written. */
    trial_arm: z.literal('B').optional(),
    /** Required when a measured pilot policy or model escalation is referenced. */
    task_class: z
      .string()
      .regex(/^[a-z][a-z0-9-]{1,79}$/)
      .optional(),
    model_escalation_decision_id: z
      .string()
      .regex(/^dec_[A-Za-z0-9_-]+$/)
      .optional(),
    budget: z.strictObject({
      fresh_input_tokens: z.number().int().positive(),
      cached_input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().positive(),
      active_minutes: z.number().int().positive(),
      warning_multiplier: z.number().gt(0).max(1).optional(),
      hard_multiplier: z.number().min(1).max(4).optional(),
      policy_decision_id: z
        .string()
        .regex(/^dec_[A-Za-z0-9_-]+$/)
        .optional(),
    }),
    stop_action: shortText,
    handoff_recipients: z.array(itemId).min(1).max(20),
  })
  .superRefine((contract, context) => {
    if (
      contract.model_tier !== 'economy' &&
      !contract.model_escalation_decision_id &&
      contract.trial_arm !== 'B'
    )
      context.addIssue({
        code: 'custom',
        path: ['model_escalation_decision_id'],
        message: 'A tier above economy needs a paired result decision or trial_arm B.',
      });
    if (contract.trial_arm && contract.model_escalation_decision_id)
      context.addIssue({
        code: 'custom',
        path: ['trial_arm'],
        message: 'A trial arm pairs to its frozen document version; omit the decision ID.',
      });
    if (
      ((contract.budget.warning_multiplier !== undefined &&
        contract.budget.warning_multiplier !== 0.8) ||
        (contract.budget.hard_multiplier !== undefined &&
          contract.budget.hard_multiplier !== 1.5)) &&
      !contract.budget.policy_decision_id
    )
      context.addIssue({
        code: 'custom',
        path: ['budget', 'policy_decision_id'],
        message: 'Measured warning and hard multipliers need their recorded pilot decision.',
      });
    if (
      (contract.budget.policy_decision_id ||
        contract.model_escalation_decision_id ||
        contract.trial_arm) &&
      !contract.task_class
    )
      context.addIssue({
        code: 'custom',
        path: ['task_class'],
        message: 'A pilot decision must name the task class it covers.',
      });
    const paths = new Set<string>();
    for (const [index, file] of contract.allowed_files.entries()) {
      const key = file.path.toLowerCase();
      if (paths.has(key)) {
        context.addIssue({
          code: 'custom',
          path: ['allowed_files', index, 'path'],
          message: 'Each exact file has one owner in a task contract.',
        });
      }
      paths.add(key);
      if (file.owner !== contract.task_id) {
        context.addIssue({
          code: 'custom',
          path: ['allowed_files', index, 'owner'],
          message: 'A task may claim only its own files.',
        });
      }
    }
  });

export type TaskContract = z.infer<typeof taskContractSchema>;

/** Complete input to a start-cost measurement; no component may be silently omitted. */
export const taskStartComponentsSchema = z.strictObject({
  system_tokens: z.number().int().nonnegative(),
  tool_catalog_tokens: z.number().int().nonnegative(),
  brief_tokens: z.number().int().nonnegative(),
  skills_tokens: z.number().int().nonnegative(),
  context_tokens: z.number().int().nonnegative(),
  other_tokens: z.number().int().nonnegative(),
});

export function measureTaskStart(components: z.infer<typeof taskStartComponentsSchema>) {
  const counted = taskStartComponentsSchema.parse(components);
  return {
    task_specific_tokens: counted.brief_tokens + counted.skills_tokens + counted.context_tokens,
    all_in_tokens: Object.values(counted).reduce((sum, tokens) => sum + tokens, 0),
    components: counted,
  };
}
