/** DKT-441 owner worker storage routes. No route starts a worker. */
import { z } from 'zod';
import { itemId, projectKey } from '../mcp/common.js';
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
    create: command,
    reach: command,
    list: command,
    delete: command,
    setup: command.optional(),
    name_prefix: z.string().min(1).max(100).optional(),
  }),
]);
const price = z.number().finite().min(0).max(100000).nullable().optional();
const machineBody = input({
  project_key: projectKey.nullable().optional(),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['local', 'ssh', 'box']),
  config,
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
  sort: z.number(),
  hourly_price_usd: z.number().nullable(),
  weekly_cap_usd: z.number().nullable(),
  state: z.string(),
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

export const workersRoutes = {
  'workers.list': route({
    method: 'GET',
    path: '/api/workers',
    group: 'workers',
    params: noInput,
    query: input({ project: projectKey.optional() }),
    body: null,
    response: json(
      jsonResponse({
        machines: z.array(workerMachineSchema),
        groups: z.array(
          z.object({
            epic_id: itemId.nullable(),
            project: z.string(),
            title: z.string(),
            held: z.boolean(),
            hold_version: z.number().int(),
            rows: z.array(
              z.object({
                role: z.string(),
                item_id: itemId,
                machine_id: machineId.nullable(),
                agent: z.string().nullable(),
                state: z.string(),
                cost_usd: z.number().nullable(),
              }),
            ),
          }),
        ),
        waiting: z.array(
          z.object({
            item_id: itemId,
            project: z.string(),
            epic: itemId.nullable(),
            role: z.string(),
            reason: z.string(),
          }),
        ),
        week_cost_usd: z.number(),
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
