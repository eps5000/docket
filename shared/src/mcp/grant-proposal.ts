/** Fields an agent may propose for an owner to review in an action-gap answer. */
import { z } from 'zod';
import { objectId, projectKey, text } from './common.js';

export const GRANT_ROLE = 'agent';
export const GRANT_ROLE_MESSAGE = `Grant role must be ${GRANT_ROLE}.`;

const exact = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((s) => !s.includes('*'), 'Use an exact value.');

export const grantProposalFields = z.strictObject({
  project: projectKey,
  scope: z.strictObject({ kind: z.enum(['project', 'epic', 'item']), id: objectId.nullish() }),
  descendants: z.array(objectId).max(200),
  operation: exact,
  target: exact,
  environment: exact,
  role: exact.refine((role): boolean => role === GRANT_ROLE, GRANT_ROLE_MESSAGE),
  required_outcome: text(2000),
  red_lines: z
    .array(
      z.strictObject({ operation: exact, target: exact.optional(), environment: exact.optional() }),
    )
    .max(50),
  delegated_choices: z.array(exact).max(50),
  owner_only_choices: z.array(exact).max(50),
  max_uses: z.number().int().min(1).max(100),
  expires_at: z.iso.datetime(),
  supersedes_id: objectId.nullish(),
});
export type GrantProposalFields = z.infer<typeof grantProposalFields>;
