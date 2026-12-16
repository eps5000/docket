import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const proxy = resolve(dirname(fileURLToPath(import.meta.url)), 'mcp-stdio.cjs');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function bridgeServerForAgent(config, server) {
  return config.bridge_server_name ? { ...server, name: config.bridge_server_name } : server;
}

export function createBridge({ bridgePath, home, baseUrl = 'http://127.0.0.1:7420' }) {
  if (!bridgePath) throw new Error('DKT-396 bridge path is required');
  const script = resolve(bridgePath);
  const require = createRequire(import.meta.url);
  const sessionFolder = resolve(home, 'sessions');
  return {
    async open(turn) {
      await mkdir(sessionFolder, { recursive: true, mode: 0o700 });
      const sessionFile = join(sessionFolder, randomUUID() + '.json');
      let sessionId = null;
      const mcpServer = {
        name: 'docket',
        command: process.execPath,
        args: [proxy],
        env: [
          { name: 'DOCKET_CHATS_BRIDGE_PATH', value: script },
          { name: 'DOCKET_CHATS_SESSION_FILE', value: sessionFile },
          { name: 'DOCKET_URL', value: baseUrl },
          { name: 'DOCKET_CHATS_WORKER', value: turn.scope === 'worker' ? '1' : '0' },
          {
            name: 'DOCKET_CLIENT',
            value: turn.scope === 'advisor' ? `advisor-${turn.project_key}` : 'docket-worker',
          },
          // DKT-531: the producer's bridge on this PC already keeps a credential for the same run.
          ...(turn.requested
            ? [{ name: 'DOCKET_RESUME_DIR', value: resolve(home, 'run-resume') }]
            : []),
        ],
      };
      return {
        mcpServer,
        get sessionId() {
          return sessionId;
        },
        async reset() {
          sessionId = null;
          await rm(sessionFile, { force: true });
        },
        async ready() {
          for (let attempt = 0; attempt < 100; attempt++) {
            try {
              const data = JSON.parse(await readFile(sessionFile, 'utf8'));
              if (data.session_id) {
                sessionId = data.session_id;
                return sessionId;
              }
            } catch (error) {
              if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
            }
            await sleep(100);
          }
          throw new Error('Docket MCP bridge did not start');
        },
        async hostedRuns() {
          try {
            return JSON.parse(await readFile(sessionFile, 'utf8')).run_ids || [];
          } catch {
            return [];
          }
        },
        async call(name, args) {
          const session = JSON.parse(await readFile(sessionFile, 'utf8'));
          if (!session.control_port || !session.control_token)
            throw new Error('Worker bridge control unavailable');
          const response = await fetch(`http://127.0.0.1:${session.control_port}`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${session.control_token}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ name, args }),
            signal: AbortSignal.timeout(30_000),
          });
          if (!response.ok) throw new Error('Worker bridge call unavailable');
          const result = await response.json();
          if (result.isError || result.structuredContent?.code) {
            // DKT-791: the refusal's own words travel with it, for the worker's end reason.
            const { code, message } = result.structuredContent ?? {};
            throw Object.assign(new Error(`Docket ${name} refused`), {
              refusal: {
                code: typeof code === 'string' ? code : null,
                message: typeof message === 'string' ? message : null,
              },
            });
          }
          sessionId = JSON.parse(await readFile(sessionFile, 'utf8')).session_id || sessionId;
          return result.structuredContent;
        },
        async heartbeat(runId) {
          const client = require(script)({ url: baseUrl });
          try {
            return await client.call('heartbeat', { run_id: runId });
          } finally {
            await client.close();
          }
        },
        async close() {
          await rm(sessionFile, { force: true });
        },
      };
    },
  };
}
