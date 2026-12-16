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
  const leases = new Map();
  if (!/^http:\/\/(127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(root))
    throw new DocketError('loopback_required');
  async function request(path, body, leaseToken) {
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
          ...(leaseToken ? { 'x-docket-turn-lease': leaseToken } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new DocketError('unreachable');
    }
    if (response.status === 404) throw new DocketError('not_found', 404);
    if (!response.ok) {
      if (response.status === 409 || response.status === 403) {
        const refused = await response.json().catch(() => null);
        if (
          (response.status === 409 &&
            refused?.error?.code === 'conflict' &&
            refused.error.message === 'This turn has no current lease; claim a queued turn.') ||
          (response.status === 403 &&
            refused?.error?.code === 'forbidden' &&
            refused.error.message === 'This runner does not hold the turn lease.')
        )
          throw new DocketError('lease_lost', response.status);
        if (
          path.endsWith('/output') &&
          response.status === 409 &&
          refused?.error?.code === 'conflict' &&
          refused.error.message === 'Wait at least 500 ms between output posts.'
        )
          throw new DocketError('output_too_soon', 409);
      }
      throw new DocketError(response.status >= 500 ? 'unavailable' : 'rejected', response.status);
    }
    try {
      return await response.json();
    } catch {
      throw new DocketError('bad_response', response.status);
    }
  }
  async function attachment(turnId, attachmentId, maxBytes = 10 * 1024 * 1024) {
    const key =
      hostCapability || (capabilityFile && (await readFile(capabilityFile, 'utf8')).trim());
    if (!key) throw new DocketError('host_capability_absent');
    const response = await fetchImpl(
      root + turnPath(turnId, `attachments/${encodeURIComponent(attachmentId)}/content`),
      {
        headers: { 'x-docket-host-capability': key, 'x-docket-turn-lease': held(turnId) },
        signal: AbortSignal.timeout(30_000),
        redirect: 'error',
      },
    ).catch(() => {
      throw new DocketError('unreachable');
    });
    if (!response.ok)
      throw new DocketError(
        response.status === 403 ? 'lease_lost' : 'attachment_unavailable',
        response.status,
      );
    if (Number(response.headers.get('content-length')) > maxBytes)
      throw new DocketError('attachment_too_large');
    const reader = response.body?.getReader();
    if (!reader) throw new DocketError('attachment_unavailable');
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new DocketError('attachment_too_large');
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, size);
  }
  async function attachmentText(turnId, attachmentId) {
    const result = await request(
      turnPath(turnId, `attachments/${encodeURIComponent(attachmentId)}/text`),
      undefined,
      held(turnId),
    );
    if (
      !result ||
      (result.text !== null &&
        (typeof result.text !== 'string' || Buffer.byteLength(result.text) > 256 * 1024)) ||
      (result.reason !== null && typeof result.reason !== 'string')
    )
      throw new DocketError('bad_response');
    return result;
  }
  const turnPath = (id, operation) => `/agent/chats/turns/${encodeURIComponent(id)}/${operation}`;
  const held = (id) => {
    const token = leases.get(id);
    if (!token) throw new DocketError('lease_absent');
    return token;
  };
  return {
    wait: (after) =>
      request(`/agent/chats/turns/wait${after ? `?after=${encodeURIComponent(after)}` : ''}`),
    async claim(id) {
      const result = await request(turnPath(id, 'claim'), {
        idempotency_key: `${runnerId}:claim:${id}`,
      });
      if (!/^[a-f0-9]{64}$/.test(result.lease_token || '')) throw new DocketError('bad_response');
      leases.set(id, result.lease_token);
      return result;
    },
    session: (id, body) => request(turnPath(id, 'session'), body, held(id)),
    mentionFiles: (id, body) => request(turnPath(id, 'mention-files'), body, held(id)),
    renew: (id) => request(turnPath(id, 'renew'), {}, held(id)),
    output: (id, body) => request(turnPath(id, 'output'), body, held(id)),
    attachment,
    attachmentText,
    async finish(id, body) {
      const result = await request(
        turnPath(id, 'finish'),
        { ...body, idempotency_key: `${runnerId}:finish:${id}` },
        held(id),
      );
      leases.delete(id);
      return result;
    },
    seed: (chatId) => request(`/agent/chats/${encodeURIComponent(chatId)}/seed`),
    settings: (projectKey) =>
      request(`/agent/chats/projects/${encodeURIComponent(projectKey)}/settings`),
    heartbeat: (body) => request('/agent/chats/runner-heartbeat', body),
  };
}
