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

test('POSIX close escalates an unresponsive process group without waiting forever', async () => {
  const { closeAgentProcess } = await import('../lib/acp-client.mjs');
  const child = new EventEmitter();
  child.pid = 12345;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {
    throw new Error('must signal the process group');
  };
  const signals = [];
  await Promise.race([
    closeAgentProcess({ close() {} }, child, {
      platform: 'linux',
      graceMs: 20,
      signalGroup(pid, signal) {
        signals.push([pid, signal]);
        if (signal === 'SIGKILL') {
          child.signalCode = signal;
          child.emit('exit', null, signal);
        }
      },
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('close hung')), 300)),
  ]);
  assert.deepEqual(signals, [
    [-12345, 'SIGTERM'],
    [-12345, 'SIGKILL'],
  ]);
});

test('Windows close terminates the whole adapter process tree', async () => {
  const { closeAgentProcess } = await import('../lib/acp-client.mjs');
  const child = new EventEmitter();
  child.pid = 321;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {
    throw new Error('must terminate tree');
  };
  const pids = [];
  await closeAgentProcess({ close() {} }, child, {
    platform: 'win32',
    graceMs: 20,
    async killTree(pid) {
      pids.push(pid);
      child.exitCode = 1;
      child.emit('exit', 1);
    },
  });
  assert.deepEqual(pids, [321]);
});

test('Windows close retries a failed tree termination before giving up', async () => {
  const { closeAgentProcess } = await import('../lib/acp-client.mjs');
  const child = new EventEmitter();
  child.pid = 321;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {
    throw new Error('single-process kill is insufficient');
  };
  let attempts = 0;
  await closeAgentProcess({ close() {} }, child, {
    platform: 'win32',
    graceMs: 20,
    async killTree() {
      if (++attempts === 1) throw new Error('transient taskkill failure');
      child.exitCode = 1;
      child.emit('exit', 1);
    },
  });
  assert.equal(attempts, 2);
});
