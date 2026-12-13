#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRunner } from './lib/runner.mjs';
import { validateConfig } from './lib/config.mjs';

const configPath = process.argv[2];
if (!configPath) {
  process.stderr.write('Usage: node docket-chats.mjs CONFIG_JSON\n');
  process.exit(2);
}
const config = validateConfig(JSON.parse(await readFile(resolve(configPath), 'utf8')));
if (process.env.DOCKET_CHATS_URL) config.baseUrl = process.env.DOCKET_CHATS_URL;
const runner = createRunner(config);
const workerLoop = config.workerMode
  ? (await import('./lib/workers/dispatch-loop.mjs')).createDispatchLoop(config)
  : null;
if (workerLoop?.disabledReason)
  process.stderr.write(`docket-workers: ${workerLoop.disabledReason}; workers disabled\n`);
const workers = workerLoop?.disabledReason ? null : workerLoop;
let sweeping = false;
const boxSweep = async () => {
  if (!workers || sweeping) return;
  sweeping = true;
  try {
    const { runBoxCleanup } = await import('./lib/workers/cleanup.mjs');
    await runBoxCleanup(config);
  } catch (error) {
    process.stderr.write(`docket-boxes: ${error.code || 'cleanup_error'}\n`);
  } finally {
    sweeping = false;
  }
};
if (workers) void boxSweep();
const boxSweepTimer = workers ? setInterval(() => void boxSweep(), 10 * 60_000) : null;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const heartbeat = () => {
  void runner.heartbeatHostedRuns().catch(() => {});
  void runner.heartbeatRunner().catch(() => {});
};
heartbeat();
const heartbeatTimer = setInterval(heartbeat, 60_000);
let stopped = false;
const workerHeartbeatTimer = workers
  ? setInterval(() => {
      void workers.heartbeat().catch((error) => {
        process.stderr.write(`docket-workers: ${error.code || 'heartbeat_error'}\n`);
      });
    }, 30_000)
  : null;
const workerTask = workers
  ? (async () => {
      while (!stopped) {
        try {
          const worked = await workers.dispatchOnce();
          if (!worked) await sleep(1000);
        } catch (error) {
          process.stderr.write(`docket-workers: ${error.code || 'dispatch_error'}\n`);
          await sleep(5000);
        }
      }
    })()
  : null;
process.once('SIGINT', () => {
  stopped = true;
});
process.once('SIGTERM', () => {
  stopped = true;
});
while (!stopped) {
  try {
    const worked = await runner.dispatchOnce();
    if (!worked) await sleep(1000);
  } catch (error) {
    process.stderr.write(`docket-chats: ${error.code || 'runner_error'}\n`);
    await sleep(5000);
  }
}
clearInterval(heartbeatTimer);
if (workerHeartbeatTimer) clearInterval(workerHeartbeatTimer);
if (boxSweepTimer) clearInterval(boxSweepTimer);
await workerTask;
await workers?.close();
await runner.close();
