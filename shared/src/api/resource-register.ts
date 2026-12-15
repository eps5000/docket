/** DKT-174 private register contract. Identifiers are typed, bounded and never host paths. */
import { z } from 'zod';
import {
  MANAGED_REGISTER_KINDS,
  REGISTER_CUSTODY,
  REGISTER_KINDS,
  REGISTER_STATES,
} from '../enums.js';
import { input, noInput, queryInt } from './common.js';
import { json, route } from './route.js';

const token = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const host = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const iso = z.iso.datetime({ offset: true });
const positive = z.number().int().min(1);
/** A path under a host helper configured root. No absolute, parent or hidden segments. */
const relativePath = z
  .string()
  .max(240)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/);
const rootLocation = input({ root: token, relative_path: relativePath });
const repoLocation = input({ repo_id: token, root: token, relative_path: relativePath });

/** A host incarnation, not a reusable path, PID, port, name or session ID alone. */
export const registerIdentity = z.discriminatedUnion('kind', [
  input({
    kind: z.literal('worktree'),
    host,
    instance: token,
    repo: repoLocation,
    worktree: rootLocation,
  }),
  input({
    kind: z.literal('worker'),
    host,
    dispatch: token,
    orca_run: token,
    orca_task: token,
    workspace_instance: token,
    repo: repoLocation,
    worktree: rootLocation,
  }),
  input({
    kind: z.literal('process'),
    host,
    boot: token,
    pid: positive,
    created_at: iso,
    parent: token,
    repo: repoLocation.optional(),
  }),
  input({
    kind: z.literal('port'),
    host,
    boot: token,
    protocol: z.enum(['tcp', 'udp']),
    address: z.enum(['127.0.0.1', '::1']),
    port: z.number().int().min(1).max(65535),
    process: token,
    repo: repoLocation.optional(),
  }),
  input({
    kind: z.literal('container'),
    host,
    engine: token,
    container_id: z.string().regex(/^[a-f0-9]{64}$/),
    created_at: iso,
    repo: repoLocation.optional(),
  }),
  input({
    kind: z.literal('temp_dir'),
    host,
    root: token,
    nonce: token,
    file_id: token,
    /** Older receipts remain readable but cannot prove absence without their creator root. */
    root_id: token.optional(),
    repo: repoLocation.optional(),
  }),
]);
export type RegisterIdentity = z.infer<typeof registerIdentity>;

