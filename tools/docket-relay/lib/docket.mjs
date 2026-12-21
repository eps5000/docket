/**
 * The relay's Docket feed and item reads, plus one bounded attempt write.
 *
 * - `GET /agent/changes/wait`: the long-poll. Normal reads exclude quiet
 *   bookkeeping; exact anchor probes also ask for every quiet type.
 * - `GET /api/items/:id`: the owner's item read, which local trust serves
 *   without a session. Unlike MCP `get_item` it records no delivery, so the
 *   agent's answer stays unread until the agent reads it. Only the run and
 *   actor fields are kept; the rest of the response is dropped here.
 * - MCP `record_question_relay_attempt`: an idempotent attempt before any
 *   Orca send. It carries no answer text and cannot acknowledge delivery.
 */

const PAGE = 200;

// Standalone host install cannot import the shared package. Keep this mirror
// equal to shared/src/enums.ts; the relay contract test checks both lists.
export const QUIET_EVENT_TYPES = [
  'question.relay_joined',
  'question.relay_discarded',
  'chat.mention_catalog',
  'sync.ingested',
  'notice.raised',
  'notice.updated',
  'notice.acknowledged',
  'update.requested',
  'update.canceled',
  'update.finished',
  'run.activity_declared',
  'worker.updated',
];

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
    response.status === 401 || response.status === 403 ? 'needs_local_trust' : 'docket_error';
  return new DocketError(code, response.status, retryAfter(response));
};

