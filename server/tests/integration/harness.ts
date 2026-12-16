import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { createApp } from '../../src/app.js';
import type { ServiceOverrides } from '../../src/domain/services.js';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import type { ToolHandlers } from '../../src/mcp/register.js';
import { createRuntime, type Runtime } from '../../src/runtime.js';
import { TestClock, readVersion, tempDir } from '../helpers.js';
import { installStatusWriteGuard } from '../status-write-guard.js';

export const ORIGIN = 'http://127.0.0.1:7420';

/**
 * Test servers give every client structured results, so the suites can read
 * `structuredContent` whatever `clientInfo` they connect with (most connect
 * as `claude-code`, which is text-only by default). The text-only mode has
 * its own tests (contract/result-modes.test.ts), which pass their own list.
 */
export const STRUCTURED_FOR_ALL = { DOCKET_TEXT_ONLY_CLIENTS: 'none' } as const;

/**
 * DKT-662: test servers run with several questions on (FR-034), so the tests
 * that were there before prove that what Docket did with one question still
 * works. A test that needs it off says so (`DOCKET_SEVERAL_QUESTIONS: 'off'`),
 * as dkt306-switched-off.test.ts does. DKT-663 removes the switch.
 */
export const SEVERAL_QUESTIONS_ON = { DOCKET_SEVERAL_QUESTIONS: 'on' } as const;

/** The switch off, for the tests that prove Docket with it off (SC-006). */
export const SEVERAL_QUESTIONS_OFF = { DOCKET_SEVERAL_QUESTIONS: 'off' } as const;

/**
 * Protected mode (owner decision 32): the owner session on /api and the bearer
 * token on /mcp, as before the decision. Test servers default to local trust,
 * like the product; the session, CSRF and token suites pass this.
 */
export const PROTECTED_MODE = { DOCKET_PROTECTED_MODE: 'on' } as const;

export interface TestServer {
  app: Hono;
  runtime: Runtime;
  clock: TestClock;
  dataDir: string;
  /** `app.request` with an absolute URL on the allowed host. */
  request(path: string, init?: RequestInit): Promise<Response>;
  cleanup(): Promise<void>;
}

/** The reach of a question about the item itself: its epic, or only the ticket. */
export function itemReach(sql: Runtime['db']['sqlite'], id: string): 'epic' | 'ticket' {
  const row = sql.prepare('SELECT type FROM items WHERE id = ?').get(id) as
    { type: string } | undefined;
  return row?.type === 'Epic' ? 'epic' : 'ticket';
}

/**
 * DKT-662: an owner page sends the version of the question it read with every
 * answer, and with several questions on Docket refuses an answer that names
 * none (DKT-656, decision dec_01M9ZBP55AJBCNGBRDKXXT06HG). `body` as a current
 * page sends it: with the question's version unless the test names one.
 */
export function asRead<T extends { question_id?: unknown; expected_version?: unknown }>(
  sql: Runtime['db']['sqlite'],
  body: T,
): T {
  if (body.expected_version !== undefined || typeof body.question_id !== 'string') return body;
  return { ...body, ...readVersion(sql, body.question_id) };
}

export function createTestServer(
  opts: {
    env?: Record<string, string>;
    keepAliveMs?: number;
    clock?: TestClock;
    toolHandlers?: Partial<ToolHandlers>;
    services?: ServiceOverrides;
    /** The service's log lines (default: the console). */
    log?: (line: string) => void;
    /** Reuse a data directory (a restart on the same volume); the caller removes it. */
    dataDir?: string;
    /** False: Docket's timer runs no dispatcher pass; the test runs each one. */
    dispatcher?: boolean;
  } = {},
): TestServer {
  const tmp = tempDir('docket-int-');
  const dataDir = opts.dataDir ?? join(tmp.dir, 'data');
  const webRoot = join(tmp.dir, 'web');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>Docket</title>');
  const clock = opts.clock ?? new TestClock();
  const runtime = createRuntime({
    dataDir,
    env: { ...STRUCTURED_FOR_ALL, ...SEVERAL_QUESTIONS_ON, ...opts.env },
    clock: clock.now,
    streamKeepAliveMs: opts.keepAliveMs,
    toolHandlers: opts.toolHandlers,
    services: opts.services,
    log: opts.log,
    dispatcher: opts.dispatcher,
  });
  installStatusWriteGuard(runtime.db.sqlite);
  const app = createApp(runtime, { webRoot });
  return {
    app,
    runtime,
    clock,
    dataDir,
    request: (path, init) => Promise.resolve(app.request(`${ORIGIN}${path}`, init)),
    cleanup: async () => {
      await runtime.close();
      tmp.cleanup();
    },
  };
}

