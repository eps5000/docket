import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPromoteRunner, fileLedger } from './docket-promote.mjs';

function fakeServer(
  config = { state: 'running', promote_command: 'fake promote', smoke_command: 'fake smoke' },
) {
  const calls = [];
  const request = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({
      path: parsed.pathname,
      search: parsed.search,
      body: init.body && JSON.parse(init.body),
      headers: init.headers,
    });
    if (parsed.pathname === '/agent/changes/wait')
      return Response.json({
        status: 'changed',
        next_cursor: '43',
        events: [{ item_id: 'TST-1', type: 'epic.release_accepted' }],
      });
    if (parsed.pathname === '/agent/promote-config')
      return Response.json({ epic: 'TST-1', accept_decision_id: 'rd_fake', ...config });
    if (parsed.pathname === '/agent/promote-result') return Response.json({ state: 'recorded' });
    throw new Error('unexpected route');
  };
  return { calls, request };
}

const ledger = () => {
  const started = new Set();
  return {
    has: async (key) => started.has(key),
    mark: async (key) => {
      started.add(key);
    },
  };
};

describe('host promotion runner, with fake commands only', () => {
  it('persists a before-command marker across runner instances', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'docket-promote-fake-'));
    try {
      assert.equal(await fileLedger(dir).mark('TST-1:rd_fake'), true);
      assert.equal(await fileLedger(dir).has('TST-1:rd_fake'), true);
      assert.equal(await fileLedger(dir).mark('TST-1:rd_fake'), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('long-polls the accept event, runs promote then smoke and reports both', async () => {
    const server = fakeServer();
    const commands = [];
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request: server.request,
      ledger: ledger(),
      runCommand: async (command) => {
        commands.push(command);
        return { ok: true, log_tail: 'fake pass' };
      },
    });
    assert.equal(await runner.poll('42'), '43');
    assert.deepEqual(commands, ['fake promote', 'fake smoke']);
    assert.match(server.calls[0].search, /types=epic.release_accepted/);
    assert.match(server.calls[0].search, /timeout_s=30/);
    assert.deepEqual(
      server.calls
        .filter((call) => call.path === '/agent/promote-result')
        .map((call) => call.body.step),
      ['promote', 'smoke'],
    );
  });

  it('stops after a failed promote and never retries that accept decision', async () => {
    const server = fakeServer();
    const attempts = [];
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request: server.request,
      ledger: ledger(),
      runCommand: async (command) => {
        attempts.push(command);
        return { ok: false, log_tail: 'exit_1' };
      },
    });
    await runner.poll('42');
    await runner.poll('42');
    assert.deepEqual(attempts, ['fake promote']);
    assert.deepEqual(
      server.calls.filter((call) => call.path === '/agent/promote-result').map((call) => call.body),
      [
        {
          epic: 'TST-1',
          accept_decision_id: 'rd_fake',
          ok: false,
          step: 'promote',
          log_tail: 'exit_1',
        },
      ],
    );
  });

  it('resumes only smoke after a recorded promote and never reruns promote', async () => {
    const server = fakeServer({
      state: 'promoted',
      promote_command: null,
      smoke_command: 'fake smoke',
    });
    const started = ledger();
    await started.mark('TST-1:rd_fake:promote');
    const commands = [];
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request: server.request,
      ledger: started,
      runCommand: async (command) => {
        commands.push(command);
        return { ok: true, log_tail: 'exit_0' };
      },
    });
    await runner.poll('42');
    await runner.poll('42');
    assert.deepEqual(commands, ['fake smoke']);
    assert.deepEqual(
      server.calls
        .filter((call) => call.path === '/agent/promote-result')
        .map((call) => call.body.step),
      ['smoke'],
    );
  });

  it('leaves missing commands idle, so the default cannot deploy', async () => {
    const server = fakeServer({ state: 'running', promote_command: null, smoke_command: null });
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request: server.request,
      ledger: ledger(),
      runCommand: () => {
        throw new Error('must stay idle');
      },
    });
    await runner.poll('42');
    assert.equal(server.calls.filter((call) => call.path === '/agent/promote-result').length, 0);
  });

  it('turns a bounded command timeout into one failure receipt', async () => {
    const server = fakeServer();
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request: server.request,
      ledger: ledger(),
      commandTimeoutMs: 10,
      runCommand: (_command, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true }),
        ),
    });
    await runner.poll('42');
    const receipt = server.calls.find((call) => call.path === '/agent/promote-result').body;
    assert.equal(receipt.ok, false);
    assert.equal(receipt.step, 'promote');
    assert.equal(receipt.log_tail, 'timeout');
  });
});
