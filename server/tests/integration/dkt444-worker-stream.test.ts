import { spawn } from 'node:child_process';
import type { Server as HttpServer } from 'node:http';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';
import { createTestServer } from './harness.js';

type ProxyReply = {
  id: number;
  result?: { isError?: boolean; structuredContent?: { run_id?: string } };
  error?: { code: number; message: string };
};

it('worker bridge keeps a live Docket stream while its session claims a lead', async () => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  const url = `http://127.0.0.1:${port}`;
  const server = createTestServer({
    env: {
      DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}`,
      DOCKET_TEXT_ONLY_CLIENTS: '',
      DOCKET_ENGINE_WRITES: 'build',
    },
    log: () => {},
  });
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-444', status: 'ready' });
  insertItem(server.runtime.db, { id: 'RCP-446', status: 'ready' });
  insertItem(server.runtime.db, { id: 'RCP-447', status: 'ready' });
  const http = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port });
  const tmp = tempDir('dkt444-worker-stream-');
  const script = join(tmp.dir, 'docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  const module = await import(
    pathToFileURL(resolve('..', 'tools', 'docket-chats', 'lib', 'bridge.mjs')).href
  );
  const bridge = await module
    .createBridge({ bridgePath: script, home: tmp.dir, baseUrl: url })
    .open({ scope: 'worker', project_key: 'RCP' });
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
  let output = '';
  let sequence = 1;
  const pending = new Map<number, (reply: ProxyReply) => void>();
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    while (output.includes('\n')) {
      const index = output.indexOf('\n');
      const reply = JSON.parse(output.slice(0, index)) as ProxyReply;
      output = output.slice(index + 1);
      pending.get(reply.id)?.(reply);
      pending.delete(reply.id);
    }
  });
  const proxyTool = (name: string, args: object) =>
    new Promise<ProxyReply>((done, reject) => {
      const id = ++sequence;
      pending.set(id, done);
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args },
        }) + '\n',
      );
      setTimeout(() => reject(new Error('Worker bridge did not reply')), 5000).unref();
    });
  try {
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
    );
    await bridge.ready();
    const claimed = await bridge.call('claim_lead', {
      id: 'RCP-444',
      agent_label: 'rcp-444-implementer',
      brief: 'Worker brief',
      orchestrator: { name: 'docket', dispatch_id: 'dp_worker', session_id: bridge.sessionId },
    });
    expect(claimed.run_id).toMatch(/^run_/);
    for (const name of [
      'heartbeat',
      'park_run',
      'finish_run',
      'release_lead',
      'recover_run_session',
      'get_context',
    ]) {
      await expect(bridge.call(name, { run_id: 'run_unknown' })).rejects.toThrow(
        `Docket ${name} refused`,
      );
    }
    await expect(bridge.call('get_item', { id: 'RCP-444' })).rejects.toThrow(
      'Worker bridge call unavailable',
    );
    expect(
      (
        await proxyTool('park_run', {
          run_id: claimed.run_id,
          reason: 'Waiting for review',
          waiting_on: { orchestrator: true },
        })
      ).result?.isError,
    ).not.toBe(true);
    const finished = await bridge.call('claim_lead', {
      id: 'RCP-446',
      agent_label: 'rcp-446-implementer',
      brief: 'Worker brief',
      orchestrator: { name: 'docket', dispatch_id: 'dp_finish', session_id: bridge.sessionId },
    });
    expect(
      (
        await proxyTool('finish_run', {
          run_id: finished.run_id,
          result: 'finished',
          summary: 'Done',
        })
      ).result?.isError,
    ).not.toBe(true);
    const released = await bridge.call('claim_lead', {
      id: 'RCP-447',
      agent_label: 'rcp-447-implementer',
      brief: 'Worker brief',
      orchestrator: { name: 'docket', dispatch_id: 'dp_release', session_id: bridge.sessionId },
    });
    expect(
      await bridge.call('release_lead', {
        id: 'RCP-447',
        run_id: released.run_id,
        reason: 'Stopped cleanly',
      }),
    ).toBeTruthy();
  } finally {
    child.stdin.end();
    if (child.exitCode === null) await once(child, 'exit');
    await bridge.close();
    await new Promise<void>((done) => http.close(() => done()));
    await server.cleanup();
    tmp.cleanup();
  }
});

it('worker bridge rebinds after a Docket restart before reopening its stream', async () => {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  const url = `http://127.0.0.1:${port}`;
  const env = {
    DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}`,
    DOCKET_TEXT_ONLY_CLIENTS: '',
    DOCKET_ENGINE_WRITES: 'build',
  };
  let server = createTestServer({ env, log: () => {} });
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-465', status: 'ready' });
  insertItem(server.runtime.db, { id: 'RCP-466', status: 'ready' });
  let http = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port });
  const tmp = tempDir('dkt465-restart-');
  const script = join(tmp.dir, 'docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  const module = await import(
    pathToFileURL(resolve('..', 'tools', 'docket-chats', 'lib', 'bridge.mjs')).href
  );
  const bridge = await module
    .createBridge({ bridgePath: script, home: tmp.dir, baseUrl: url })
    .open({ scope: 'worker', project_key: 'RCP' });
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
  const initialServer = server;
  let output = '';
  let sequence = 1;
  const pending = new Map<number, (reply: ProxyReply) => void>();
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    while (output.includes('\n')) {
      const index = output.indexOf('\n');
      const reply = JSON.parse(output.slice(0, index)) as ProxyReply;
      output = output.slice(index + 1);
      pending.get(reply.id)?.(reply);
      pending.delete(reply.id);
    }
  });
  const proxyTool = (name: string, args: object) =>
    new Promise<ProxyReply>((done, reject) => {
      const id = ++sequence;
      pending.set(id, done);
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args },
        }) + '\n',
      );
      setTimeout(() => reject(new Error('Worker child bridge did not reply')), 5000).unref();
    });
  try {
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
    );
    await bridge.ready();
    const original = bridge.sessionId;
    const claimed = await bridge.call('claim_lead', {
      id: 'RCP-465',
      agent_label: 'rcp-465-implementer',
      brief: 'Worker brief',
      orchestrator: { name: 'docket', dispatch_id: 'dp_restart', session_id: original },
    });
    const childRun = await proxyTool('start_run', {
      id: 'RCP-465',
      parent_run_id: claimed.run_id,
      agent_label: 'rcp-465-child',
    });
    expect(childRun.result?.isError).not.toBe(true);
    const childRunId = childRun.result?.structuredContent?.run_id;
    expect(childRunId).toMatch(/^run_/);
    (http as HttpServer).closeAllConnections();
    await new Promise<void>((done) => http.close(() => done()));
    await server.runtime.close();
    server = createTestServer({ env, dataDir: initialServer.dataDir, log: () => {} });
    http = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port });
    expect(await bridge.call('heartbeat', { run_id: claimed.run_id })).toBeTruthy();
    expect(await bridge.call('heartbeat', { run_id: childRunId })).toBeTruthy();
    expect(bridge.sessionId).not.toBe(original);
    expect(
      await bridge.call('finish_run', {
        run_id: childRunId,
        result: 'finished',
        summary: 'Child done',
      }),
    ).toBeTruthy();
    await expect(bridge.call('heartbeat', { run_id: childRunId })).rejects.toThrow(
      'Docket heartbeat refused',
    );
    await expect(bridge.call('heartbeat', { run_id: 'run_unknown' })).rejects.toThrow(
      'Docket heartbeat refused',
    );
  } finally {
    child.stdin.end();
    if (child.exitCode === null) await once(child, 'exit');
    await bridge.close();
    await new Promise<void>((done) => http.close(() => done()));
    await server.cleanup();
    await initialServer.cleanup();
    tmp.cleanup();
  }
}, 15_000);

it('a chat bridge can close and reopen a held run without a competing stream', async () => {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  const url = `http://127.0.0.1:${port}`;
  const server = createTestServer({
    env: {
      DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}`,
      DOCKET_TEXT_ONLY_CLIENTS: '',
      DOCKET_ENGINE_WRITES: 'build',
    },
    log: () => {},
  });
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-445', status: 'ready' });
  const http = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port });
  const tmp = tempDir('dkt444-chat-reopen-');
  const script = join(tmp.dir, 'docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  const module = await import(
    pathToFileURL(resolve('..', 'tools', 'docket-chats', 'lib', 'bridge.mjs')).href
  );
  const factory = module.createBridge({ bridgePath: script, home: tmp.dir, baseUrl: url });
  const children: ReturnType<typeof spawn>[] = [];
  const open = async () => {
    const bridge = await factory.open({ scope: 'advisor', project_key: 'RCP' });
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
    children.push(child);
    let buffer = '';
    let next = 0;
    const pending = new Map<number, (value: ProxyReply) => void>();
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      while (buffer.includes('\n')) {
        const index = buffer.indexOf('\n');
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        const reply = JSON.parse(line) as ProxyReply;
        pending.get(reply.id)?.(reply);
        pending.delete(reply.id);
      }
    });
    const call = (method: string, params = {}) =>
      new Promise<ProxyReply>((done, reject) => {
        const id = ++next;
        pending.set(id, done);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        setTimeout(() => reject(new Error('Chat bridge did not reply')), 5000).unref();
      });
    await call('initialize');
    await bridge.ready();
    return { bridge, call };
  };
  try {
    const first = await open();
    const claimed = await first.call('tools/call', {
      name: 'claim_lead',
      arguments: { id: 'RCP-445', agent_label: 'chat-worker' },
    });
    const runId = claimed.result?.structuredContent?.run_id;
    expect(runId).toMatch(/^run_/);
    await first.bridge.close();
    const second = await open();
    const beat = await second.call('tools/call', {
      name: 'heartbeat',
      arguments: { run_id: runId },
    });
    expect(beat.result?.isError).not.toBe(true);
    expect(beat.error).toBeUndefined();
    const release = await second.call('tools/call', {
      name: 'release_lead',
      arguments: { id: 'RCP-445', run_id: runId, reason: 'Chat finished' },
    });
    expect(release.result?.isError).not.toBe(true);
    await second.bridge.close();
  } finally {
    for (const child of children) {
      child.stdin?.end();
      if (child.exitCode === null) await once(child, 'exit');
    }
    await new Promise<void>((done) => http.close(() => done()));
    await server.cleanup();
    tmp.cleanup();
  }
});
