#!/usr/bin/env node
'use strict';
// ACP agents get a stdio MCP server; this proxy keeps DKT-396's private run
// credentials in its installed store and never writes them into a chat folder.
const fs = require('node:fs');
const readline = require('node:readline');
const { createServer } = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const bridgePath = process.env.DOCKET_CHATS_BRIDGE_PATH;
const sessionFile = process.env.DOCKET_CHATS_SESSION_FILE;
const workerMode = process.env.DOCKET_CHATS_WORKER === '1';
if (!bridgePath || !sessionFile) process.exit(2);
const client = require(bridgePath)({
  url: process.env.DOCKET_URL,
  clientName: process.env.DOCKET_CLIENT,
});
const runIds = new Set();
let sessionId = null;
let docketStreamAbort = null;
let docketStream = null;
let docketStreamLive = false;
let streamClosed = Promise.resolve();
async function holdDocketStream() {
  if (!workerMode || !process.env.DOCKET_URL) return;
  const controller = new AbortController();
  docketStreamAbort = controller;
  docketStream = await fetch(process.env.DOCKET_URL.replace(/\/+$/, '') + '/mcp', {
    method: 'GET',
    headers: {
      accept: 'text/event-stream',
      'mcp-session-id': sessionId,
      ...(process.env.DOCKET_TOKEN ? { authorization: `Bearer ${process.env.DOCKET_TOKEN}` } : {}),
    },
    signal: controller.signal,
  });
  if (!docketStream.ok || !docketStream.body) throw new Error('Docket session stream unavailable');
  docketStreamLive = true;
  streamClosed = (async () => {
    const reader = docketStream.body.getReader();
    try {
      while (!controller.signal.aborted && !(await reader.read()).done) {
        /* keep stream observed */
      }
    } catch {
      /* A disconnected stream is revalidated before the next run-bound call. */
    } finally {
      if (docketStreamAbort === controller) docketStreamLive = false;
    }
  })();
}
async function ensureRunSession(runId) {
  if (!workerMode || !process.env.DOCKET_URL || !runId) return;
  if (!fs.existsSync(client.credentialPath(runId))) {
    runIds.delete(runId);
    return; // Let Docket give the authoritative unknown/ended-run response.
  }
  const who = await client.call('whoami', {});
  const current = who.structuredContent?.session_id;
  if (!current) throw new Error('Docket worker session unavailable');
  if (runIds.has(runId) && docketStreamLive && current === sessionId) return;
  docketStreamAbort?.abort();
  await streamClosed;
  docketStreamLive = false;
  // Rebind every held run before opening the durable stream. A recovery
  // stream and the durable stream cannot coexist on one Docket session.
  const held = [...new Set([...runIds, runId])];
  let force = current === sessionId;
  for (const heldRun of held) {
    if (!fs.existsSync(client.credentialPath(heldRun))) {
      runIds.delete(heldRun);
      continue;
    }
    try {
      await client.rebind(heldRun, force);
    } catch (error) {
      if (error.code !== 'rebind_refused') throw error;
      runIds.delete(heldRun);
      continue;
    }
    force = false;
  }
  const rebound = await client.call('whoami', {});
  sessionId = rebound.structuredContent?.session_id;
  if (!sessionId) throw new Error('Docket worker session unavailable');
  await holdDocketStream();
  runIds.add(runId);
  writeSession();
}
const controlToken = randomBytes(32).toString('base64url');
let controlPort = null;
const control = createServer(async (request, response) => {
  const supplied = request.headers.authorization?.replace(/^Bearer /, '') || '';
  const valid =
    supplied.length === controlToken.length &&
    timingSafeEqual(Buffer.from(supplied), Buffer.from(controlToken));
  if (request.method !== 'POST' || !valid) {
    response.writeHead(403).end();
    return;
  }
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 32_768) {
      response.writeHead(413).end();
      return;
    }
  }
  try {
    const { name, args } = JSON.parse(body);
    // DKT-531: only the runner asks for this; the agent's own tools/call never reaches it.
    if (name === 'create_run_credential') {
      const { digest } = await client.createRunCredential(args.run_id, args);
      runIds.add(args.run_id);
      writeSession();
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ structuredContent: { digest } }));
      return;
    }
    if (
      ![
        'claim_lead',
        'heartbeat',
        'park_run',
        'finish_run',
        'release_lead',
        'recover_run_session',
        'get_context',
      ].includes(name)
    )
      throw new Error('Refused');
    const result = await callTool(name, args || {});
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
  } catch {
    response.writeHead(400).end();
  }
});
const writeSession = () =>
  fs.writeFileSync(
    sessionFile,
    JSON.stringify({
      session_id: sessionId,
      run_ids: [...runIds],
      ...(workerMode ? { control_port: controlPort, control_token: controlToken } : {}),
    }),
    {
      mode: 0o600,
    },
  );
const reply = (id, result, error) =>
  process.stdout.write(
    JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n',
  );
async function callToolNow(name, args) {
  if (args?.run_id) await ensureRunSession(args.run_id);
  const result = await client.call(name, args);
  if (!result.isError && ['claim_lead', 'start_run'].includes(name)) {
    const runId = result.structuredContent?.run_id;
    // A requested worker's run gets its own holder, so this session must not keep or recover it.
    if (runId && !args?.dispatch) {
      runIds.add(runId);
      writeSession();
    }
  }
  if (!result.isError && ['finish_run', 'release_lead'].includes(name)) {
    runIds.delete(args?.run_id);
    writeSession();
  }
  return result;
}
let toolChain = Promise.resolve();
function callTool(name, args) {
  const next = toolChain.then(() => callToolNow(name, args));
  toolChain = next.catch(() => {});
  return next;
}
async function handle(message) {
  if (message.method === 'notifications/initialized') return;
  if (message.id === undefined) return;
  try {
    if (message.method === 'initialize') {
      const who = await client.call('whoami', {});
      sessionId = who.structuredContent?.session_id;
      if (!sessionId) throw new Error('Bridge session unavailable');
      await holdDocketStream();
      if (workerMode) {
        await new Promise((resolve, reject) =>
          control.listen(0, '127.0.0.1', resolve).once('error', reject),
        );
        controlPort = control.address().port;
      }
      writeSession();
      reply(message.id, {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'docket-chats-bridge', version: '1' },
      });
    } else if (message.method === 'tools/list') {
      const listed = await client.list();
      reply(message.id, { tools: listed.tools || [] });
    } else if (message.method === 'tools/call') {
      const result = await callTool(message.params?.name, message.params?.arguments || {});
      reply(message.id, result);
    } else reply(message.id, null, { code: -32601, message: 'Method not found' });
  } catch {
    reply(message.id, null, { code: -32603, message: 'Docket bridge unavailable' });
  }
}
const input = readline.createInterface({ input: process.stdin });
let chain = Promise.resolve();
input.on('line', (line) => {
  chain = chain.then(async () => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    await handle(message);
  });
});
const heartbeatMs =
  process.env.NODE_ENV === 'test' && Number(process.env.DOCKET_CHATS_TEST_HEARTBEAT_MS) > 0
    ? Number(process.env.DOCKET_CHATS_TEST_HEARTBEAT_MS)
    : 600_000;
const timer = setInterval(() => {
  for (const runId of runIds) void callTool('heartbeat', { run_id: runId }).catch(() => {});
}, heartbeatMs);
input.on('close', () => {
  clearInterval(timer);
  docketStreamAbort?.abort();
  if (workerMode) control.close();
  void client.close();
});