export function initializeBody(clientName = 'claude-code', id = 1) {
  return JSON.stringify({
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: clientName, version: '1.0.0' },
    },
  });
}

export const MCP_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

/** All Set-Cookie headers of a response, parsed into name → {value, attributes}. */
export function parseSetCookies(
  res: Response,
): Record<string, { value: string; attributes: string[] }> {
  const out: Record<string, { value: string; attributes: string[] }> = {};
  for (const header of res.headers.getSetCookie()) {
    const [pair, ...attributes] = header.split(';').map((s) => s.trim());
    const eq = pair!.indexOf('=');
    out[pair!.slice(0, eq)] = { value: pair!.slice(eq + 1), attributes };
  }
  return out;
}

/** Read from a streaming body until `predicate` matches the text so far, or the timeout passes. */
export async function readUntil(
  res: Response,
  predicate: (text: string) => boolean,
  timeoutMs = 2_000,
): Promise<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + timeoutMs;
  try {
    while (!predicate(text)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
      ]);
      if (chunk === null || chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return text;
}

/**
 * DKT-60 FR-303 (fixture): move items from Planning to Ready as the owner, for
 * tests of other features that need them Ready. With no Workflow notes only
 * the owner may; an agent's `set_status ready` is `ready_owner_only`.
 */
export function ownerReady(runtime: Runtime, ...ids: string[]): void {
  for (const id of ids) {
    runtime.write.run({ actor: OWNER_ACTOR, operation: 'test_owner_ready', args: { id } }, (w) =>
      runtime.services.items.setStatus(w, { id, status: 'ready' } as never),
    );
  }
}

/**
 * DKT-60 FR-304 (fixture): Workflow notes whose `Ready authority` lets agents
 * move work to Ready after someone else's readiness check (`producer`), or
 * keeps it with the owner (`owner`).
 */
export function allowAgentReady(
  runtime: Runtime,
  project: string,
  authority: 'producer' | 'planners' | 'owner' = 'producer',
): void {
  const content_md = ['# Workflow', '', '## Switches', `- Ready authority: ${authority}`, ''].join(
    '\n',
  );
  runtime.write.run({ actor: OWNER_ACTOR, operation: 'test_notes', args: { project } }, (w) =>
    saveWorkflowEdit(w, { project, content_md, note: null, author: 'owner', how: 'You saved' }),
  );
}

/** DKT-60 FR-305 (fixture): a readiness result on `id` recorded by the agent label `label`. */
export function readinessPass(
  runtime: Runtime,
  id: string,
  label = 'test-verifier',
  result: 'pass' | 'gaps' = 'pass',
): void {
  const actor = {
    kind: 'agent' as const,
    client: 'claude',
    label,
    session_id: `test-verifier:${label}`,
    run_id: null,
  };
  runtime.write.run({ actor, operation: 'test_readiness', args: { id } }, (w) =>
    runtime.services.evidence.addNote(w, {
      id,
      // DKT-661: answers the ticket's rule changes, if it has any; ignored otherwise.
      text: `Readiness check: ${result}.\nRule for ${id}: none needed, a test fixture's pass.`,
      readiness: result,
    } as never),
  );
}
