import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export class DocketError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function hostCapabilityPath() {
  return (
    process.env.DOCKET_SYNC_HOST_KEY_FILE ||
    (process.env.DOCKET_SYNC_HOME && join(process.env.DOCKET_SYNC_HOME, 'host-capability')) ||
    (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'docket-sync', 'host-capability'))
  );
}

export function createDocket({
  baseUrl = 'http://127.0.0.1:7420',
  hostCapability,
  capabilityFile = hostCapabilityPath(),
  fetchImpl = fetch,
}) {
  const root = baseUrl.replace(/\/+$/, '');
  const runnerId = randomUUID();
  if (!/^http:\/\/(127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(root))
    throw new DocketError('loopback_required');
  async function request(path, body) {
    const key =
      hostCapability || (capabilityFile && (await readFile(capabilityFile, 'utf8')).trim());
    if (!key) throw new DocketError('host_capability_absent');
    let response;
    try {
      response = await fetchImpl(root + path, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        headers: {
          accept: 'application/json',
          'x-docket-host-capability': key,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new DocketError('unreachable');
    }
    if (response.status === 404) throw new DocketError('not_found', 404);
    if (!response.ok)
      throw new DocketError(response.status >= 500 ? 'unavailable' : 'rejected', response.status);
    try {
      return await response.json();
    } catch {
      throw new DocketError('bad_response', response.status);
    }
  }
  const turnPath = (id, operation) => `/agent/chats/turns/${encodeURIComponent(id)}/${operation}`;
  return {
    wait: () => request('/agent/chats/turns/wait'),
    claim: (id) => request(turnPath(id, 'claim'), { idempotency_key: `${runnerId}:claim:${id}` }),
    session: (id, body) => request(turnPath(id, 'session'), body),
    output: (id, body) => request(turnPath(id, 'output'), body),
    finish: (id, body) =>
      request(turnPath(id, 'finish'), { ...body, idempotency_key: `${runnerId}:finish:${id}` }),
    seed: (chatId) => request(`/agent/chats/${encodeURIComponent(chatId)}/seed`),
    heartbeat: (body) => request('/agent/chats/runner-heartbeat', body),
  };
}