export const registerIntentBody = input({
  request_key: token.min(8),
  item_id: z.string().regex(/^[A-Z]{2,5}-\d+$/),
  run_id: token,
  kind: z.enum(MANAGED_REGISTER_KINDS),
  host_id: host,
  receipt_boundary: z.enum(['before_use', 'after_start']),
  lease_seconds: z.number().int().min(60).max(86_400),
});
export const registerReceiptBody = input({
  request_key: token.min(8),
  identity: registerIdentity,
  dispatch_id: token.optional(),
  observed_at: iso,
  measure_bytes: z.number().int().min(0).max(1_000_000_000_000).optional(),
});
/** DKT-175 host capability only; this field is never accepted by the local-trust client route. */
export const registerHostReceiptBody = registerReceiptBody.extend({
  old_holder_released: z.boolean().optional(),
});
export type RegisterHostReceipt = z.infer<typeof registerHostReceiptBody>;
export const registerOutcomeBody = input({
  request_key: token.min(8),
  outcome: z.enum(['failed', 'unknown']),
});
export const registerRenewBody = input({
  request_key: token.min(8),
  lease_seconds: z.number().int().min(60).max(86_400),
  observed_at: iso.optional(),
});
export const registerTransferBody = input({
  request_key: token.min(8),
  target_run_id: token,
  lease_seconds: z.number().int().min(60).max(86_400),
});
export const registerReleaseBody = input({ request_key: token.min(8) });
/** Only the installed host helper may assert one of these bounded observations. */
export const registerSettleBody = input({
  request_key: token.min(8),
  observed_at: iso,
  proof: z.discriminatedUnion('result', [
    input({ result: z.literal('absent'), identity: registerIdentity }),
    input({ result: z.literal('never_created'), ledger: z.literal('action_not_started') }),
  ]),
});
export const registerOwnerDispositionBody = input({
  action: z.enum(['stop', 'keep']),
  triage_seq: z.number().int().positive(),
});
const idParams = input({ id: token });
const registerRow = z.object({
  id: z.string(),
  request_key: z.string(),
  item_id: z.string(),
  /** DKT-753: null for a box or remote worktree whose dispatch has no run yet. */
  run_id: z.string().nullable(),
  pending_transfer_key: z.string().nullable(),
  dispatch_id: z.string().nullable(),
  kind: z.enum(REGISTER_KINDS),
  state: z.enum(REGISTER_STATES),
  custody: z.enum(REGISTER_CUSTODY),
  host_id: z.string(),
  identity: registerIdentity.nullable(),
  receipt_boundary: z.enum(['before_use', 'after_start']),
  lease_holder: z.string(),
  lease_expires_at: z.string(),
  lease_recheck_due: z.boolean(),
  observed_at: z.string().nullable(),
  observation_source: z.string().nullable(),
  measure_bytes: z.number().nullable(),
  measure_at: z.string().nullable(),
  hold_reason: z.string().nullable(),
  released_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  version: z.number(),
  next_action: z.string(),
});
export type RegisterRow = z.infer<typeof registerRow>;
const rowResponse = z.object({ mutation_id: z.string(), resource: registerRow });
const listResponse = z.object({ rows: z.array(registerRow), next_cursor: z.string().nullable() });
export const registerCoverageBody = input({
  kind: z.enum(MANAGED_REGISTER_KINDS),
  source: z.enum(['orca', 'git', 'process', 'port', 'docker', 'filesystem']),
  observed_at: iso,
  complete: z.boolean(),
  unmatched_count: z.number().int().min(0).max(10000),
  next_actor: z.enum(['coordinator', 'producer']),
});
export type RegisterCoverage = Omit<z.infer<typeof registerCoverageBody>, 'observed_at'> & {
  observed_at: string | null;
  held: boolean;
};
const coverageResponse = z.object({
  rows: z.array(registerCoverageBody.extend({ observed_at: iso.nullable(), held: z.boolean() })),
});
export const resourceRegisterRoutes = {
  'resourceRegister.list': route({
    method: 'GET',
    path: '/api/resource-register',
    group: 'recovery',
    params: noInput,
    query: input({
      item_id: z.string().optional(),
      run_id: z.string().optional(),
      kind: z.enum(REGISTER_KINDS).optional(),
      state: z.enum(REGISTER_STATES).optional(),
      limit: queryInt(1, 100).default(50),
      cursor: z.string().optional(),
    }),
    body: null,
    response: json(listResponse),
  }),
  'resourceRegister.hostList': route({
    method: 'GET',
    path: '/api/resource-register/host-list',
    group: 'recovery',
    auth: 'host',
    params: noInput,
    query: input({
      item_id: z.string().optional(),
      run_id: z.string().optional(),
      kind: z.enum(REGISTER_KINDS).optional(),
      state: z.enum(REGISTER_STATES).optional(),
      limit: queryInt(1, 100).default(50),
      cursor: z.string().optional(),
    }),
    body: null,
    response: json(listResponse),
  }),
  'resourceRegister.coverage': route({
    method: 'GET',
    path: '/api/resource-register/coverage',
    group: 'recovery',
    params: noInput,
    query: noInput,
    body: null,
    response: json(coverageResponse),
  }),
  'resourceRegister.hostCoverage': route({
    method: 'POST',
    path: '/api/resource-register/coverage/host-observation',
    group: 'recovery',
    auth: 'host',
    params: noInput,
    query: noInput,
    body: registerCoverageBody,
    response: json(coverageResponse),
  }),
  'resourceRegister.intent': route({
    method: 'POST',
    path: '/api/resource-register/intents',
    group: 'recovery',
    params: noInput,
    query: noInput,
    body: registerIntentBody,
    response: json(rowResponse),
  }),
  'resourceRegister.hostIntent': route({
    method: 'POST',
    path: '/api/resource-register/host-intents',
    group: 'recovery',
    auth: 'host',
    params: noInput,
    query: noInput,
    body: registerIntentBody,
    response: json(rowResponse.extend({ created: z.boolean() })),
  }),
  'resourceRegister.receipt': route({
    method: 'POST',
    path: '/api/resource-register/:id/receipt',
    group: 'recovery',
    params: idParams,
    query: noInput,
    body: registerReceiptBody,
    response: json(rowResponse),
  }),
  'resourceRegister.outcome': route({
    method: 'POST',
    path: '/api/resource-register/:id/outcome',
    group: 'recovery',
    params: idParams,
    query: noInput,
    body: registerOutcomeBody,
    response: json(rowResponse),
  }),
  'resourceRegister.renew': route({
    method: 'POST',
    path: '/api/resource-register/:id/renew',
    group: 'recovery',
    params: idParams,
    query: noInput,
    body: registerRenewBody,
    response: json(rowResponse),
  }),
  'resourceRegister.transfer': route({
    method: 'POST',
    path: '/api/resource-register/:id/transfer',
    group: 'recovery',
    params: idParams,
    query: noInput,
    body: registerTransferBody,
    response: json(rowResponse),
  }),
  'resourceRegister.release': route({
    method: 'POST',
    path: '/api/resource-register/:id/release',
    group: 'recovery',
    params: idParams,
    query: noInput,
    body: registerReleaseBody,
    response: json(rowResponse),
  }),
  'resourceRegister.hostReceipt': route({
    method: 'POST',
    path: '/api/resource-register/:id/host-receipt',
    group: 'recovery',
    auth: 'host',
    params: idParams,
    query: noInput,
    body: registerHostReceiptBody,
    response: json(rowResponse),
  }),
  'resourceRegister.hostOutcome': route({
    method: 'POST',
    path: '/api/resource-register/:id/host-outcome',
    group: 'recovery',
    auth: 'host',
    params: idParams,
    query: noInput,
    body: registerOutcomeBody,
    response: json(rowResponse),
  }),
  'resourceRegister.hostRenew': route({
    method: 'POST',
    path: '/api/resource-register/:id/host-renew',
    group: 'recovery',
    auth: 'host',
    params: idParams,
    query: noInput,
    body: registerRenewBody,
    response: json(rowResponse),
  }),
  'resourceRegister.hostRelease': route({
    method: 'POST',
    path: '/api/resource-register/:id/host-release',
    group: 'recovery',
    auth: 'host',
    params: idParams,
    query: noInput,
    body: registerReleaseBody,
    response: json(rowResponse),
  }),
  'resourceRegister.hostSettle': route({
    method: 'POST',
    path: '/api/resource-register/:id/host-settle',
    group: 'recovery',
    auth: 'host',
    params: idParams,
    query: noInput,
    body: registerSettleBody,
    response: json(rowResponse),
  }),
  'resourceRegister.ownerDisposition': route({
    method: 'POST',
    path: '/api/resource-register/:id/owner-disposition',
    group: 'recovery',
    params: idParams,
    query: noInput,
    body: registerOwnerDispositionBody,
    response: json(rowResponse),
  }),
} as const;
