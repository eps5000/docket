import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  baseURL,
  composeFile,
  e2eComposeFile,
  pushE2eComposeFile,
  E2E_PROJECT,
  E2E_CONTAINER,
} from './container';

const sourcePath = fileURLToPath(
  new URL('../../tools/docket-sync/sources/resource-register.mjs', import.meta.url),
);
const docketPath = fileURLToPath(
  new URL('../../tools/docket-sync/lib/docket.mjs', import.meta.url),
);
const REQUEST = 'DOCKET_E2E_REGISTER_REQUEST';
const CONTAINER_ID = 'DOCKET_E2E_REGISTER_CONTAINER_ID';
const RESOURCE_ID = 'DOCKET_E2E_REGISTER_RESOURCE_ID';
const EXACT = 'DOCKET_E2E_REGISTER_EXACT';

function assertBaseURL(): void {
  const url = new URL(baseURL);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    port !== Number(process.env.DOCKET_HOST_PORT ?? 7420)
  ) {
    throw new Error('The e2e base URL must match the disposable loopback Docker port');
  }
}

async function dependencies() {
  const source = await import(sourcePath);
  const { createDocket } = await import(docketPath);
  const host = source.createDockerHost({
    composeFiles: [composeFile, e2eComposeFile, pushE2eComposeFile],
    project: E2E_PROJECT,
    containerName: E2E_CONTAINER,
    volumeName: process.env.DOCKET_E2E_VOLUME ?? 'docket-e2e-data',
    imageName: process.env.DOCKET_E2E_IMAGE ?? 'docket:e2e',
    worktreePath: process.env.DOCKET_E2E_WORKTREE ?? null,
    startedAt: process.env.DOCKET_E2E_STARTED_AT ?? null,
  });
  const docket = createDocket({
    baseUrl: process.env.DOCKET_REGISTER_URL ?? 'http://127.0.0.1:7420',
  }).reader();
  return { source, host, docket };
}

/** Stage, inspect, register, then start one new labelled e2e instance. */
export async function startDisposable(
  provided?: Awaited<ReturnType<typeof dependencies>>,
): Promise<void> {
  assertBaseURL();
  const { source, host, docket } = provided ?? (await dependencies());
  // Each setup, including a retry in the same Docket run, needs a fresh host intent.
  const requestKey = source.newRequestKey();
  const itemId = process.env.DOCKET_E2E_ITEM_ID;
  const runId = process.env.DOCKET_E2E_RUN_ID;
  const intent =
    itemId && runId
      ? {
          request_key: requestKey,
          item_id: itemId,
          run_id: runId,
          host_id: host.hostId,
          lease_seconds: 3600,
        }
      : null;
  const ledger = new source.RequestLedger(
    process.env.DOCKET_E2E_REGISTER_HOME ??
      join(process.env.LOCALAPPDATA ?? tmpdir(), 'docket-e2e-register'),
  );
  const started = await source.startDockerE2e({ docket, ledger, host, intent, requestKey });
  process.env[REQUEST] = started.request_key;
  process.env[CONTAINER_ID] = started.container_id;
  if (started.resource_id) process.env[RESOURCE_ID] = started.resource_id;
  process.env[EXACT] = started.exact ? '1' : '0';
  if (started.coverage_hold) console.warn(`E2E container coverage held: ${started.hold_reason}`);
}

/** Release the exact resource only after Compose removed the labelled container. */
export async function stopDisposable(): Promise<void> {
  const requestKey = process.env[REQUEST];
  const containerId = process.env[CONTAINER_ID];
  if (!requestKey || !containerId) throw new Error('Disposable e2e container identity missing');
  const { source, host, docket } = await dependencies();
  await source.stopDockerE2e({
    docket,
    host,
    started: {
      request_key: requestKey,
      container_id: containerId,
      resource_id: process.env[RESOURCE_ID] ?? null,
      exact: process.env[EXACT] === '1',
    },
  });
}
