#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRunner } from './lib/runner.mjs';
import { validateConfig } from './lib/config.mjs';
import { readPresets, withPresetSignIn } from './lib/agent-checks.mjs';

const configPath = process.argv[2];
if (!configPath) {
  process.stderr.write('Usage: node docket-chats.mjs CONFIG_JSON\n');
  process.exit(2);
}
const config = validateConfig(JSON.parse(await readFile(resolve(configPath), 'utf8')));
config.agents = withPresetSignIn(config.agents, await readPresets());
if (process.env.DOCKET_CHATS_URL) config.baseUrl = process.env.DOCKET_CHATS_URL;
const runner = createRunner({
  ...config,
  log: (line) => process.stderr.write(`docket-chats: ${line}\n`),
});
const workerLoop = config.workerMode
  ? (await import('./lib/workers/dispatch-loop.mjs')).createDispatchLoop({
      ...config,
      boxes: true, // DKT-701: after the settings, so that no setting turns it off or on (G39).
      machineChecks: true, // DKT-757: likewise; only a test turns the idle checks off.
      sweep: true, // DKT-757 review: likewise for the cleanup of what a runner left behind.
      log: (line) => process.stderr.write(`docket-workers: ${line}\n`),
    })
  : null;
if (workerLoop?.disabledReason)
  process.stderr.write(`docket-workers: ${workerLoop.disabledReason}; workers disabled\n`);
const workers = workerLoop?.disabledReason ? null : workerLoop;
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
await workerTask;
await workers?.close();
await runner.close();
