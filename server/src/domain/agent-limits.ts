/**
 * DKT-447: the runner's report that an agent is at its usage limit. One `agent_limit` capacity
 * fact per agent: the dispatcher holds that agent for new starts until `reset_at`. The write's
 * event schedules a dispatcher pass (BUILD_SPEC 5.75), so nothing here plans starts itself.
 */
import { ToolError } from '@docket/shared';
import type { WriteContext } from './write.js';
import { active } from './dispatches.js';
import { newId } from './ids.js';

/** A weekly limit plus a margin: a later reset is a mistake that must not hold an agent for good. */
export const AGENT_LIMIT_MAX_MS = 8 * 24 * 60 * 60_000;

const utcClock = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

export function recordAgentLimit(
  w: WriteContext,
  dispatchId: string,
  token: string,
  input: { agent: string; reset_at: string; observed_at?: string },
) {
  const dispatch = active(w, dispatchId, token);
  const resetAt = new Date(input.reset_at).toISOString();
  if (Date.parse(resetAt) - Date.parse(w.now) > AGENT_LIMIT_MAX_MS)
    throw new ToolError('validation', 'A usage limit resets within eight days.');
  // A report from the runner's future is taken as of now.
  const observedAt =
    input.observed_at && input.observed_at <= w.now
      ? new Date(input.observed_at).toISOString()
      : w.now;
  const stored = w.db.sqlite
    .prepare(
      "SELECT id, reset_at, observed_at FROM capacity_facts WHERE kind = 'agent_limit' AND key = ?",
    )
    .get(input.agent) as { id: string; reset_at: string | null; observed_at: string } | undefined;
  const fact = (row: { reset_at: string | null; observed_at: string }) => ({
    agent: input.agent,
    reset_at: row.reset_at,
    observed_at: row.observed_at,
  });
  // An older observation, delivered late, never replaces a newer one.
  if (stored && stored.observed_at > observedAt) return { fact: fact(stored), replaced: false };
  const value_json = JSON.stringify({
    agent: input.agent,
    dispatch_id: dispatch.id,
    item_id: dispatch.item_id,
  });
  if (stored)
    w.update('capacity_facts', stored.id, {
      reset_at: resetAt,
      observed_at: observedAt,
      value_json,
    });
  else
    w.insert('capacity_facts', {
      id: newId('cf'),
      kind: 'agent_limit',
      key: input.agent,
      value_json,
      reset_at: resetAt,
      observed_at: observedAt,
    });
  w.event({
    type: 'worker.updated',
    summary: `Runner reported a usage limit: ${input.agent} until ${utcClock(resetAt)}`,
    item_id: dispatch.item_id,
    project_key: dispatch.project_key,
    objects: [{ kind: 'dispatch', id: dispatch.id }],
    data: { agent_limit: { agent: input.agent, reset_at: resetAt, dispatch_id: dispatch.id } },
  });
  return {
    fact: { agent: input.agent, reset_at: resetAt, observed_at: observedAt },
    replaced: !!stored,
  };
}
