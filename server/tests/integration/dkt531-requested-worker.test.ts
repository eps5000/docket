/**
 * DKT-531 against a disposable Docket: the real runner, machine adapter, Git,
 * bridge and agent protocol. Only the agent's own thinking is scripted.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Server as HttpServer } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { expect, it, vi } from 'vitest';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { waitCheckOnce } from '../../src/jobs/sweeper.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';
import { createTestServer } from './harness.js';

// CI also runs this folder in an image without Git, to audit outbound connections.
const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0;
const test = HAS_GIT ? it : it.skip;
const files = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile());

test('a requested reviewer parks, and wakes after a runner restart', async () => {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address() as AddressInfo;
  await new Promise<void>((done) => socket.close(() => done()));
  const url = `http://127.0.0.1:${port}`;
  const capability = 'test_host_capability_1234567890123456';
  const printed: string[] = [];
  const server = createTestServer({
    env: {
      DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}`,
      DOCKET_ENGINE_WRITES: 'build',
      DOCKET_HOST_RECEIPT_KEY: capability,
    },
    log: (line) => printed.push(line),
  });
  const sql = server.runtime.db.sqlite;
  const http = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port });
  const tmp = tempDir('dkt531-worker-');
  const at = (...parts: string[]) => join(tmp.dir, ...parts);

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  git(tmp.dir, 'init', '--bare', '-b', 'main', 'origin.git');
  git(tmp.dir, 'clone', at('origin.git'), 'clone');
  const commit = (name: string) => {
    writeFileSync(at('clone', name), name);
    git(at('clone'), 'add', '.');
    git(at('clone'), 'commit', '-m', name);
    return git(at('clone'), 'rev-parse', 'HEAD');
  };
  git(at('clone'), 'checkout', '-B', 'main');
  commit('base');
  git(at('clone'), 'push', 'origin', 'main');
  git(at('clone'), 'switch', '-c', 'ticket');
  const head = commit('reviewed');
  commit('later');
  git(at('clone'), 'push', 'origin', 'ticket');

  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'ready' });
  sql
    .prepare(
      "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', ?, 'warn', '', '')",
    )
    .run(at('origin.git'));
  sql
    .prepare(
      `UPDATE worker_settings SET started_by='docket', role_agents_json='{"reviewer":"fake"}'`,
    )
    .run();
  sql
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,slots,sort,state) VALUES ('wm_test','This PC','local',2,0,'working')",
    )
    .run();
  const script = at('docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  const createClient = createRequire(import.meta.url)(script);
  const producer = createClient({ url, clientName: 'producer', store: at('producer') });
  const tool = async (name: string, args: object) => {
    const out = await producer.call(name, args);
    expect(out.isError, JSON.stringify(out)).toBeFalsy();
    return out.structuredContent as { run_id: string };
  };
  const lead = (await tool('claim_lead', { id: 'RCP-1', agent_label: 'builder' })).run_id;
  const run = (
    await tool('start_run', {
      id: 'RCP-1',
      parent_run_id: lead,
      dispatch: 'reviewer',
      head_sha: head,
    })
  ).run_id;
  const dispatch = sql.prepare('SELECT id FROM dispatches').pluck().get() as string;
  const leadRow = () => sql.prepare('SELECT * FROM runs WHERE id=?').get(lead);
  const leadBefore = leadRow();

  const until = new Date(server.clock.now().getTime() + 600_000).toISOString();
  const verdict = `Head review ${head}: PASS`;
  writeFileSync(
    at('steps.json'),
    JSON.stringify([
      [['park_run', { run_id: run, reason: 'Waits for CI', waiting_on: { until } }]],
      [
        ['add_note', { id: 'RCP-1', run_id: run, text: verdict }],
        ['finish_run', { run_id: run, result: 'finished', summary: 'Reviewed' }],
      ],
    ]),
  );
  const { createDispatchLoop } = await import(
    pathToFileURL(resolve('..', 'tools/docket-chats/lib/workers/dispatch-loop.mjs')).href
  );
  const start = () =>
    createDispatchLoop({
      baseUrl: url,
      hostCapability: capability,
      home: at('home'),
      repository: at('clone'),
      workersFolder: at('workers'),
      bridgePath: script,
      agents: [
        {
          name: 'fake',
          command: process.execPath,
          args: [resolve('..', 'tools/docket-chats/tests/fake-agent.mjs')],
          env: {
            FAKE_AGENT_EVENTS: at('events.jsonl'),
            FAKE_ACP_CONNECT_MCP: '1',
            FAKE_ACP_STEPS_FILE: at('steps.json'),
          },
        },
      ],
      fetchImpl: async (input: string, init: RequestInit) => {
        // Between its bind or wake and its prompt, the worker's credential is on disk.
        if (input.endsWith('/session')) keepSecrets();
        const response = await fetch(input, init);
        printed.push(String(init.body ?? ''), await response.clone().text());
        return response;
      },
      clock: { now: () => server.clock.now().getTime() },
      log: (line: string) => printed.push(line),
    });
  const secrets = new Set<string>();
  const store = at('home', 'run-resume');
  const keepSecrets = () => {
    for (const file of files(store).filter((name) => name.endsWith('.json')))
      for (const token of JSON.parse(readFileSync(file, 'utf8')).tokens) secrets.add(token);
  };
  const state = (table: string, id: string) =>
    sql.prepare(`SELECT state FROM ${table} WHERE id=?`).pluck().get(id);
  const events = () =>
    readFileSync(at('events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  let runner = start();
  try {
    expect(await runner.dispatchOnce()).toBe(true);
    const folder = at('workers', dispatch);
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(folder, 'branch', '--show-current')).toBe('');
    await runner.waitForTurns();
    await runner.heartbeat();
    expect([state('dispatches', dispatch), state('runs', run)]).toEqual(['parked', 'parked']);

    await runner.close();
    runner = start();
    server.clock.advance(11 * 60_000);
    expect(waitCheckOnce(server.runtime).resumable).toEqual(['RCP-1']);
    await runner.heartbeat();
    await runner.waitForStarts();
    await runner.waitForTurns();
    expect(secrets.size).toBeGreaterThan(1);
    await vi.waitFor(async () => {
      await runner.heartbeat();
      expect(state('dispatches', dispatch)).toBe('ended');
    });
    expect(state('runs', run)).toBe('finished');
    expect(
      sql
        .prepare(
          "SELECT count(*) FROM events WHERE type='note.added' AND item_id='RCP-1' AND summary LIKE ?",
        )
        .pluck()
        .get(`%${verdict}%`),
    ).toBe(1);
    await vi.waitFor(() => expect(existsSync(folder)).toBe(false));

    const seen = events();
    expect(seen.filter((e) => e.event === 'mode').map((e) => e.modeId)).toEqual([
      'read-only',
      'read-only',
    ]);
    const [first, second] = seen
      .filter((event) => event.event === 'prompt')
      .map((event) => event.prompt[0].text as string);
    expect(first).toContain(`Run: ${run}`);
    expect(first).toContain(head);
    expect(second).toContain(`Continue run ${run}`);
    expect(leadRow()).toEqual(leadBefore);
    expect(sql.prepare("SELECT count(*) FROM events WHERE type LIKE 'claim.%'").pluck().get()).toBe(
      1,
    );

    // The credential is in no row, file, request, answer, log, prompt or agent output.
    const tables = sql.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all();
    for (const table of tables)
      printed.push(JSON.stringify(sql.prepare(`SELECT * FROM "${String(table)}"`).all()));
    for (const file of [...files(server.dataDir), ...files(at('home')), at('events.jsonl')])
      if (!file.startsWith(store)) printed.push(readFileSync(file, 'latin1'));
    expect(printed.some((text) => text.includes(run))).toBe(true);
    for (const secret of secrets)
      expect(printed.filter((text) => text.includes(secret)).length).toBe(0);
  } finally {
    await runner.close();
    await producer.close();
    (http as HttpServer).closeAllConnections();
    await new Promise<void>((done) => http.close(() => done()));
    await server.cleanup();
    tmp.cleanup();
  }
}, 60_000);
