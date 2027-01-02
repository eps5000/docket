/**
 * The collector's calls to Docket's local API:
 *
 * - `GET /api/sync/<name>`: this source's settings and status. A 404 means this
 *   Docket doesn't know the source yet, and the runner skips it.
 * - `POST /api/sync/<name>`: one batch of records and how the run went.
 *
 * `reader()` is what a source receives as `ctx.docket`: reads under `/api/` only.
 */
const READ_TIMEOUT_MS = 15_000;
const POST_TIMEOUT_MS = 30_000;
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export class DocketError extends Error {
  constructor(code, status = null, retryAfterMs = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const retryAfter = (response) => {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
};

const failure = (response) => {
  const code =
    response.status === 401 || response.status === 403
      ? 'needs_local_trust'
      : response.status === 400 || response.status === 413
        ? 'rejected'
        : 'docket_error';
  return new DocketError(code, response.status, retryAfter(response));
};

export const hostKeyPath = () =>
  process.env.DOCKET_SYNC_HOST_KEY_FILE ??
  (process.env.DOCKET_SYNC_HOME
    ? join(process.env.DOCKET_SYNC_HOME, 'host-capability')
    : process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, 'docket-sync', 'host-capability')
      : null);

export function createDocket({ baseUrl, fetchImpl = fetch, hostKeyFile = hostKeyPath() }) {
  const root = baseUrl.replace(/\/+$/, '');

  const call = async (path, { signal, timeoutMs, ...init }) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      return await fetchImpl(`${root}${path}`, { ...init, signal: combined, redirect: 'error' });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new DocketError('unreachable');
    }
  };

  const readJson = async (response) => {
    try {
      return await response.json();
    } catch {
      throw new DocketError('bad_response', response.status);
    }
  };

  const hostHeaders = async () => {
    if (!hostKeyFile) throw new DocketError('host_capability_absent');
    let key;
    try {
      key = (await readFile(hostKeyFile, 'utf8')).trim();
    } catch {
      throw new DocketError('host_capability_unreadable');
    }
    if (key.length < 32) throw new DocketError('host_capability_invalid');
    return { 'x-docket-host-capability': key };
  };
  const get = async (path, { signal, host = false } = {}) => {
    if (!path.startsWith('/api/')) throw new DocketError('bad_path');
    const response = await call(path, {
      signal,
      timeoutMs: READ_TIMEOUT_MS,
      headers: { accept: 'application/json', ...(host ? await hostHeaders() : {}) },
    });
    if (!response.ok) throw failure(response);
    return readJson(response);
  };

  const writeJson = async (path, body, { signal, host = false } = {}) => {
    if (!path.startsWith('/api/resource-register/')) throw new DocketError('bad_path');
    const headers = { accept: 'application/json', 'content-type': 'application/json' };
    if (host) {
      Object.assign(headers, await hostHeaders());
    }
    const response = await call(path, {
      signal,
      timeoutMs: POST_TIMEOUT_MS,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw failure(response);
    return readJson(response);
  };

  return {
    /** A positive signal is required for newer fields; old servers omit it. */
    async syncCapabilities({ signal } = {}) {
      try {
        const boot = await get('/api/bootstrap', { signal });
        const advertised = boot?.sync_capabilities;
        return {
          githubCiFields: advertised?.github_workflow_details === true,
          githubDeliveryCi: advertised?.github_delivery_ci === true,
          githubDecisionMain: advertised?.github_decision_main_position === true,
          githubQueueFacts: advertised?.github_queue_facts === true,
          githubQueueCancellation: advertised?.github_queue_cancellation === true,
          githubDeployments: advertised?.github_deployments === true,
          githubRateFacts: advertised?.github_rate_facts === true,
          usageRunMetadata: advertised?.usage_run_metadata === true,
          ...(!advertised ? { reason: 'server_capability_absent' } : {}),
        };
      } catch (err) {
        if (signal?.aborted) throw err;
        return {
          githubCiFields: false,
          githubDeliveryCi: false,
          githubDecisionMain: false,
          githubQueueFacts: false,
          githubQueueCancellation: false,
          githubDeployments: false,
          githubRateFacts: false,
          usageRunMetadata: false,
          reason: 'capability_read_failed',
        };
      }
    },

    /** The source's `{ settings, status }`, or null when this Docket doesn't know it. */
    async readSource(name, { signal } = {}) {
      const response = await call(`/api/sync/${encodeURIComponent(name)}`, {
        signal,
        timeoutMs: READ_TIMEOUT_MS,
        headers: { accept: 'application/json' },
      });
      if (response.status === 404) return null;
      if (!response.ok) throw failure(response);
      return readJson(response);
    },

    async post(name, body, { signal } = {}) {
      const headers = { accept: 'application/json', 'content-type': 'application/json' };
      if (
        name === 'resource-cleanup' &&
        body?.records?.some(
          (record) =>
            record?.state === 'clean' &&
            record?.actions?.includes('worktree_absent') &&
            record?.actions?.includes('folder_absent'),
        )
      )
        Object.assign(headers, await hostHeaders());
      const response = await call(`/api/sync/${encodeURIComponent(name)}`, {
        signal,
        timeoutMs: POST_TIMEOUT_MS,
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      if (!response.ok) throw failure(response);
      return readJson(response);
    },

    reader: () => ({
      get,
      hostList: (query, opts) =>
        get(`/api/resource-register/host-list?${query}`, { ...opts, host: true }),
      intent: async (body, opts) =>
        await writeJson('/api/resource-register/host-intents', body, { ...opts, host: true }),
      hostReceipt: async (id, body, opts) =>
        (
          await writeJson(`/api/resource-register/${encodeURIComponent(id)}/host-receipt`, body, {
            ...opts,
            host: true,
          })
        ).resource,
      hostOutcome: async (id, body, opts) =>
        (
          await writeJson(`/api/resource-register/${encodeURIComponent(id)}/host-outcome`, body, {
            ...opts,
            host: true,
          })
        ).resource,
      hostRelease: async (id, body, opts) =>
        (
          await writeJson(`/api/resource-register/${encodeURIComponent(id)}/host-release`, body, {
            ...opts,
            host: true,
          })
        ).resource,
      hostSettle: async (id, body, opts) =>
        (
          await writeJson(`/api/resource-register/${encodeURIComponent(id)}/host-settle`, body, {
            ...opts,
            host: true,
          })
        ).resource,
      hostCoverage: async (body, opts) =>
        writeJson('/api/resource-register/coverage/host-observation', body, {
          ...opts,
          host: true,
        }),
    }),
  };
}
