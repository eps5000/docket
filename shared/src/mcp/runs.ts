/**
 * Claiming and runs (MCP_SPEC §5.4): input and output schemas, including the
 * recovery fields (MCP_SPEC §3 "Workspaces, briefs and resources"; owner
 * decision 26) and `park_run`. Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { RESOURCE_KINDS } from '../enums.js';
import {
  agentLabel,
  commitSha,
  isoTime,
  itemId,
  mutationInput,
  mutationOutput,
  objectId,
  runIdField,
  text,
} from './common.js';
import { instructionsInput } from './agent-files.js';
import { CHECK_IN, COORDINATOR_PARK, LIMITS, TEXT_LIMITS } from './limits.js';
import { EXIT_LIMITS, EXIT_OUTCOMES } from '../exit-report.js';
import { branchInput } from './shared-changes.js';
export {
  taskContractSchema,
  taskStartComponentsSchema,
  measureTaskStart,
} from '../task-contract.js';
export type { TaskContract } from '../task-contract.js';
import {
  ACTIVITY_PHASES,
  ACTIVITY_WAIT_PHASES,
  itemSummarySchema,
  runStateSchema,
  waitCardSchema,
} from './types.js';

// ---- Recovery building blocks (MCP_SPEC §3; BUILD_SPEC §5.16) ----

/** Where the work lives, as passed to claim_lead and start_run. */
export const workspaceInput = z.strictObject({
  host: text(LIMITS.workspace_host).optional(),
  /** A remote URL or a name. */
  repo: text(LIMITS.workspace_repo).optional(),
  /** The worktree path. */
  path: text(LIMITS.workspace_path).optional(),
  branch: text(LIMITS.branch).optional(),
  /** e.g. `origin/main`. */
  base_ref: text(LIMITS.branch).optional(),
  base_sha: commitSha.optional(),
});

/** A heartbeat's workspace patch: what you leave out stays as it is. */
export const workspacePatchInput = z.strictObject({
  head_sha: commitSha.optional(),
  pushed_sha: commitSha.optional(),
  /** Uncommitted changes. */
  dirty: z.boolean().optional(),
  path: text(LIMITS.workspace_path).optional(),
  branch: text(LIMITS.branch).optional(),
});

/** The orchestrator's own IDs (for example Orca's). */
export const orchestratorInput = z.strictObject({
  name: text(LIMITS.orchestrator_name),
  dispatch_id: objectId.optional(),
  task_id: objectId.optional(),
  run_id: objectId.optional(),
  /** Exact Orca processIncarnation for the worker assigned to this Dispatch. */
  worker_session_id: text(128).optional(),
  /** Server-issued MCP session ID obtained by the coordinator from whoami. */
  session_id: text(64).optional(),
});

/** UTF-8 bytes of a value's JSON (no TextEncoder: shared builds without DOM or Node types). */
export function jsonBytes(value: unknown): number {
  let bytes = 0;
  for (const ch of JSON.stringify(value) ?? '') {
    const code = ch.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** A namespaced map (`{"orca": {...}}`), ≤ 2 KB of JSON, stored as it is and never interpreted. */
export const externalInput = z
  .record(z.string().min(1).max(LIMITS.external_key), z.unknown())
  .refine((value) => jsonBytes(value) <= LIMITS.external_bytes, {
    error: `must be at most ${LIMITS.external_bytes} bytes of JSON`,
  });

/** Brief text: stored byte for byte as a `brief` document, so it is not trimmed. */
export const briefInput = z.string().min(1).max(LIMITS.brief);

/** The recovery fields claim_lead and start_run share (MCP_SPEC §5.4). */
const recoveryFields = {
  workspace: workspaceInput.optional(),
  orchestrator: orchestratorInput.optional(),
  /** The exact instructions the run was given (≤ 20,000), stored as an immutable `brief` document. */
  brief: briefInput.optional(),
  /** Or an existing document version as the brief. */
  brief_document_version_id: objectId.optional(),
  external: externalInput.optional(),
} as const;

/** `brief` and `brief_document_version_id` are mutually exclusive. */
function oneBrief(
  value: { brief?: string; brief_document_version_id?: string },
  ctx: z.RefinementCtx,
): void {
  if (value.brief !== undefined && value.brief_document_version_id !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['brief_document_version_id'],
      message: 'Pass brief or brief_document_version_id, not both.',
    });
  }
}

