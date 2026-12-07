/** Bounded, versioned facts for one fresh task session (DKT-281). */
import { z } from 'zod';
import { ToolError, type TaskContract } from '@docket/shared';

const short = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((s) => !/[\r\n]/.test(s));
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const file = z
  .string()
  .regex(/^[A-Za-z0-9._/-]{1,240}$/)
  .refine(
    (path) =>
      !path.startsWith('/') &&
      !path.split('/').some((part) => !part || part === '.' || part === '..'),
  );

export const taskHandoffSchema = z.strictObject({
  contract_document_version_id: z.string().regex(/^dv_[A-Za-z0-9_-]+$/),
  phase: z.enum(['implementation', 'fix']),
  head_sha: sha,
  changed_files: z.array(file).max(12),
  focused_tests: z.array(short(160)).min(1).max(6),
  unresolved_facts: z.array(short(160)).max(3),
  next_action: short(240),
  evidence: z.array(z.string().url().max(300)).max(4),
});
export type TaskHandoff = z.infer<typeof taskHandoffSchema>;

/** The caller supplies facts, never a transcript or a second copy of the spec. */
export function taskHandoffOf(external: Record<string, unknown> | undefined): TaskHandoff | null {
  if (!external || !Object.hasOwn(external, 'docket_task')) return null;
  const parsed = taskHandoffSchema.safeParse(external.docket_task);
  if (!parsed.success) {
    throw new ToolError(
      'validation',
      'external.docket_task needs exact bounded task handoff facts. Correct the fields and dispatch again.',
      {
        details: { fields: { 'external.docket_task': 'invalid task handoff' } },
      },
    );
  }
  const facts = parsed.data;
  if (
    new Set(facts.changed_files.map((path) => path.toLowerCase())).size !==
    facts.changed_files.length
  )
    throw new ToolError(
      'validation',
      'Task handoff changed_files must name each exact file once. Remove duplicate paths and dispatch again.',
    );
  return facts;
}

export function renderTaskHandoff(task: TaskHandoff, contract: TaskContract): string {
  const lines = [
    `Slice ${contract.parent_slice}; task ${contract.task_id}; contract ${contract.contract_id} v${contract.version} (${task.phase}; ${task.contract_document_version_id})`,
    `Branch ${contract.workspace.branch}; base ${contract.workspace.base_sha}; head ${task.head_sha}`,
    `Allowed: ${contract.allowed_files.map((file) => file.path).join(', ')}`,
    `Files: ${task.changed_files.join(', ') || 'none yet'}`,
    `Interface: ${contract.output.name} v${contract.output.version}`,
    `Read: ${contract.spec_sections.map((s) => `${s.document} ${s.section}`).join('; ')}`,
    `Focused tests: ${task.focused_tests.join('; ')}`,
    `Unresolved: ${task.unresolved_facts.join('; ') || 'none'}`,
    `Next: ${task.next_action}`,
    `Evidence: ${task.evidence.join(', ') || 'none yet'}`,
  ];
  const brief = lines.join('\n');
  if (brief.length > 1800)
    throw new ToolError(
      'validation',
      'Task handoff exceeds one screen (1800 characters). Shorten the handoff or re-slice the task before dispatch.',
    );
  return brief;
}
