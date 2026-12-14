import { spawn } from 'node:child_process';
import type { Server as HttpServer } from 'node:http';
import { once } from 'node:events';
import { writeFileSync, readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';
import { createTestServer } from './harness.js';

it('real disposable Docket keeps a worker through restart and wakes its parked run', async () => {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  if (port === 7420 || port === 7421) throw new Error('Test selected a reserved Docket port');
  const url = `http://127.0.0.1:${port}`;
  const capability = 'test_host_capability_1234567890123456';
  const env = {
    DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}`,
    DOCKET_TEXT_ONLY_CLIENTS: '',
    DOCKET_ENGINE_WRITES: 'build',
    DOCKET_HOST_RECEIPT_KEY: capability,
  };
  let server = createTestServer({ env, log: () => {} });
  const firstServer = server;
  insertProject(server.runtime.db, 'RCP');
  server.runtime.db.sqlite
    .prepare("UPDATE worker_settings SET started_by = 'docket' WHERE project_key = 'RCP'")
    .run();
  insertItem(server.runtime.db, { id: 'RCP-465', status: 'ready' });
  server.runtime.db.sqlite
    .prepare(
      "INSERT INTO worker_machines (id, name, kind, slots, sort) VALUES ('wm_test','This PC','local',2,0)",
    )
    .run();
  server.runtime.db.sqlite
    .prepare(
      "INSERT INTO dispatches (id, project_key, item_id, role, machine_id, agent, state, reason, requested_by, created_at) VALUES ('dp_test','RCP','RCP-465','implementer','wm_test','fake','queued','Ready','docket',?)",
    )
    .run(server.clock.now().toISOString());
  let http = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port });
  const tmp = tempDir('dkt465-runner-');
  const script = join(tmp.dir, 'docket-mcp.cjs');
  const events = join(tmp.dir, 'agent-events.jsonl');
  const gate = join(tmp.dir, 'agent-turn-gate');
  writeFileSync(script, mcpClientScript());
  const bridgeModule = await import(
    pathToFileURL(resolve('..', 'tools', 'docket-chats', 'lib', 'bridge.mjs')).href
  );
  const runnerModule = await import(
    pathToFileURL(resolve('..', 'tools', 'docket-chats', 'lib', 'workers', 'dispatch-loop.mjs'))
      .href
  );
  const agentModule = await import(
    pathToFileURL(resolve('..', 'tools', 'docket-chats', 'lib', 'acp-client.mjs')).href
  );
  let wake = false;
  const proxies: ReturnType<typeof spawn>[] = [];
  const bridges: {
    sessionId: string | null;
    call: (name: string, args: object) => Promise<unknown>;
  }[] = [];
  const adapter = {
    async prepare() {
      return tmp.dir;
    },
    async openBridge() {
      const bridge = await bridgeModule
        .createBridge({ bridgePath: script, home: tmp.dir, baseUrl: url })
        .open({ scope: 'worker', project_key: 'RCP', item_id: 'RCP-465' });
      const child = spawn(bridge.mcpServer.command, bridge.mcpServer.args, {
        env: {
          ...process.env,
          ...Object.fromEntries(
            bridge.mcpServer.env.map((entry: { name: string; value: string }) => [
              entry.name,
              entry.value,
            ]),
          ),
          DOCKET_TOKEN: server.runtime.secrets.agentToken(),
          DOCKET_RESUME_DIR: join(tmp.dir, 'private'),
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      proxies.push(child);
      child.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
      );
      await bridge.ready();
      bridges.push(bridge);
      return {
        mcpServer: bridge.mcpServer,
        get sessionId() {
          return bridge.sessionId;
        },
        ready: () => bridge.ready(),
        call: (name: string, args: object) => bridge.call(name, args),
        async close() {
          child.stdin.end();
          if (child.exitCode === null) await once(child, 'exit');
          await bridge.close();
        },
      };
    },
    start({
      agentConfig,
      cwd,
      onUpdate,
      permissionPolicy,
    }: {
      agentConfig: object;
      cwd: string;
      onUpdate: (...args: unknown[]) => void;
      permissionPolicy: () => boolean;
    }) {
      return agentModule.startAgent(agentConfig, cwd, onUpdate, permissionPolicy);
    },
    async teardown({ agent }: { agent?: { close: () => Promise<void> } }) {
      await agent?.close();
    },
  };
  const fetchImpl = async (input: string, init: RequestInit) => {
    const response = await fetch(input, init);
    if (new URL(input).pathname === '/agent/workers/heartbeat' && response.ok && wake) {
      wake = false;
      const data = (await response.json()) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ ...data, instructions: [{ action: 'wake', dispatch_id: 'dp_test' }] }),
        { status: 200 },
      );
    }
    return response;
  };
  const config = {
    baseUrl: url,
    hostCapability: capability,
    home: tmp.dir,
    agents: [
      {
        name: 'fake',
        command: process.execPath,
        args: [resolve('..', 'tools', 'docket-chats', 'tests', 'fake-agent.mjs')],
        env: { FAKE_AGENT_EVENTS: events, FAKE_ACP_GATE: gate },
      },
    ],
    bridgePath: script,
    machines: { local: adapter },
    fetchImpl,
    workerBranchOwner: 'eps5000',
  };
  const runner = runnerModule.createDispatchLoop(config);
  try {
    expect(await runner.dispatchOnce()).toBe(true);
    const runId = (
      server.runtime.db.sqlite
        .prepare("SELECT run_id FROM dispatches WHERE id = 'dp_test'")
        .get() as { run_id: string }
    ).run_id;
    expect(runId).toMatch(/^run_/);
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES ('msg_live','dp_test','producer','Check the live case','queued',?)",
      )
      .run(server.clock.now().toISOString());
    await runner.heartbeat();
    expect(readFileSync(events, 'utf8')).not.toContain('Check the live case');
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT state FROM worker_messages WHERE id = 'msg_live'")
        .get(),
    ).toEqual({ state: 'queued' });
    writeFileSync(gate, 'go');
    await runner.waitForTurns();
    await runner.heartbeat();
    await runner.waitForTurns();
    expect(readFileSync(events, 'utf8')).toContain('Check the live case');
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT state FROM worker_messages WHERE id = 'msg_live'")
        .get(),
    ).toEqual({ state: 'delivered' });
    (http as HttpServer).closeAllConnections();
    await new Promise<void>((done) => http.close(() => done()));
    await server.runtime.close();
    server = createTestServer({ env, dataDir: firstServer.dataDir, log: () => {} });
    http = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port });
    await once(http, 'listening');
    await runner.heartbeat().catch(() => runner.heartbeat());
    expect(runner.activeCount()).toBe(1);
    expect(bridges[0]?.sessionId).toBeTruthy();
    server.runtime.db.sqlite.prepare("UPDATE runs SET state = 'parked' WHERE id = ?").run(runId);
    await runner.heartbeat();
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES ('msg_parked','dp_test','owner','Check the parked case','queued',?)",
      )
      .run(server.clock.now().toISOString());
    wake = true;
    await runner.heartbeat();
    await runner.waitForTurns();
    const prompts = readFileSync(events, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((event) => event.event === 'prompt');
    const resumed = prompts.filter((entry) =>
      JSON.stringify(entry.prompt).includes(
        `Continue run ${runId}; heartbeat first; read get_context`,
      ),
    );
    expect(resumed).toHaveLength(1);
    expect(JSON.stringify(resumed[0].prompt)).toContain(
      `Continue run ${runId}; heartbeat first; read get_context`,
    );
    expect(JSON.stringify(resumed[0].prompt)).toContain('Check the parked case');
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT state FROM worker_messages WHERE id = 'msg_parked'")
        .get(),
    ).toEqual({ state: 'delivered' });
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT run_id, end_outcome FROM dispatches WHERE id = 'dp_test'")
        .get(),
    ).toEqual({ run_id: runId, end_outcome: null });
  } finally {
    await runner.close();
    for (const child of proxies) if (child.exitCode === null) child.kill();
    (http as HttpServer).closeAllConnections();
    await new Promise<void>((done) => http.close(() => done()));
    await server.cleanup();
    await firstServer.cleanup();
    tmp.cleanup();
  }
}, 30_000);