/** Enough to find a resource again; at least one field. */
export const resourceLocatorInput = z
  .strictObject({
    pid: z.number().int().min(0).optional(),
    port: z.number().int().min(1).max(65_535).optional(),
    session_id: text(LIMITS.locator_text).optional(),
    container: text(LIMITS.locator_text).optional(),
    path: text(LIMITS.workspace_path).optional(),
    host: text(LIMITS.locator_text).optional(),
  })
  .refine((l) => Object.values(l).some((v) => v !== undefined), {
    error: 'must name at least one of pid, port, session_id, container, path or host',
  });

export const resourceStartInput = z.strictObject({
  kind: z.enum(RESOURCE_KINDS),
  /** e.g. `dev server :5173`. */
  label: text(LIMITS.resource_label),
  locator: resourceLocatorInput,
});

export const resourceReleaseInput = z.strictObject({
  resource_id: objectId,
  note: text(LIMITS.release_note).optional(),
});

/** What a parked run waits on. */
export const waitingOnInput = z.strictObject({
  items: z.array(itemId).min(1).max(LIMITS.waiting_on_items_max).optional(),
  orchestrator: z.boolean().optional(),
  person: z.boolean().optional(),
  until: isoTime.optional(),
  /** External wake for a coordinator wait. Docket records it but cannot deliver it. */
  wake: z
    .strictObject({
      actor: text(LIMITS.orchestrator_name),
      event: text(160).regex(/^[^\r\n<>]*$/, 'Name one short event, not raw output.'),
      due_at: isoTime,
      source_item: itemId.optional(),
    })
    .optional(),
});

/**
 * Decision 61: how the run finished. `partial` lists what is left, why, and
 * what would finish it (another ticket, a flag, an environment, an owner
 * decision), and optionally that ticket. A complete exit lists nothing.
 */
export const exitInput = z
  .object({
    outcome: z.enum(EXIT_OUTCOMES),
    left: z
      .array(
        z.object({
          text: text(EXIT_LIMITS.text),
          why: text(EXIT_LIMITS.text),
          needs: text(EXIT_LIMITS.text),
          item: itemId.optional(),
        }),
      )
      .max(EXIT_LIMITS.left_max)
      .optional(),
  })
  .superRefine((value, ctx) => {
    const left = value.left?.length ?? 0;
    if (value.outcome === 'partial' && left === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['left'],
        message: 'A partial exit lists what is left: text, why and needs for each.',
      });
    }
    if (value.outcome === 'complete' && left > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['left'],
        message: 'A complete exit leaves nothing. Use outcome partial to list what is left.',
      });
    }
  });

// ---- Declared activity (DKT-134; BUILD_SPEC §5.51) ----

/**
 * A typed phase and a bounded next check-in, shared by `heartbeat` and
 * `update_run_status`. A statement, never a liveness signal: it doesn't park
 * the run or extend its lease.
 */
const activityFields = {
  phase: z.enum(ACTIVITY_PHASES).optional(),
  /** Minutes until the run next checks in; required with a wait phase (ci, review, handoff). */
  check_in_minutes: z.number().int().min(1).max(CHECK_IN.max_minutes).optional(),
} as const;

function checkActivity(
  value: { phase?: string; check_in_minutes?: number },
  ctx: z.RefinementCtx,
): void {
  if (value.check_in_minutes !== undefined && value.phase === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['phase'],
      message: 'A check-in goes with a phase: pass phase too.',
    });
  }
  if (
    value.phase !== undefined &&
    (ACTIVITY_WAIT_PHASES as readonly string[]).includes(value.phase) &&
    value.check_in_minutes === undefined
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['check_in_minutes'],
      message: `A ${value.phase} wait names when you'll check in: pass check_in_minutes.`,
    });
  }
}

// ---- claim_lead ----

