import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

test('close observes an already signaled child without waiting for a second exit', async () => {
  const { closeAgentProcess } = await import('../lib/acp-client.mjs');
  assert.equal(typeof closeAgentProcess, 'function');
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = 'SIGTERM';
  let killed = false;
  child.kill = () => {
    killed = true;
  };
  let closed = false;
  await Promise.race([
    closeAgentProcess(
      {
        close() {
          closed = true;
        },
      },
      child,
    ),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('close waited for a second exit')), 200),
    ),
  ]);
  assert.equal(closed, true);
  assert.equal(killed, false);
});
