#!/usr/bin/env node
/** Coordinator entry point for a staged Orca worktree and worker dispatch. */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createDocket, hostKeyPath } from './lib/docket.mjs';
import { orcaExecutable } from './sources/orca-presence.mjs';
import { linkCheck } from './sources/worktrees.mjs';
import {
  RequestLedger,
  captureOrcaWorker,
  captureOrcaWorktree,
  createOrcaHost,
  verifyWorker,
  verifyWorktree,
} from './sources/resource-register.mjs';

export const usage =
  'Usage: node tools/docket-sync/managed-dispatch.mjs --item DKT-204 --run run_... --request-key req_... --repo-id <Orca repo ID> --repo-path <absolute path> --root <approved worktree root> --root-alias <token> --from <Orca coordinator handle> --task <Orca task ID> --agent <agent> --spec-file <absolute path> [--lease-seconds 3600]';

const token = /^[A-Za-z0-9_-]{8,100}$/;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const derivedKey = (label, key) => `${label}_${digest(key).slice(0, 48)}`;
const hold = (code) => Object.assign(new Error(code), { code });

export function parseArgs(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (
      !flag?.startsWith('--') ||
      !args[i + 1] ||
      args[i + 1].startsWith('-') ||
      values[flag] !== undefined
    )
      throw hold('invalid_arguments');
    values[flag] = args[i + 1];
  }
  const allowed = new Set([
    '--item',
    '--run',
    '--request-key',
    '--repo-id',
    '--repo-path',
    '--root',
    '--root-alias',
    '--from',
    '--task',
    '--agent',
    '--spec-file',
    '--lease-seconds',
  ]);
  if (Object.keys(values).some((key) => !allowed.has(key))) throw hold('invalid_arguments');
  const input = {
    itemId: values['--item'],
    runId: values['--run'],
    requestKey: values['--request-key'],
    repoId: values['--repo-id'],
    repoPath: values['--repo-path'],
    root: values['--root'],
    rootAlias: values['--root-alias'],
    from: values['--from'],
    task: values['--task'],
    agent: values['--agent'],
    specFile: values['--spec-file'],
    leaseSeconds: Number(values['--lease-seconds'] ?? 3600),
  };
  if (
    !/^[A-Z]{2,5}-\d+$/.test(input.itemId ?? '') ||
    ![input.runId, input.requestKey, input.repoId, input.rootAlias, input.task].every((v) =>
      token.test(v ?? ''),
    ) ||
    !/^[a-z][a-z0-9_-]{1,39}$/.test(input.agent ?? '') ||
    !input.from ||
    input.from.length > 200 ||
    ![input.root, input.repoPath, input.specFile].every(
      (v) => typeof v === 'string' && isAbsolute(v),
    ) ||
    !Number.isInteger(input.leaseSeconds) ||
    input.leaseSeconds < 60 ||
    input.leaseSeconds > 86400
  )
    throw hold('invalid_arguments');
  return input;
}

