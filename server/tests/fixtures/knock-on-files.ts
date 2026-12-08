import type { PolicyChange } from '../../src/domain/overlap-policy.js';
import type { SharedPartKind } from '@docket/shared';

export const AGENT_PATH = 'skills/docket-worker/references/shared-parts.md';
export const AGENT_KEY = 'agent_file:global/skill:docket-worker--shared-parts';
export const BUDGET_KEY = 'budget:tool-list';
export const DOC_PATH = 'docs/BUILD_SPEC.md';

export function policyChange(
  part: string,
  extra: Partial<PolicyChange> & { paths?: string[] } = {},
): PolicyChange & { paths?: string[] } {
  return {
    part,
    base: part,
    member: null,
    kind: part.slice(0, part.indexOf(':')) as SharedPartKind,
    change: 'change',
    design_impact: 'none',
    design_note: null,
    disputed: false,
    ...extra,
  };
}
