import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { afterEach, expect, it } from 'vitest';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { waitPs1, waitSh } from '../../src/domain/wait-scripts.js';
import { tempDir, type TempDir } from '../helpers.js';
import { createTestServer, type TestServer } from './harness.js';

const require = createRequire(import.meta.url);
type Bridge = {
  call(name: string, args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  rebind(runId: string, force?: boolean): Promise<boolean>;
  credentialPath(runId: string): string;
  close(): Promise<void>;
};
let first: TestServer | undefined;
let second: TestServer | undefined;
let http: ServerType | undefined;
let tmp: TempDir | undefined;
let bridge: Bridge | undefined;

const freePort = () =>
  new Promise<number>((resolve) => {
    const socket = createServer().listen(0, '127.0.0.1', () => {
      const port = (socket.address() as AddressInfo).port;
      socket.close(() => resolve(port));
    });
  });
const listen = (server: TestServer, port: number) =>
  new Promise<ServerType>((resolve) => {
    const listener = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port }, () =>
      resolve(listener),
    );
  });
const stop = (server: ServerType) =>
  new Promise<void>((resolve) => {
    (server as ServerType & { closeAllConnections?: () => void }).closeAllConnections?.();
    server.close(() => resolve());
  });
const waitForRun = (directory: string, url: string, runId: string, token: string) =>
  new Promise<{ code: number | null; output: string; bridgeOnly: boolean }>((resolve) => {
    const windows = process.platform === 'win32';
    // The sealed no-network contract container is node:22-bookworm-slim and
    // intentionally has no curl. The host integration job exercises the wait
    // script; the sealed pass still exercises the installed bridge CLI.
    const bridgeOnly =
      process.env.DOCKET_TEST_NO_CURL === '1' ||
      (!windows && spawnSync('curl', ['--version'], { stdio: 'ignore' }).status !== 0);
    const command = bridgeOnly ? process.execPath : windows ? 'powershell' : 'bash';
    const args = bridgeOnly
      ? [join(directory, 'docket-mcp.cjs'), '--rebind-run', runId, '--url', url]
      : windows
        ? [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(directory, 'docket-wait.ps1'),
          ]
        : [join(directory, 'docket-wait.sh')];
    const child = spawn(
      command,
      [...args, '--production', 'a'.repeat(40), '--run', runId, '--url', url, '--timeout', '10'],
      {
        env: {
          ...process.env,
          DOCKET_TOKEN: token,
          DOCKET_RESUME_DIR: join(directory, 'private'),
        },
      },
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('close', (code) => resolve({ code, output, bridgeOnly }));
  });

afterEach(async () => {
  await bridge?.close();
  if (http) await stop(http);
  await second?.cleanup();
  await first?.cleanup();
  tmp?.cleanup();
  bridge = undefined;
  http = undefined;
  second = undefined;
  first = undefined;
  tmp = undefined;
});

it('installed bridge saves the token privately and rebinds after server replacement', async () => {
  tmp = tempDir('dkt396-client-');
  const script = join(tmp.dir, 'docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  chmodSync(script, 0o600);
  writeFileSync(join(tmp.dir, 'docket-wait.sh'), waitSh());
  writeFileSync(join(tmp.dir, 'docket-wait.ps1'), waitPs1());
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const hostKey = 'test-host-capability-at-least-thirty-two-chars';
  const env = {
    DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}`,
    DOCKET_TEXT_ONLY_CLIENTS: '',
    DOCKET_HOST_RECEIPT_KEY: hostKey,
    DOCKET_ENGINE_WRITES: 'build',
  };
  first = createTestServer({ env, log: () => {} });
  const now = new Date().toISOString();
  first.runtime.db.sqlite
    .prepare(
      "INSERT INTO projects (id,key,name,short_name,color,created_at,updated_at) VALUES ('prj_396','RCP','Resume','Resume','#123456',?,?)",
    )
    .run(now, now);
  first.runtime.db.sqlite
    .prepare(
      "INSERT INTO items (id,project_key,type,title,status,created_at,updated_at) VALUES ('RCP-396','RCP','Bug','Resume','planning',?,?)",
    )
    .run(now, now);
  http = await listen(first, port);
  const clientFactory = require(script) as (options: Record<string, unknown>) => Bridge;
  bridge = clientFactory({
    url,
    token: first.runtime.secrets.agentToken(),
    clientName: 'claude-code',
    store: join(tmp.dir, 'private', createHash('sha256').update(url).digest('hex').slice(0, 24)),
  });
  const claimed = await bridge.call('claim_lead', {
    id: 'RCP-396',
    agent_label: 'bridge-worker',
  });
  expect(claimed.isError).not.toBe(true);
  const runId = (claimed._meta as Record<string, string>)['docket/run_id']!;
  const stored = JSON.parse(readFileSync(bridge.credentialPath(runId), 'utf8')) as {
    token: string;
    session_id: string;
  };
  expect(stored.token).toEqual(expect.any(String));
  expect(JSON.stringify(claimed)).not.toContain(stored.token);
  expect(JSON.stringify(claimed.content)).not.toContain(stored.token);
  expect(claimed.structuredContent).toBeUndefined();

  // The first process vanishes without DELETE. Its session remains registered,
  // yet the next bridge process can take custody and the old session is fenced.
  bridge = clientFactory({
    url,
    token: first.runtime.secrets.agentToken(),
    clientName: 'claude-code',
    store: join(tmp.dir, 'private', createHash('sha256').update(url).digest('hex').slice(0, 24)),
  });
  expect(first.runtime.mcp.session(stored.session_id)).toBeTruthy();
  const liveAbort = new AbortController();
  const live = await fetch(`${url}/mcp`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${first.runtime.secrets.agentToken()}`,
      'mcp-session-id': stored.session_id,
      accept: 'text/event-stream',
    },
    signal: liveAbort.signal,
  });
  expect(live.status).toBe(200);
  for (let i = 0; i < 100 && !first.runtime.mcp.hasStream(stored.session_id); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(first.runtime.mcp.hasStream(stored.session_id)).toBe(true);
  await expect(bridge.rebind(runId, true)).rejects.toThrow('temporarily unavailable');
  expect(existsSync(bridge.credentialPath(runId))).toBe(true);
  liveAbort.abort();
  for (let i = 0; i < 100 && first.runtime.mcp.hasStream(stored.session_id); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(first.runtime.mcp.hasStream(stored.session_id)).toBe(false);
  const transientFetch = globalThis.fetch;
  let transient = false;
  globalThis.fetch = async (...args) => {
    const body = String(args[1]?.body ?? '');
    if (!transient && body.includes('recover_run_session')) {
      transient = true;
      const request = JSON.parse(body) as { id: number };
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            isError: true,
            structuredContent: { code: 'internal', message: 'Temporary failure.' },
            content: [{ type: 'text', text: 'internal: Temporary failure.' }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return transientFetch(...args);
  };
  try {
    await expect(bridge.rebind(runId, true)).rejects.toThrow('temporarily unavailable');
  } finally {
    globalThis.fetch = transientFetch;
  }
  expect(existsSync(bridge.credentialPath(runId))).toBe(true);
  expect(await bridge.rebind(runId, true)).toBe(true);
  expect((await bridge.call('heartbeat', { run_id: runId })).isError).not.toBe(true);
  const oldWrite = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${first.runtime.secrets.agentToken()}`,
      'mcp-session-id': stored.session_id,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 900,
      method: 'tools/call',
      params: {
        name: 'heartbeat',
        arguments: { run_id: runId },
      },
    }),
  });
  expect(await oldWrite.text()).toContain('forbidden');
  const heldToken = (
    JSON.parse(readFileSync(bridge.credentialPath(runId), 'utf8')) as { token: string }
  ).token;
  const reboundEvents = first.runtime.db.sqlite
    .prepare("SELECT count(*) AS n FROM events WHERE type = 'run.status_updated'")
    .get() as { n: number };
  bridge = clientFactory({
    url,
    token: first.runtime.secrets.agentToken(),
    clientName: 'claude-code',
    store: join(tmp.dir, 'private', createHash('sha256').update(url).digest('hex').slice(0, 24)),
  });
  expect((await bridge.call('heartbeat', { run_id: runId })).isError).not.toBe(true);
  expect(
    (JSON.parse(readFileSync(bridge.credentialPath(runId), 'utf8')) as { token: string }).token,
  ).toBe(heldToken);
  expect(
    first.runtime.db.sqlite
      .prepare("SELECT count(*) AS n FROM events WHERE type = 'run.status_updated'")
      .get(),
  ).toEqual(reboundEvents);
  // A crash does not call close(); server replacement drops both sessions.

  await stop(http);
  http = undefined;
  await first.runtime.close();
  second = createTestServer({ env, dataDir: first.dataDir, log: () => {} });
  second.runtime.appCommit = 'a'.repeat(40);
  http = await listen(second, port);
  const originalFetch = globalThis.fetch;
  let lostReply = false;
  globalThis.fetch = async (...args) => {
    const response = await originalFetch(...args);
    if (!lostReply && String(args[1]?.body ?? '').includes('recover_run_session')) {
      lostReply = true;
      throw Error('simulated lost recovery response');
    }
    return response;
  };
  try {
    await expect(bridge.rebind(runId)).rejects.toThrow('MCP connection ended');
  } finally {
    globalThis.fetch = originalFetch;
  }
  const pending = JSON.parse(readFileSync(bridge.credentialPath(runId), 'utf8')) as {
    tokens: string[];
  };
  expect(pending.tokens.length).toBeGreaterThan(1);
  // The process exits without the reply. A fresh wait-helper process uses
  // the persisted pending token after the former session closes.
  await bridge.close();
  const waited = await waitForRun(tmp.dir, url, runId, second.runtime.secrets.agentToken());
  expect(waited.code, waited.output).toBe(0);
  if (waited.bridgeOnly) expect(waited.output).toMatch(/run (?:rebound|session still active)/);
  else expect(waited.output).toContain('via=exact');
  const waitRotated = JSON.parse(readFileSync(bridge.credentialPath(runId), 'utf8')) as {
    token: string;
  };
  expect(waitRotated.token).not.toBe(stored.token);
  bridge = clientFactory({
    url,
    token: second.runtime.secrets.agentToken(),
    store: join(tmp.dir, 'private', createHash('sha256').update(url).digest('hex').slice(0, 24)),
  });
  const heartbeat = await bridge.call('heartbeat', { run_id: runId });
  expect(heartbeat.isError).not.toBe(true);
  const rotated = JSON.parse(readFileSync(bridge.credentialPath(runId), 'utf8')) as {
    token: string;
  };
  expect(rotated.token).toBe(waitRotated.token);
  expect(
    JSON.stringify(second.runtime.db.sqlite.prepare('SELECT * FROM events').all()),
  ).not.toContain(stored.token);
  const child = await bridge.call('start_run', {
    id: 'RCP-396',
    parent_run_id: runId,
    agent_label: 'bridge-child',
  });
  const childId = (child._meta as Record<string, string>)['docket/run_id']!;
  expect(existsSync(bridge.credentialPath(childId))).toBe(true);
  expect(
    (
      await bridge.call('finish_run', {
        run_id: childId,
        result: 'finished',
        summary: 'Child done.',
      })
    ).isError,
  ).not.toBe(true);
  expect(existsSync(bridge.credentialPath(childId))).toBe(false);
  expect(
    (await bridge.call('release_lead', { id: 'RCP-396', run_id: runId, reason: 'Done.' })).isError,
  ).not.toBe(true);
  expect(existsSync(bridge.credentialPath(runId))).toBe(false);
  const reclaimed = await bridge.call('claim_lead', {
    id: 'RCP-396',
    agent_label: 'bridge-worker',
    branch: 'rcp-396-recovery',
    workspace: { path: 'C:/w/rcp-396', branch: 'rcp-396-recovery', base_ref: 'origin/main' },
  });
  const releasedId = (reclaimed._meta as Record<string, string>)['docket/run_id']!;
  expect(existsSync(bridge.credentialPath(releasedId))).toBe(true);
  expect(
    (
      await bridge.call('report_commit', {
        id: 'RCP-396',
        run_id: releasedId,
        sha: 'a'.repeat(40),
        branch: 'rcp-396-recovery',
        pushed: true,
      })
    ).isError,
  ).not.toBe(true);
  second.runtime.db.sqlite
    .prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?')
    .run(new Date(second.clock.now().getTime() + 4 * 60 * 60_000).toISOString(), releasedId);
  await bridge.close();
  second.clock.advance(121 * 60_000);
  second.runtime.db.sqlite
    .prepare("UPDATE projects SET repo_path = 'C:/repo', main_branch = 'main' WHERE key = 'RCP'")
    .run();
  second.runtime.services.sync.ingest(second.runtime.write, 'worktrees', {
    records: [
      {
        key: 'tree:RCP:scan396:C:/w/rcp-396',
        kind: 'tree',
        project: 'RCP',
        scan_id: 'scan396',
        path: 'C:/w/rcp-396',
        branch: 'rcp-396-recovery',
        head: 'a'.repeat(40),
        is_main: false,
        locked: false,
        read: 'ok',
        uncommitted_files: 0,
        unpushed_commits: 0,
        merged: false,
        last_git_at: null,
      },
      {
        key: 'scan:RCP:scan396',
        kind: 'scan',
        project: 'RCP',
        scan_id: 'scan396',
        repo_path: 'C:/repo',
        main_branch: 'main',
        status: 'ok',
        complete: true,
        tree_count: 1,
        checked_at: second.clock.now().toISOString(),
        main_path: null,
      },
    ] as unknown as { key: string }[],
    run: { ok: true, interval_ms: 180_000 },
  });
  const ownerRelease = await second.app.request(`${url}/agent/standalone-lead-release`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-docket-host-capability': hostKey },
    body: JSON.stringify({ id: 'RCP-396', reason: 'Lost MCP session.' }),
  });
  expect(ownerRelease.status, JSON.stringify(await ownerRelease.clone().json())).toBe(200);
  expect(
    second.runtime.db.sqlite
      .prepare('SELECT resume_token_digest FROM runs WHERE id = ?')
      .get(releasedId),
  ).toEqual({ resume_token_digest: null });
  await expect(bridge.call('heartbeat', { run_id: releasedId })).rejects.toMatchObject({
    code: 'rebind_refused',
  });
  expect(existsSync(bridge.credentialPath(releasedId))).toBe(false);
});
