/** DKT-441 owner worker storage routes. No route starts a worker. */
import { boxProjectSchema, boxAccountSchema } from '../box-settings.js';
import { z } from 'zod';
import { itemId, projectKey } from '../mcp/common.js';
import { chatId } from './chats.js';
import { expectedVersion, input, jsonResponse, noInput, ownerMutationOutput } from './common.js';
import { json, route } from './route.js';

const machineId = z.string().regex(/^wm_[A-Za-z0-9]+$/);
const idempotencyKey = z.string().min(1).max(100);
const command = z.array(z.string().min(1).max(500)).min(1).max(30);
const config = z.union([
  input({}),
  input({ target: z.string().min(1).max(200), work_dir: z.string().min(1).max(1000) }),
  input({
    provider: z.string().min(1).max(100),
    box_settings: boxAccountSchema.optional(),
    snapshot_ensure: command.optional(),
    snapshot_prune: command.optional(),
    create: command,
    reach: command,
    list: command,
    delete: command,
    setup: command.optional(),
    stop: command.optional(),
    stop_keeps_files: z.boolean().optional(),
    target: z.string().min(1).max(200).optional(),
    work_dir: z.string().min(1).max(1000).optional(),
    name_prefix: z.string().min(1).max(100).optional(),
  }),
]);
const price = z.number().finite().min(0).max(100000).nullable().optional();
const machineBody = input({
  project_key: projectKey.nullable().optional(),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['local', 'ssh', 'box']),
  // Report nested account failures before the union tries local and SSH configs.
  config: z.preprocess((raw, ctx) => {
    if (raw && typeof raw === 'object' && 'box_settings' in raw) {
      const result = boxAccountSchema.safeParse(raw.box_settings);
      if (!result.success)
        for (const issue of result.error.issues)
          ctx.addIssue({
            code: 'custom',
            message: issue.message,
            path: ['box_settings', ...issue.path],
          });
    }
    return raw;
  }, config),
  slots: z.number().int().min(1).max(100).nullable(),
  sort: z.number().int().min(0),
  hourly_price_usd: price,
  weekly_cap_usd: price,
  idempotency_key: idempotencyKey,
});
export const workerMachineSchema = z.object({
  id: machineId,
  project_key: projectKey.nullable(),
  name: z.string(),
  kind: z.enum(['local', 'ssh', 'box']),
  config,
  slots: z.number().nullable(),
  used_slots: z.number().int().nonnegative().optional(),
  /** DKT-701: of used_slots, the boxes whose worker ended or was lost, not reported deleted. */
  left_slots: z.number().int().nonnegative().optional(),
  sort: z.number(),
  hourly_price_usd: z.number().nullable(),
  weekly_cap_usd: z.number().nullable(),
  state: z.string(),
  /** A box machine's provider, from its failed starts; `state` is what the runner reports. */
  health: z
    .object({
      state: z.enum(['working', 'paused', 'not_working']),
      message: z.string().nullable(),
      /** When the pause ends, or when one trial may start. */
      until: z.string().nullable(),
    })
    .optional(),
  /** DKT-452: why the provider's weekly cap starts no new box on this machine, or null. */
  cap_wait: z.string().nullable().optional(),
  facts: z.record(z.string(), z.unknown()),
  last_seen: z.string().nullable(),
  version: z.number().int(),
});
const roleAgents = z.record(z.string().min(1).max(60), z.string().min(1).max(100));
const remoteSignIn = z.record(
  z.string().min(1).max(100),
  z.enum(['copy_from_this_pc', 'signed_in_on_machine']),
);
const settingsBody = input({
  started_by: z.enum(['orca', 'docket']),
  total_workers: z.number().int().min(1).max(100).nullable(),
  role_agents: roleAgents,
  own_starts: z.enum(['over_cap_after_confirm', 'within_caps']),
  remote_sign_in: remoteSignIn,
  memory_threshold_mb: z.number().int().min(1).nullable(),
  held: z.boolean(),
  expected_version: expectedVersion,
  idempotency_key: idempotencyKey,
});
export const workerSettingsSchema = z.object({
  project_key: projectKey,
  started_by: z.enum(['orca', 'docket']),
  total_workers: z.number().nullable(),
  role_agents: roleAgents,
  own_starts: z.enum(['over_cap_after_confirm', 'within_caps']),
  remote_sign_in: remoteSignIn,
  memory_threshold_mb: z.number().nullable(),
  held: z.boolean(),
  version: z.number().int(),
});
const holdBody = input({
  held: z.boolean(),
  expected_version: expectedVersion,
  idempotency_key: idempotencyKey,
});
const holdResponse = ownerMutationOutput({
  scope: z.enum(['project', 'epic']),
  held: z.boolean(),
  affected_waiting_count: z.number().int().min(0),
});
const messageBody = input({
  text: z.string().trim().min(1).max(4000),
  expected_version: expectedVersion.optional(),
  idempotency_key: idempotencyKey,
});

