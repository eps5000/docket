#!/usr/bin/env node
'use strict';
// ACP agents get a stdio MCP server; this proxy keeps DKT-396's private run
// credentials in its installed store and never writes them into a chat folder.
const fs = require('node:fs');
const readline = require('node:readline');
const bridgePath = process.env.DOCKET_CHATS_BRIDGE_PATH;
const sessionFile = process.env.DOCKET_CHATS_SESSION_FILE;
if (!bridgePath || !sessionFile) process.exit(2);
const client = require(bridgePath)({
  url: process.env.DOCKET_URL,
  clientName: process.env.DOCKET_CLIENT,
});
const runIds = new Set();
let sessionId = null;
const writeSession = () =>
  fs.writeFileSync(sessionFile, JSON.stringify({ session_id: sessionId, run_ids: [...runIds] }), {
    mode: 0o600,
  });
const reply = (id, result, error) =>
  process.stdout.write(
    JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n',
  );
async function handle(message) {
  if (message.method === 'notifications/initialized') return;
  if (message.id === undefined) return;
  try {
    if (message.method === 'initialize') {
      const who = await client.call('whoami', {});
      sessionId = who.structuredContent?.session_id;
      if (!sessionId) throw new Error('Bridge session unavailable');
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
      const result = await client.call(message.params?.name, message.params?.arguments || {});
      if (!result.isError && ['claim_lead', 'start_run'].includes(message.params?.name)) {
        const runId = result.structuredContent?.run_id;
        if (runId) {
          runIds.add(runId);
          writeSession();
        }
      }
      if (!result.isError && ['finish_run', 'release_lead'].includes(message.params?.name)) {
        runIds.delete(message.params?.arguments?.run_id);
        writeSession();
      }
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
  for (const runId of runIds) void client.call('heartbeat', { run_id: runId }).catch(() => {});
}, heartbeatMs);
input.on('close', () => {
  clearInterval(timer);
  void client.close();
});