export const claimLeadInput = mutationInput({
  id: itemId,
  /** DKT-396: issue a private resume credential only to clients that can retain it. */
  resume_capability: z.literal(true).optional(),
  /** For example `orca-w3`. */
  agent_label: agentLabel.optional(),
  ...recoveryFields,
  /** Decision 30: the installed `docket-check` script's output (MCP_SPEC §5.4; BUILD_SPEC §5.19). */
  instructions: instructionsInput.optional(),
  /**
   * Decision 36 (MCP_SPEC §5.15): the branch the work will be on, for the
   * conflict radar. Defaults to `workspace.branch`.
   */
  branch: branchInput.optional(),
  /**
   * Decision 42: the stable name of the session that owns this story. Workers
   * under one producer hand it between them without it returning to Ready.
   */
  producer: text(LIMITS.orchestrator_name).optional(),
}).superRefine(oneBrief);
export const claimLeadOutput = mutationOutput({
  run_id: z.string(),
  item: itemSummarySchema,
  lease_expires_at: z.string(),
  /** Decision 49: the branch to use, when none was given; its last segment names the worktree. */
  branch_hint: z.string().optional(),
  /** Decision 56: this repo's installed files are behind, and how to take the update. */
  agent_files_update: z.string().optional(),
});

// ---- release_lead ----

export const releaseLeadInput = mutationInput({
  id: itemId,
  run_id: runIdField,
  reason: text(TEXT_LIMITS.note),
  /** Decision 42: under a producer, give the story up (back to Ready) instead of handing it on. */
  release_story: z.boolean().optional(),
  exit: exitInput.optional(),
  /**
   * DKT-158: as the ticket's epic's recorded producer, with run_id your own live run, end
   * the stale lead run holding `id` and return the ticket to Ready, when Docket judges it safe.
   */
  take_over: z.boolean().optional(),
});
export const releaseLeadOutput = mutationOutput({ item: itemSummarySchema });

// ---- start_run ----

export const startRunInput = mutationInput({
  id: itemId,
  /** DKT-396: preserve legacy session behavior unless the client opts in. */
  resume_capability: z.literal(true).optional(),
  parent_run_id: runIdField,
  dispatch: z.enum(['verifier', 'reviewer', 'planner', 'investigator']).optional(),
  head_sha: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  agent_label: agentLabel.optional(),
  /** DKT-372: verify a stale lead's unknown worktree before takeover. */
  triage: z.boolean().optional(),
  ...recoveryFields,
}).superRefine(oneBrief);
export const startRunOutput = mutationOutput({ run_id: z.string() });

// Session recovery does not name `run_id`: the MCP pre-handler must not
// signal or resume a parked run before the old-session proof is checked.
export const recoverRunSessionInput = z
  .strictObject({
    target_run_id: runIdField,
    previous_session_id: text(64).optional(),
    /** DKT-396: a private per-run proof issued at claim/start and rotated on rebind. */
    resume_token: text(128).optional(),
    /** Persisted by the client before rebind; 32 CSPRNG bytes, base64url. */
    next_resume_token: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional(),
    role: z.enum(['implementer', 'coordinator']),
    // Older stored coordinator names may be 100 characters even though new
    // claims are capped at 40; recovery must preserve their answer path.
    agent_label: text(100).optional(),
    dispatch_id: objectId.optional(),
  })
  .refine((value) => !!value.previous_session_id !== !!value.resume_token, {
    message: 'Pass exactly one recovery proof: previous_session_id or resume_token.',
  })
  .refine((value) => !value.next_resume_token || !!value.resume_token, {
    message: 'next_resume_token requires resume_token.',
  });
export const recoverRunSessionOutput = mutationOutput({
  target_run_id: z.string(),
  role: z.enum(['implementer', 'coordinator']),
  recovered: z.literal(true),
});

// ---- heartbeat ----

export const heartbeatInput = mutationInput({
  run_id: runIdField,
  current_step_id: objectId.optional(),
  /** Short; shown as the run's "doing" line. */
  note: text(TEXT_LIMITS.note).optional(),
  workspace: workspacePatchInput.optional(),
  /** ≤ 10 per call; each gets an `rsc_…` ID. */
  resources_started: z
    .array(resourceStartInput)
    .min(1)
    .max(LIMITS.resources_started_max)
    .optional(),
  resources_released: z
    .array(resourceReleaseInput)
    .min(1)
    .max(LIMITS.resources_released_max)
    .optional(),
  external: externalInput.optional(),
  ...activityFields,
}).superRefine(checkActivity);
export const heartbeatOutput = mutationOutput({
  run_state: runStateSchema,
  lease_expires_at: z.string().nullable(),
  /** The new resources have IDs `rsc_…`. */
  resources: z.array(z.object({ id: z.string(), label: z.string() })),
});

// ---- finish_run ----

