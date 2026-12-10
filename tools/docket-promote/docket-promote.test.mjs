import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPromoteRunner, fileLedger, runShell } from './docket-promote.mjs';

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
};

async function waitForFile(path) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (Date.now() > deadline) throw new Error('Fake process did not start.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

function fakeServer(
  config = { state: 'running', promote_command: 'fake promote', smoke_command: 'fake smoke' },
) {
  const calls = [];
  let currentState = config.state;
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
        events: [{ cursor: '43', item_id: 'TST-1', type: 'epic.release_accepted' }],
      });
    if (parsed.pathname === '/agent/promote-config')
      return Response.json({
        epic: 'TST-1',
        accept_decision_id: 'rd_fake',
        accepted_commit: ACCEPTED,
        ...config,
        state: currentState,
      });
    if (parsed.pathname === '/agent/promote-result') {
      currentState = !JSON.parse(init.body).ok
        ? 'failed'
        : JSON.parse(init.body).step === 'promote'
          ? 'promoted'
          : 'passed';
      return Response.json({ state: currentState });
    }
    throw new Error('unexpected route');
  };
  return {
    calls,
    request,
    get state() {
      return currentState;
    },
  };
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

it('maps a fake promote exit to a bounded recovery category', async () => {
  const result = await runShell(
    'node -e "process.exit(24)"',
    new AbortController().signal,
    process.cwd(),
    {},
    'promote',
  );
  assert.deepEqual(result, { ok: false, log_tail: 'promote_rollback_failed_inspect_log' });
});

const ACCEPTED = 'a'.repeat(40);

it('passes the exact accepted commit to both commands as environment data', async () => {
  const server = fakeServer({
    state: 'running',
    promote_command: 'fake promote',
    smoke_command: 'fake smoke',
    accepted_commit: ACCEPTED,
  });
  const calls = [];
  const runner = createPromoteRunner({
    baseUrl: 'http://127.0.0.1:1',
    capability: 'fake-capability',
    request: server.request,
    ledger: ledger(),
    runCommand: async (command, _signal, _cwd, env) => {
      calls.push({ command, sha: env?.DOCKET_PROMOTE_ACCEPTED_SHA });
      return { ok: true, log_tail: 'exit_0' };
    },
  });
  await runner.poll('42');
  assert.deepEqual(calls, [
    { command: 'fake promote', sha: ACCEPTED },
    { command: 'fake smoke', sha: ACCEPTED },
  ]);
});

describe('host promotion runner, with fake commands only', () => {
  it('stops a fake child and grandchild before reporting a timeout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'docket-promote-tree-'));
    const script = join(dir, 'fake-command.mjs');
    const pidFile = join(dir, 'pids.json');
    await writeFile(
      script,
      `import { spawn } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\nconst child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\nwriteFileSync(process.argv[2], JSON.stringify({ parent: process.pid, grandchild: child.pid }));\nsetInterval(() => {}, 1000);\n`,
    );
    const controller = new AbortController();
    let pids;
    try {
      const running = runShell(
        `"${process.execPath}" "${script}" "${pidFile}"`,
        controller.signal,
        dir,
      );
      pids = await waitForFile(pidFile);
      assert.equal(alive(pids.parent), true);
      assert.equal(alive(pids.grandchild), true);
      controller.abort();
      const result = await running;
      assert.deepEqual(result, { ok: false, log_tail: 'timeout' });
      assert.equal(alive(pids.parent), false);
      assert.equal(alive(pids.grandchild), false);
    } finally {
      controller.abort();
      for (const pid of [pids?.parent, pids?.grandchild])
        if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });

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
    assert.match(
      server.calls.find((call) => call.path === '/agent/promote-config').search,
      /event_cursor=43/,
    );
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

  it('never executes commands for a stale owner acceptance', async () => {
    const server = fakeServer({ state: 'stale', promote_command: null, smoke_command: null });
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request: server.request,
      ledger: ledger(),
      runCommand: () => {
        throw new Error('stale decision must remain idle');
      },
    });
    await runner.poll('42');
    assert.equal(server.calls.filter((call) => call.path === '/agent/promote-result').length, 0);
  });

  it('rechecks acceptance immediately before dispatching a command', async () => {
    const server = fakeServer();
    let configReads = 0;
    const request = async (url, init) => {
      if (new URL(url).pathname === '/agent/promote-config' && ++configReads === 2)
        return Response.json({
          epic: 'TST-1',
          accept_decision_id: 'rd_fake',
          state: 'stale',
          promote_command: null,
          smoke_command: null,
        });
      return server.request(url, init);
    };
    const commands = [];
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request,
      ledger: ledger(),
      runCommand: async (command) => {
        commands.push(command);
        return { ok: true, log_tail: 'exit_0' };
      },
    });
    await runner.poll('42');
    assert.equal(configReads, 2);
    assert.deepEqual(commands, []);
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
        // Simulates the deploy engine hanging during the swap. The runner cannot infer rollback.
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true }),
        ),
    });
    await runner.poll('42');
    const receipt = server.calls.find((call) => call.path === '/agent/promote-result').body;
    assert.equal(receipt.ok, false);
    assert.equal(receipt.step, 'promote');
    assert.equal(receipt.log_tail, 'promote_timeout_inspect');
    assert.equal(server.calls.filter((call) => call.path === '/agent/promote-result').length, 1);
  });

  it('fails a null accepted packet commit before running either command', async () => {
    const server = fakeServer({
      state: 'running',
      code_release: true,
      promote_command: 'fake promote',
      smoke_command: 'fake smoke',
      accepted_commit: null,
    });
    const commands = [];
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request: server.request,
      ledger: ledger(),
      runCommand: async (command) => {
        commands.push(command);
        return { ok: true };
      },
    });
    await runner.poll('42');
    assert.equal(server.state, 'failed');
    assert.deepEqual(commands, []);
    const receipt = server.calls.find((call) => call.path === '/agent/promote-result').body;
    assert.equal(receipt.ok, false);
    assert.equal(receipt.log_tail, 'invalid_accepted_commit');
  });

  it('passes a document-only acceptance without deploy and invokes only smoke', async () => {
    const server = fakeServer({
      state: 'running',
      code_release: false,
      accepted_commit: null,
      promote_command: 'fake promote',
      smoke_command: 'fake smoke',
    });
    const commands = [];
    const runner = createPromoteRunner({
      baseUrl: 'http://127.0.0.1:1',
      capability: 'fake-capability',
      request: server.request,
      ledger: ledger(),
      runCommand: async (command, _signal, _cwd, env) => {
        commands.push({
          command,
          codeRelease: env.DOCKET_PROMOTE_CODE_RELEASE,
          sha: env.DOCKET_PROMOTE_ACCEPTED_SHA,
        });
        return { ok: true, log_tail: 'exit_0' };
      },
    });
    await runner.poll('42');
    assert.equal(server.state, 'passed');
    assert.deepEqual(commands, [{ command: 'fake smoke', codeRelease: 'false', sha: '' }]);
    assert.deepEqual(
      server.calls.filter((call) => call.path === '/agent/promote-result').map((call) => call.body),
      [
        {
          epic: 'TST-1',
          accept_decision_id: 'rd_fake',
          step: 'promote',
          ok: true,
          log_tail: 'no_code_release',
        },
        {
          epic: 'TST-1',
          accept_decision_id: 'rd_fake',
          step: 'smoke',
          ok: true,
          log_tail: 'exit_0',
        },
      ],
    );
  });
});