export function createDocket({ baseUrl, fetchImpl = fetch }) {
  const root = baseUrl.replace(/\/+$/, '');

  const postMcp = async (body, sessionId, signal) => {
    const timeout = AbortSignal.timeout(15_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await fetchImpl(`${root}/mcp`, {
        method: 'POST',
        signal: combined,
        redirect: 'error',
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new DocketError('unreachable');
    }
    if (!response.ok) throw failure(response);
    try {
      return { result: await response.json(), sessionId: response.headers.get('mcp-session-id') };
    } catch {
      throw new DocketError('bad_response', response.status);
    }
  };

  const get = async (path, { signal, timeoutMs }) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      return await fetchImpl(`${root}${path}`, {
        signal: combined,
        redirect: 'error',
        headers: { accept: 'application/json' },
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new DocketError('unreachable');
    }
  };

  const readPage = async (response) => {
    if (response.status === 204) return null;
    if (!response.ok) throw failure(response);
    let page;
    try {
      page = await response.json();
    } catch {
      throw new DocketError('bad_response', response.status);
    }
    if (!/^\d{1,15}$/.test(String(page?.next_cursor ?? '')) || !Array.isArray(page.events)) {
      throw new DocketError('bad_response', response.status);
    }
    return { next_cursor: String(page.next_cursor), events: page.events };
  };

  return {
    /** Bounded current-run roster for the DKT-only continuation lane. */
    async readAgents({ signal } = {}) {
      const response = await get('/api/agents', { signal, timeoutMs: 15_000 });
      if (!response.ok) throw failure(response);
      let page;
      try {
        page = await response.json();
      } catch {
        throw new DocketError('bad_response', response.status);
      }
      if (!Array.isArray(page?.rows) || page.rows.length > 500)
        throw new DocketError('bad_response', response.status);
      return { rows: page.rows };
    },

    async readDocketPause({ signal } = {}) {
      const response = await get('/api/bootstrap', { signal, timeoutMs: 15_000 });
      if (!response.ok) throw failure(response);
      let page;
      try {
        page = await response.json();
      } catch {
        throw new DocketError('bad_response', response.status);
      }
      const projects = page?.projects;
      if (!Array.isArray(projects) || projects.length > 100)
        throw new DocketError('bad_response', response.status);
      const docket = projects.filter((project) => project.key === 'DKT');
      if (docket.length !== 1) throw new DocketError('bad_response', response.status);
      const pause = docket[0].paused;
      if (pause === undefined) return false;
      if (
        !pause ||
        typeof pause !== 'object' ||
        typeof pause.decision_id !== 'string' ||
        typeof pause.reason !== 'string' ||
        typeof pause.paused_by !== 'string' ||
        typeof pause.paused_at !== 'string'
      )
        throw new DocketError('bad_response', response.status);
      return true;
    },

    /** Exact Epic/run identity only; no owner text is logged or sent. */
    async readContinuationItem(id, { signal } = {}) {
      const response = await get(`/api/items/${encodeURIComponent(id)}`, {
        signal,
        timeoutMs: 15_000,
      });
      if (!response.ok) throw failure(response);
      let detail;
      try {
        detail = await response.json();
      } catch {
        throw new DocketError('bad_response', response.status);
      }
      if (!detail?.item || !Array.isArray(detail.item.runs))
        throw new DocketError('bad_response', response.status);
      return {
        item: {
          id: detail.item.id,
          project: detail.item.project,
          type: detail.item.type,
          open_question: detail.item.open_question
            ? { answered_at: detail.item.open_question.answered_at }
            : null,
          runs: detail.item.runs.map((run) => ({
            run_id: run.run_id,
            run_state: run.run_state,
            is_lead: run.is_lead,
            orchestrator: run.orchestrator
              ? {
                  dispatch_id: run.orchestrator.dispatch_id,
                  run_id: run.orchestrator.run_id,
                }
              : null,
            workspace: run.workspace ? { path: run.workspace.path } : null,
          })),
        },
        decisions: (detail.decisions ?? []).map((decision) => ({
          authority: decision.authority,
          status: decision.status,
        })),
      };
    },

    /** One idempotent logical send attempt, recorded before Orca receives a pointer. */
    async recordRelayAttempt({ relayId, attemptKey, dispatchId, signal } = {}) {
      if (
        !/^qrl_[A-Za-z0-9_-]{1,96}$/.test(relayId ?? '') ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(attemptKey ?? '') ||
        !/^ctx_[A-Za-z0-9_-]{1,96}$/.test(dispatchId ?? '')
      ) {
        throw new DocketError('invalid_relay_attempt');
      }
      const initialized = await postMcp(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'docket-relay', version: '1.0' },
          },
        },
        null,
        signal,
      );
      if (!initialized.sessionId) throw new DocketError('bad_response');
      const called = await postMcp(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'record_question_relay_attempt',
            arguments: {
              relay_id: relayId,
              attempt_key: attemptKey,
              dispatch_id: dispatchId,
              idempotency_key: attemptKey,
            },
          },
        },
        initialized.sessionId,
        signal,
      );
      const record = called.result?.result;
      if (
        record?.isError ||
        record?.structuredContent?.relay_id !== relayId ||
        record.structuredContent.state !== 'pending'
      ) {
        throw new DocketError('relay_attempt_rejected');
      }
      return record.structuredContent.attempt_count;
    },
    /** Audited skip or terminal drop; never supplies an implementer run ID. */
    async recordRelayDiscard({
      auditId,
      throughCursor,
      anchorAt,
      relayId,
      dispatchId,
      signal,
    } = {}) {
      if (
        !/^[0-9a-f-]{36}$/i.test(auditId ?? '') ||
        !/^\d{1,15}$/.test(throughCursor ?? '') ||
        (anchorAt !== null && (typeof anchorAt !== 'string' || anchorAt.length === 0)) ||
        (relayId !== undefined && !/^qrl_[A-Za-z0-9_-]{1,96}$/.test(relayId)) ||
        (dispatchId !== undefined && !/^ctx_[A-Za-z0-9_-]{1,96}$/.test(dispatchId)) ||
        (dispatchId !== undefined && relayId === undefined)
      )
        throw new DocketError('invalid_relay_discard');
      const initialized = await postMcp(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'docket-relay', version: '1.0' },
          },
        },
        null,
        signal,
      );
      if (!initialized.sessionId) throw new DocketError('bad_response');
      const called = await postMcp(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'record_question_relay_discard',
            arguments: {
              audit_id: auditId,
              through_cursor: throughCursor,
              anchor_at: anchorAt,
              ...(relayId ? { relay_id: relayId } : {}),
              ...(dispatchId ? { dispatch_id: dispatchId } : {}),
              idempotency_key: auditId,
            },
          },
        },
        initialized.sessionId,
        signal,
      );
      const record = called.result?.result;
      const result = record?.structuredContent;
      if (
        record?.isError ||
        result?.audit_id !== auditId ||
        result.through_cursor !== throughCursor ||
        result.anchor_at !== anchorAt ||
        !Number.isInteger(result.discarded_count) ||
        !Number.isInteger(result.detached_count)
      )
        throw new DocketError('relay_discard_rejected');
      return result;
    },
    /** The end of the feed, without waiting. */
    async currentCursor({ signal } = {}) {
      const response = await get('/agent/changes/wait?timeout_s=0&limit=1', {
        signal,
        timeoutMs: 15_000,
      });
      const page = await readPage(response);
      if (!page) throw new DocketError('bad_response');
      return page.next_cursor;
    },

    /**
     * Waits for events after `cursor`. Null when the wait was cut off. `full`
     * means the page hit its limit, so more may follow at once.
     */
    async wait({ cursor, timeoutS, limit = PAGE, types, signal }) {
      const query = new URLSearchParams({
        cursor,
        timeout_s: String(timeoutS),
        limit: String(limit),
        ...(types ? { types: types.join(',') } : {}),
      });
      const response = await get(`/agent/changes/wait?${query}`, {
        signal,
        timeoutMs: (timeoutS + 15) * 1000,
      });
      const page = await readPage(response);
      return page && { ...page, full: page.events.length >= limit };
    },

    /** `{ runs, activity }` (cursor to actor kind), or null when the item is gone. */
    async readItem(id, { signal } = {}) {
      const response = await get(`/api/items/${encodeURIComponent(id)}`, {
        signal,
        timeoutMs: 15_000,
      });
      if (response.status === 404) return null;
      if (!response.ok) throw failure(response);
      let detail;
      try {
        detail = await response.json();
      } catch {
        throw new DocketError('bad_response', response.status);
      }
      const runs = Array.isArray(detail?.item?.runs) ? detail.item.runs : [];
      const activity = new Map();
      for (const row of Array.isArray(detail?.activity) ? detail.activity : []) {
        if (row?.cursor != null) activity.set(String(row.cursor), row.actor_kind);
      }
      return {
        runs: runs.map((run) => ({
          run_id: run?.run_id,
          is_lead: run?.is_lead,
          run_state: run?.run_state,
          orchestrator: run?.orchestrator
            ? { name: run.orchestrator.name, dispatch_id: run.orchestrator.dispatch_id }
            : null,
          // Decision 61: only whether it finished partly and when, never what it left.
          exit: run?.exit ? { outcome: run.exit.outcome, at: run.exit.at } : null,
        })),
        activity,
      };
    },
  };
}
