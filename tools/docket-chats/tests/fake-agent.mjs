import { agent, methods, ndJsonStream, RequestError } from '../vendor/acp-sdk.mjs';
import { Readable, Writable } from 'node:stream';
import { appendFileSync, existsSync } from 'node:fs';

const record = (event) =>
  appendFileSync(process.env.FAKE_AGENT_EVENTS, JSON.stringify(event) + '\n');
const mode = process.env.FAKE_ACP_MODE || 'ok';
let session = 'fake-session';
const app = agent({ name: 'fake-agent' });
app.onRequest(methods.agent.initialize, async () => {
  record({ event: 'initialize', cwd: process.cwd(), pid: process.pid });
  return { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'fake-agent', version: 'test-1' }, authMethods: [] };
});
app.onRequest(methods.agent.auth.status, async () => ({ state: process.env.FAKE_ACP_AUTH || 'authenticated' }));
app.onRequest(methods.agent.session.new, async ({ params }) => {
  record({ event: 'new', mcpServers: params.mcpServers, cwd: params.cwd });
  return { sessionId: session };
});
app.onRequest(methods.agent.session.load, async ({ params }) => {
  record({ event: 'load', sessionId: params.sessionId });
  return {};
});
app.onRequest(methods.agent.session.prompt, async ({ params, client }) => {
  record({ event: 'prompt', prompt: params.prompt });
  if (process.env.FAKE_ACP_GATE) {
    while (!existsSync(process.env.FAKE_ACP_GATE)) {
      await new Promise((done) => setTimeout(done, 10));
    }
  }
  if (mode === 'auth') throw RequestError.authRequired();
  await client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } },
  });
  await client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'Read file',
      name: 'read_file',
    },
  });
  await client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } },
  });
  await client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: {
      sessionUpdate: 'usage_update',
      used: 20,
      size: 100,
      cost: { amount: 0.02, currency: 'USD' },
    },
  });
  if (mode === 'crash') process.exit(8);
  if (mode === 'signal') process.kill(process.pid, 'SIGTERM');
  return { stopReason: 'end_turn' };
});
const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
await app.connect(stream).closed;