/** Only a complete, host-verified pair may be returned to the coordinator. */
export async function managedDispatch(input, { docket, ledger, host, readSpec = readFile }) {
  let spec;
  try {
    spec = await readSpec(input.specFile, 'utf8');
  } catch {
    throw hold('spec_unreadable');
  }
  if (typeof spec !== 'string' || !spec.trim()) throw hold('spec_unreadable');
  const fingerprint = digest(JSON.stringify({ ...input, specSha256: digest(spec) }));
  const manifestKey = derivedKey('manifest', input.requestKey);
  const workerKey = derivedKey('worker', input.requestKey);
  const prior = await ledger.read(manifestKey);
  if (prior && prior.fingerprint !== fingerprint) throw hold('request_conflict');
  if (!prior) {
    // A lost manifest cannot relax the payload binding of an existing host action.
    if ((await ledger.read(input.requestKey)) || (await ledger.read(workerKey)))
      throw hold('ledger_incomplete');
    await ledger.begin(manifestKey, { fingerprint });
    const current = await ledger.read(manifestKey);
    if (!current) throw hold('ledger_incomplete');
    if (current.fingerprint !== fingerprint) throw hold('request_conflict');
  }
  if (
    host.hostId !== 'local' ||
    host.repoId !== input.repoId ||
    host.rootAlias !== input.rootAlias ||
    host.root !== input.root ||
    host.repoPath !== input.repoPath
  )
    throw hold('host_identity_mismatch');
  const worktreeKey = input.requestKey;
  if (prior && !(await ledger.read(worktreeKey))) throw hold('ledger_incomplete');
  const common = {
    item_id: input.itemId,
    run_id: input.runId,
    host_id: host.hostId,
    lease_seconds: input.leaseSeconds,
  };
  const tree = await captureOrcaWorktree({
    docket,
    ledger,
    host,
    intent: { ...common, request_key: worktreeKey },
  });
  if (
    tree?.state !== 'active' ||
    tree.custody !== 'exact' ||
    tree.receipt_boundary !== 'before_use'
  )
    throw hold('worktree_receipt_held');
  let observedTree = null;
  try {
    const receipt = await host.inspectWorktree(worktreeKey, await ledger.read(worktreeKey));
    observedTree =
      receipt &&
      (await verifyWorktree(receipt, {
        intent: { ...common, request_key: worktreeKey },
        host,
      }));
  } catch {
    /* A failed read-back is unknown, never permission to start. */
  }
  if (!isDeepStrictEqual(observedTree, tree.identity)) {
    await docket.hostOutcome(tree.id, { request_key: worktreeKey, outcome: 'unknown' });
    throw hold('worktree_identity_unknown');
  }
  const start = {
    from: input.from,
    task: input.task,
    agent: input.agent,
    specFile: input.specFile,
    worktree: `wt2:${host.hostId}:${tree.identity.instance}`,
  };
  const worker = await captureOrcaWorker({
    docket,
    ledger,
    host,
    intent: { ...common, request_key: workerKey },
    start,
    worktreeResourceId: tree.id,
  });
  if (
    worker?.state !== 'active' ||
    worker.custody !== 'exact' ||
    worker.receipt_boundary !== 'after_start'
  )
    throw hold('worker_receipt_held');
  let observedWorker = null;
  try {
    const receipt = await host.inspectWorker(workerKey, await ledger.read(workerKey));
    observedWorker =
      receipt &&
      (await verifyWorker(receipt, {
        intent: { ...common, request_key: workerKey },
        host,
      }));
  } catch {
    /* A failed read-back is unknown, never a complete handoff. */
  }
  if (
    !isDeepStrictEqual(observedWorker, worker.identity) ||
    observedWorker?.orca_task !== input.task ||
    observedWorker?.workspace_instance !== tree.identity.instance
  ) {
    await docket.hostOutcome(worker.id, { request_key: workerKey, outcome: 'unknown' });
    throw hold('worker_identity_unknown');
  }
  return {
    dispatch_id: worker.identity.dispatch,
    orca_run: worker.identity.orca_run,
    orca_task: worker.identity.orca_task,
    worktree_instance: tree.identity.instance,
    worktree_resource_id: tree.id,
    worker_resource_id: worker.id,
  };
}

export function capabilityFallback(input, reason = 'orca_dispatch_host_capability_absent') {
  return {
    coverage_hold: reason,
    custody: 'held',
    fallback: [
      'orca',
      'orchestration',
      'worker-start',
      '--environment',
      'local',
      '--from',
      input.from,
      '--task',
      input.task,
      '--worktree',
      'new-top-level',
      '--repo',
      `id:${input.repoId}`,
      '--agent',
      input.agent,
      '--spec-file',
      input.specFile,
    ],
  };
}

export function printResult(result, print = console.log) {
  print(JSON.stringify(result));
}

export async function main(args = process.argv.slice(2)) {
  if (args.includes('--help')) {
    console.log(usage);
    return 0;
  }
  let input;
  try {
    input = parseArgs(args);
  } catch {
    console.error(usage);
    return 2;
  }
  const capability = hostKeyPath();
  if (!capability || !existsSync(capability)) {
    console.log(JSON.stringify(capabilityFallback(input)));
    return 3;
  }
  try {
    if ((await readFile(capability, 'utf8')).trim().length < 32)
      throw hold('host_capability_invalid');
  } catch (error) {
    console.log(
      JSON.stringify(
        capabilityFallback(
          input,
          error?.code === 'host_capability_invalid'
            ? 'orca_dispatch_host_capability_invalid'
            : 'orca_dispatch_host_capability_unreadable',
        ),
      ),
    );
    return 3;
  }
  const home =
    process.env.DOCKET_SYNC_HOME ??
    (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'docket-sync') : null);
  if (!home) {
    console.log(JSON.stringify(capabilityFallback(input, 'orca_dispatch_ledger_home_unavailable')));
    return 3;
  }
  if (!orcaExecutable()) {
    console.log(JSON.stringify(capabilityFallback(input, 'orca_dispatch_orca_unavailable')));
    return 3;
  }
  const docket = createDocket({
    baseUrl: process.env.DOCKET_SYNC_URL ?? 'http://127.0.0.1:7420',
  }).reader();
  const ledger = new RequestLedger(join(home, 'managed-dispatch-ledger'));
  const host = createOrcaHost({
    root: input.root,
    rootAlias: input.rootAlias,
    repoPath: input.repoPath,
    repoId: input.repoId,
    fs: { realpath, linkCheck },
  });
  try {
    printResult(await managedDispatch(input, { docket, ledger, host }));
    return 0;
  } catch (error) {
    console.error(
      JSON.stringify({
        coverage_hold: 'orca_managed_dispatch_held',
        reason: /^[a-z0-9_]+$/.test(error?.code ?? '') ? error.code : 'receipt_unavailable',
        request_key: input.requestKey,
      }),
    );
    return 3;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  process.exitCode = await main();