export const workersRoutes = {
  'workers.message': route({
    method: 'POST',
    path: '/api/dispatches/:id/messages',
    group: 'workers',
    params: input({ id: z.string().regex(/^dp_[A-Za-z0-9_]+$/) }),
    query: noInput,
    body: messageBody,
    response: json(
      ownerMutationOutput({
        message_id: z.string().regex(/^msg_[A-Za-z0-9_]+$/),
        dispatch_id: z.string().regex(/^dp_[A-Za-z0-9_]+$/),
        state: z.literal('queued'),
      }),
    ),
  }),
  /** DKT-738: the owner's Start; `over_cap` after a confirm that Settings allow. */
  'workers.start': route({
    method: 'POST',
    path: '/api/items/:id/workers',
    group: 'workers',
    params: input({ id: itemId }),
    query: noInput,
    body: input({ over_cap: z.literal(true).optional(), idempotency_key: idempotencyKey }),
    response: json(
      ownerMutationOutput({
        dispatch_id: z.string().regex(/^dp_[A-Za-z0-9_]+$/),
        item_id: itemId,
        role: z.literal('implementer'),
        machine_id: z.string().nullable(),
        agent: z.string().nullable(),
        reason: z.string(),
        over_cap: z.boolean(),
      }),
    ),
  }),
  /** DKT-687: the owner's Stop. A claimed run is parked in the same write; nothing restarts it. */
  'workers.stop': route({
    method: 'POST',
    path: '/api/dispatches/:id/stop',
    group: 'workers',
    params: input({ id: z.string().regex(/^dp_[A-Za-z0-9_]+$/) }),
    query: noInput,
    body: input({ expected_version: expectedVersion.optional(), idempotency_key: idempotencyKey }),
    response: json(
      ownerMutationOutput({
        dispatch_id: z.string().regex(/^dp_[A-Za-z0-9_]+$/),
        state: z.string(),
        run_id: z.string().nullable(),
        run_state: z.string().nullable(),
        stopped_by_owner_at: z.string().nullable(),
      }),
    ),
  }),
  /**
   * DKT-701: the owner says that a box left behind is gone. DKT-527's own function clears it, only
   * for a dispatch that ended or was lost, and only for this Docket's box.
   */
  'workers.boxGone': route({
    method: 'POST',
    path: '/api/dispatches/:id/box-gone',
    group: 'workers',
    params: input({ id: z.string().regex(/^dp_[A-Za-z0-9_]+$/) }),
    query: noInput,
    body: input({ idempotency_key: idempotencyKey }),
    response: json(
      ownerMutationOutput({
        dispatch_id: z.string().regex(/^dp_[A-Za-z0-9_]+$/),
        box_state: z.literal('deleted'),
      }),
    ),
  }),
  'workers.list': route({
    method: 'GET',
    path: '/api/workers',
    group: 'workers',
    params: noInput,
    query: input({ project: projectKey.optional() }),
    body: null,
    response: json(
      jsonResponse({
        machines: z.array(
          workerMachineSchema.extend({
            project_prices_usd: z.record(projectKey, z.number()).optional(),
            budget_wait_projects: z.array(projectKey).optional(),
          }),
        ),
        groups: z.array(
          z.object({
            epic_id: itemId.nullable(),
            project: z.string(),
            title: z.string(),
            producer_label: z.string().nullable(),
            held: z.boolean(),
            hold_version: z.number().int(),
            week_cost_usd: z.number(),
            rows: z.array(
              z.object({
                role: z.string(),
                item_id: itemId,
                /** DKT-452: these optional fields are what the Workers rows show. */
                title: z.string().optional(),
                /** DKT-453: when this worker was queued, and who started it. */
                started_at: z.string().optional(),
                started_by: z.enum(['docket', 'owner', 'producer']).optional(),
                /** The producer row's epic chat, when it has one. */
                chat_id: chatId.nullable().optional(),
                /** The newest message to this worker, from anyone. */
                last_message: z
                  .object({
                    from: z.enum(['owner', 'producer', 'docket']),
                    state: z.enum(['queued', 'delivered']),
                    created_at: z.string(),
                  })
                  .nullable()
                  .optional(),
                /** The owner's newest message while undelivered, also one to an earlier worker. */
                owner_message: z
                  .object({ created_at: z.string(), earlier: z.boolean() })
                  .nullable()
                  .optional(),
                /** When its producer was woken for the stall that it is in now. */
                producer_told_at: z.string().nullable().optional(),
                ended_at: z.string().nullable().optional(),
                /** How an ended dispatch ended, when its runner said. */
                end_outcome: z.string().nullable().optional(),
                /** DKT-687: when the owner stopped it; a later message's wake clears it. */
                stopped_by_owner_at: z.string().nullable().optional(),
                /** DKT-738: its ticket's status, sent with a stop record; Start needs In progress. */
                item_status: z.string().optional(),
                /** True when the run's saved workspace is damaged. */
                workspace_unreadable: z.boolean().optional(),
                /**
                 * DKT-447: an open worker left an agent at its usage limit for `agent` (the one it
                 * works on now), until that limit resets at `until`.
                 */
                switched: z.object({ agent: z.string(), until: z.string() }).optional(),
                dispatch_id: z.string().nullable(),
                run_id: z.string().nullable(),
                machine_id: machineId.nullable(),
                agent: z.string().nullable(),
                model: z.string().nullable(),
                state: z.string(),
                reason: z.string().nullable(),
                /**
                 * The runner's text, evidence and not a sentence of Docket: the end of `reason`, or
                 * else why a wake or a box start failed. The page shows it only behind Details.
                 */
                failure: z.string().optional(),
                elapsed_ms: z.number().nullable(),
                last_output: z.string().nullable(),
                last_output_at: z.string().nullable(),
                last_write_at: z.string().nullable(),
                restarts: z.number().int().nonnegative(),
                box_hours: z.number().nullable(),
                box_cost_usd: z.number().nullable(),
                agent_tokens: z.number().nullable(),
                agent_cost_usd: z.number().nullable(),
                cost_usd: z.number().nullable(),
              }),
            ),
          }),
        ),
        waiting: z.array(
          z.object({
            item_id: itemId,
            title: z.string().optional(),
            project: z.string(),
            epic: itemId.nullable(),
            role: z.string(),
            reason: z.string(),
            /** As a row's `failure`. */
            failure: z.string().optional(),
            /** When the limit in `reason` ends. */
            until: z.string().nullable().optional(),
          }),
        ),
        insights: z
          .array(
            z.discriminatedUnion('kind', [
              z.object({
                kind: z.literal('over_budget'),
                provider: z.string(),
                amount: z.number(),
                workers: z.array(z.string()),
              }),
              z.object({
                kind: z.literal('strays'),
                provider: z.string(),
                machine_id: z.string(),
                count: z.number(),
                hourly_cost_usd: z.number().nullable(),
              }),
              z.object({
                kind: z.literal('unusual_week'),
                provider: z.string(),
                this_week: z.number(),
                usual_week: z.number(),
                ratio: z.number(),
                boxes_this_week: z.number(),
                usual_boxes: z.number(),
              }),
            ]),
          )
          .optional(),
        /**
         * DKT-701: each box whose worker ended, was lost or is parked (after 15 minutes, or at once
         * with the runner's notice) and that isn't reported deleted; this Docket's boxes only.
         */
        left_boxes: z
          .array(
            z.object({
              dispatch_id: z.string(),
              item_id: itemId,
              title: z.string(),
              project: z.string(),
              epic: itemId.nullable(),
              state: z.enum(['ended', 'lost', 'parked']),
              /** When it ended, was lost or parked. */
              since: z.string(),
              /** "branch …", or a requested worker's "commit …"; null when unknown. */
              work: z.string().nullable(),
              box_name: z.string(),
              provider: z.string().nullable(),
              /** The provider as its machine card names it, when the box is that machine's. */
              provider_name: z.string().nullable(),
              hourly_price_usd: z.number().nullable(),
              provider_delete_at: z.string().nullable().optional(),
              finding: z
                .enum(['work_not_on_origin', 'work_unreadable', 'delete_failed'])
                .nullable(),
              notice: z.enum(['kept', 'cant_delete', 'cant_list', 'record_unknown']).nullable(),
            }),
          )
          .optional(),
        /**
         * DKT-793: each box that this Docket can't own (another instance's name, or one from before
         * instances) and that isn't reported deleted, of a worker that ended, was lost or is
         * parked. Named only: it holds no slot, cost or cap here, and has no This box is gone.
         */
        other_boxes: z
          .array(
            z.object({
              dispatch_id: z.string(),
              item_id: itemId,
              title: z.string(),
              project: z.string(),
              state: z.enum(['ended', 'lost', 'parked']),
              /** When it ended, was lost or parked. */
              since: z.string(),
              box_name: z.string(),
              /** The instance its name carries; null for a name from before instances. */
              instance: z.string().nullable(),
              provider: z.string().nullable(),
              /** The provider as its machine card names it, when the box is that machine's. */
              provider_name: z.string().nullable(),
              hourly_price_usd: z.number().nullable(),
            }),
          )
          .optional(),
        /** DKT-452: the shown projects that Docket starts workers for. */
        docket_projects: z.array(projectKey).optional(),
        week_cost_usd: z.number(),
        provider_budgets: z
          .array(
            z.object({
              provider: z.string(),
              weekly_cap_usd: z.number().nullable(),
              budget_wait_projects: z.array(projectKey),
            }),
          )
          .optional(),
        weekly_provider_costs: z.array(
          z.object({ machine_id: machineId, provider: z.string(), cost_usd: z.number() }),
        ),
        runner: z.object({
          state: z.enum(['working', 'off']),
          last_seen_at: z.string().nullable(),
        }),
      }),
    ),
  }),
  'workers.machines': route({
    method: 'GET',
    path: '/api/worker-machines',
    group: 'workers',
    params: noInput,
    query: input({ project: projectKey.optional() }),
    body: null,
    response: json(jsonResponse({ machines: z.array(workerMachineSchema) })),
  }),
  'workers.createMachine': route({
    method: 'POST',
    path: '/api/worker-machines',
    group: 'workers',
    params: noInput,
    query: noInput,
    body: machineBody,
    response: json(ownerMutationOutput({ machine: workerMachineSchema })),
  }),
  'workers.updateMachine': route({
    method: 'PUT',
    path: '/api/worker-machines/:id',
    group: 'workers',
    params: input({ id: machineId }),
    query: noInput,
    body: machineBody.extend({ expected_version: expectedVersion }),
    response: json(ownerMutationOutput({ machine: workerMachineSchema })),
  }),
  'workers.sandbox': route({
    method: 'GET',
    path: '/api/projects/:key/worker-machines/:id/sandbox',
    group: 'workers',
    params: input({ key: projectKey, id: machineId }),
    query: noInput,
    body: null,
    response: json(
      jsonResponse({ settings: boxProjectSchema.nullable(), version: expectedVersion }),
    ),
  }),
  'workers.saveSandbox': route({
    method: 'PUT',
    path: '/api/projects/:key/worker-machines/:id/sandbox',
    group: 'workers',
    params: input({ key: projectKey, id: machineId }),
    query: noInput,
    body: input({
      settings: boxProjectSchema,
      expected_version: expectedVersion,
      idempotency_key: idempotencyKey,
    }),
    response: json(ownerMutationOutput({ settings: boxProjectSchema, version: expectedVersion })),
  }),
  'workers.settings': route({
    method: 'GET',
    path: '/api/projects/:key/worker-settings',
    group: 'workers',
    params: input({ key: projectKey }),
    query: noInput,
    body: null,
    response: json(jsonResponse({ settings: workerSettingsSchema })),
  }),
  'workers.saveSettings': route({
    method: 'PUT',
    path: '/api/projects/:key/worker-settings',
    group: 'workers',
    params: input({ key: projectKey }),
    query: noInput,
    body: settingsBody,
    response: json(
      ownerMutationOutput({ settings: workerSettingsSchema, waiting: z.array(z.string()) }),
    ),
  }),
  'workers.holdProject': route({
    method: 'PUT',
    path: '/api/projects/:key/hold',
    group: 'workers',
    params: input({ key: projectKey }),
    query: noInput,
    body: holdBody,
    response: json(holdResponse),
  }),
  'workers.holdEpic': route({
    method: 'PUT',
    path: '/api/items/:id/hold',
    group: 'workers',
    params: input({ id: itemId }),
    query: noInput,
    body: holdBody,
    response: json(holdResponse),
  }),
} as const;