export const finishRunInput = mutationInput({
  run_id: runIdField,
  result: z.enum(['finished', 'failed']),
  summary: text(LIMITS.run_summary),
  /** Shown monospaced. */
  error: text(LIMITS.run_error).optional(),
  exit: exitInput.optional(),
});
/**
 * Finishing with unreleased resources or unpushed commits succeeds but warns
 * (`warnings`, from `mutationOutput`): `1 resource still declared: dev server :5173`.
 */
export const finishRunOutput = mutationOutput({
  run_state: runStateSchema,
  /** DKT-783: the ticket closed first and Docket ended the run; nothing to fix. */
  ended_by: z.literal('ticket_closed').optional(),
});

// ---- park_run ----

export const parkRunInput = mutationInput({
  run_id: runIdField,
  reason: text(LIMITS.park_reason),
  waiting_on: waitingOnInput.optional(),
  exit: exitInput.optional(),
});
export const parkRunOutput = mutationOutput({
  run_state: z.literal('parked'),
  resume_ready: z.boolean(),
  /** Decision 45: what it waits for, who can move that, and how it resumes. */
  wait: waitCardSchema.optional(),
});

// ---- update_run_status (decision 42) ----

/**
 * A named coordinator updates the status of an item's lead run without its
 * `run_id`, so the call is never the run's own signal. It grants no claim,
 * close, review or owner power. With `park_minutes` (decision 44) it parks or
 * renews the run for a limited time; when that ends, the run goes back to a
 * short lease on its own.
 */
export const updateRunStatusInput = mutationInput({
  id: itemId,
  /** The run's recorded orchestrator, or a coordinator the owner registered for the project. */
  coordinator: text(LIMITS.orchestrator_name),
  /** Replaces the run's "doing" line. */
  current_action: text(TEXT_LIMITS.note).optional(),
  /** A parked run, or with `park_minutes`. */
  park_reason: text(LIMITS.park_reason).optional(),
  /** A parked run, or with `park_minutes`. Replaces what it waits on. */
  waiting_on: waitingOnInput.optional(),
  /** Decision 44: park or renew for this long. A new park also needs a reason and waiting_on. */
  park_minutes: z.number().int().min(1).max(COORDINATOR_PARK.max_minutes).optional(),
  /** Resume a parked run, or end a coordinator's park early. Not with the park fields. */
  resume: z.literal(true).optional(),
  /** DKT-134: the run's phase and next check-in, as the coordinator's statement. */
  ...activityFields,
  /** Verified external Orca observation; never a signal from the claimed run. */
  dispatch_observation: z
    .strictObject({
      claimed_run: objectId,
      dispatch_id: z
        .string()
        .regex(/^ctx_[A-Za-z0-9_-]{1,96}$/, 'Use the exact Orca ctx_ dispatch ID.'),
      state: z.enum([
        'live',
        'failed',
        'exited',
        'supervisor_unavailable',
        'supervisor_disabled',
        'supervisor_missing_target',
      ]),
    })
    .optional(),
}).superRefine((value, ctx) => {
  if (
    value.current_action === undefined &&
    value.park_reason === undefined &&
    value.waiting_on === undefined &&
    value.park_minutes === undefined &&
    value.resume === undefined &&
    value.dispatch_observation === undefined &&
    value.phase === undefined
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['current_action'],
      message:
        'Pass current_action, phase, park_reason, waiting_on, park_minutes, resume or dispatch_observation.',
    });
  }
  checkActivity(value, ctx);
  if (
    value.resume &&
    (value.park_reason !== undefined ||
      value.waiting_on !== undefined ||
      value.park_minutes !== undefined)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['resume'],
      message: 'Resume, or change what it waits on, not both.',
    });
  }
  if (
    value.dispatch_observation &&
    (value.current_action !== undefined ||
      value.park_reason !== undefined ||
      value.waiting_on !== undefined ||
      value.park_minutes !== undefined ||
      value.phase !== undefined ||
      value.resume)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['dispatch_observation'],
      message: 'Report an Orca observation alone; it must not change or resume the run.',
    });
  }
});
export const updateRunStatusOutput = mutationOutput({
  id: z.string(),
  run_state: runStateSchema,
  updated_by: z.string(),
  resume_ready: z.boolean(),
  /** Decision 44: when a coordinator's park ends, while one holds. */
  parked_until: z.string().optional(),
});
