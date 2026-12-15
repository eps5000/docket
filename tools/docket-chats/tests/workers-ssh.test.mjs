import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { askpass, createLink, createSshAdapter } from '../lib/workers/ssh.mjs';

const require = createRequire(import.meta.url);
const wrapperFile = resolve('tools/docket-chats/lib/workers/remote-agent.cjs');
const temporary = async (t, name) => {
  const folder = await mkdtemp(join(tmpdir(), name));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
};
const SECOND = 1000;
const PONG = '{"docket_link":"pong"}\n';
const EXITED = '{"docket_link":"exited"}\n';
const settle = () => new Promise((done) => setImmediate(() => setImmediate(done)));

/** A link with its real limits over a made-up SSH process, and the clock in the test's hand. */
function linked(t, { open = true } = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const ssh = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
  });
  const events = [];
  const link = createLink({ launchId: 'l1', onLink: (event) => events.push(event) });
  const wired = link.wire(ssh);
  if (open) link.open();
  let toAgent = '';
  let toRunner = '';
  ssh.stdin.on('data', (chunk) => (toAgent += chunk));
  wired.stdout.on('data', (chunk) => (toRunner += chunk));
  return {
    ssh,
    link,
    wired,
    pings: () => toAgent.split('\n').length - 1,
    output: () => toRunner,
    states: () => events.map((event) => (assert.equal(event.launch_id, 'l1'), event.state)),
    async hear(text) {
      ssh.stdout.write(text);
      await settle();
    },
    async pass(seconds) {
      for (let i = 0; i < seconds; i++) t.mock.timers.tick(SECOND);
      await settle();
    },
  };
}

test('the runner asks every 10 seconds and reports a lost link once, after 30 without an answer', async (t) => {
  const x = linked(t);
  for (let i = 1; i <= 12; i++) {
    await x.hear(PONG);
    await x.pass(10);
    assert.equal(x.pings(), i + 1);
  }
  assert.deepEqual(x.states(), Array(12).fill('heard'));
  await x.hear(PONG);
  await x.pass(29);
  assert.equal(x.states().at(-1), 'heard');
  await x.pass(1);
  assert.equal(x.states().at(-1), 'link_lost');
  const asked = x.pings();
  await x.pass(120);
  await x.hear(PONG + EXITED);
  x.ssh.emit('close', 255);
  assert.equal(x.pings(), asked, 'no more questions, so the box stops its agent');
  assert.equal(x.states().filter((state) => state !== 'heard').length, 1);
});

test('an answer that waited while this PC was asleep is a lost link', async (t) => {
  const x = linked(t);
  t.mock.timers.setTime(45 * SECOND);
  await x.hear(PONG);
  assert.deepEqual(x.states(), ['link_lost']);
});

test('the runner goes on asking when the clock of this PC is set back', async (t) => {
  let monotonic = 0;
  t.mock.method(performance, 'now', () => monotonic);
  const x = linked(t);
  await x.hear(PONG);
  t.mock.method(Date, 'now', () => -300 * SECOND);
  monotonic = 10 * SECOND;
  await x.pass(1);
  assert.equal(x.pings(), 2);
  monotonic = 30 * SECOND;
  await x.pass(1);
  assert.equal(x.states().at(-1), 'link_lost');
});

test('only the wrapper says that the agent ended; the end of SSH is a lost link', async (t) => {
  for (const [said, expected] of [
    [EXITED, 'ended'],
    ['{"jsonrpc":"2.0","id":1}\n', 'link_lost'],
  ]) {
    const x = linked(t);
    await x.hear(said);
    x.ssh.emit('close', 0);
    assert.deepEqual(x.states(), [expected]);
    t.mock.timers.reset();
  }
  const closed = linked(t);
  closed.wired.stop();
  closed.ssh.emit('close', null);
  assert.deepEqual(closed.states(), [], 'the runner ended it itself');
});

test('the agent gets whole lines, and nothing is reported before the launch has answered', async (t) => {
  const x = linked(t, { open: false });
  const message = '{"text":"ü{\\"docket_link\\":"}\n';
  const bytes = Buffer.from(message + PONG + message);
  for (const byte of bytes) x.ssh.stdout.write(Buffer.from([byte]));
  await settle();
  assert.equal(x.output(), message + message);
  assert.deepEqual(x.states(), []);
  x.link.open();
  assert.deepEqual(x.states(), ['heard']);
});

test(
  'the wrapper stops an agent whose output nobody reads, and passes no link line of the agent',
  { skip: process.platform !== 'linux' && 'needs /proc' },
  async (t) => {
    const folder = await temporary(t, 'docket-wrapper-');
    const flood = `process.stdout.write('{"docket_link":"exited"}\\n');
      setInterval(() => process.stdout.write('x'.repeat(65535) + '\\n'), 1)`;
    const spec = { command: process.execPath, args: ['-e', flood], cwd: folder, watchdog_ms: 1500 };
    await writeFile(join(folder, 'agent.json'), JSON.stringify(spec));
    const wrapper = spawn(process.execPath, [wrapperFile, join(folder, 'agent.json')], {
      env: { ...process.env, DOCKET_LAUNCH_ID: folder },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    t.after(() => wrapper.kill('SIGKILL'));
    const [first] = await once(wrapper.stdout, 'data');
    wrapper.stdout.pause();
    assert.equal(first.toString('latin1', 0, 1), 'x');
    const [code] = await once(wrapper, 'exit', { signal: AbortSignal.timeout(10_000) });
    assert.equal(code, 1, 'it ended by itself');
    assert.equal((await readdir(join(folder, 'launches'))).length, 1);
  },
);

test(
  'a question that waited while the box was suspended does not keep the agent',
  { skip: process.platform !== 'linux' && 'needs /proc' },
  async (t) => {
    const folder = await temporary(t, 'docket-late-ping-');
    const spec = { command: 'sleep', args: ['600'], cwd: folder };
    await writeFile(join(folder, 'agent.json'), JSON.stringify(spec));
    await writeFile(join(folder, 'passed'), '0');
    // Nothing but the question itself can find out here that the time is over.
    const clock = `const now = Date.now, read = () => require('fs').readFileSync('${folder}/passed');
      Date.now = () => now() + 1000 * read(); globalThis.setInterval = () => {};`;
    await writeFile(join(folder, 'clock.cjs'), clock);
    const args = ['-r', join(folder, 'clock.cjs'), wrapperFile, join(folder, 'agent.json')];
    const wrapper = spawn(process.execPath, args, {
      env: { ...process.env, DOCKET_LAUNCH_ID: folder },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    t.after(() => wrapper.kill('SIGKILL'));
    let said = '';
    wrapper.stdout.on('data', (chunk) => (said += chunk));
    wrapper.stdin.write('{"docket_link":"ping"}\n');
    await once(wrapper.stdout, 'data');
    await writeFile(join(folder, 'passed'), '91');
    wrapper.stdin.write('{"docket_link":"ping"}\n');
    await once(wrapper, 'exit', { signal: AbortSignal.timeout(10_000) });
    assert.equal(said.split(PONG).length, 2, 'the late question got no answer');
  },
);

test('the box takes the credential of an open launch only, and never under an older tag', async (t) => {
  const { putCopies, copiesOf, finishLaunch } = require(wrapperFile);
  const folder = await temporary(t, 'docket-copies-');
  const address = { proxyPort: 1, proxyKey: 'a'.repeat(64) };
  await writeFile(join(folder, 'bridge.json'), JSON.stringify(address));
  await writeFile(join(folder, 'box.json'), JSON.stringify({ generation: 1 }));
  const files = { 'run_x.json': { run_id: 'run_x', token: 'made-up' } };
  putCopies({ folder, launchId: 'first', files });
  const remove = fs.rmSync;
  t.mock.method(fs, 'rmSync', (path, options) => {
    if (path.endsWith('resume')) throw new Error('The box stopped here');
    remove(path, options);
  });
  assert.throws(() => putCopies({ folder, launchId: 'second', files }), /stopped here/);
  assert.deepEqual(copiesOf({ folder, launchId: 'first' }), { tagged: false });
  fs.rmSync.mock.restore();
  // Closing comes first in finishLaunch; without /proc it goes no further.
  await finishLaunch({ folder, launchId: 'third', generation: 1 }).catch(() => {});
  assert.throws(() => putCopies({ folder, launchId: 'third', files }), /closed/);
});

// A stand-in for ssh that runs the remote command here. Who keeps its output open, and until when.
const HOLDERS = {
  'the last output comes after ssh ended': ['out=$(sh -c "$c"); (sleep 0.3; echo "$out") &', true],
  'a shared connection on this side stays open': ['sh -c "$c"; sleep 20 &', true],
  'a program on the machine keeps the session open': ['sh -c "$c"; sleep 20', true],
  'half an answer': ['echo "\\"done\\""', false],
  'half an answer that stays open': ['printf "\\"do"; sleep 20 &', false],
  'ssh fails and something stays open': ['sleep 20 & exit 255', false],
  'no answer': ['sleep 20 & sleep 20', false],
};
test(
  'an answer over SSH counts when it is complete, and a call always ends',
  { skip: process.platform === 'win32' && 'the stand-in for ssh is a shell script' },
  async (t) => {
    const root = await temporary(t, 'docket-fake-ssh-');
    const path = process.env.PATH;
    process.env.PATH = `${root}${delimiter}${path}`;
    t.after(() => (process.env.PATH = path));
    const dispatch = { id: 'dp_fake' };
    const machine = { kind: 'box', config: { target: 'fake', work_dir: root } };
    const folder = join(root, '.docket-runner', dispatch.id);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'box.json'), JSON.stringify({ generation: 3 }));
    const adapter = createSshAdapter({ home: root, commandTimeoutMs: 3000 });
    t.after(() => adapter.close());
    for (const [name, [script, answered]] of Object.entries(HOLDERS)) {
      await writeFile(join(root, 'ssh'), `#!/bin/sh\nfor c; do :; done\n${script}\n`);
      await chmod(join(root, 'ssh'), 0o755);
      const began = performance.now();
      const { result } = await adapter.markBox({ dispatch, machine, generation: 3 });
      assert.equal(result, answered ? 'done' : 'unclear', name);
      assert.ok(performance.now() - began < (name === 'no answer' ? 5000 : 2900), name);
    }
  },
);

test("DKT-451: the agent gets the launch's secrets, and the machine's CODEX_CONFIG under the runner's", () => {
  const { agentEnv } = require(wrapperFile);
  const machine = {
    HOME: '/home/worker',
    CODEX_CONFIG: JSON.stringify({
      model: 'theirs',
      mcp_servers: { mine: { url: 'http://mine' }, docket: { command: 'theirs' } },
    }),
  };
  const ours = { mcp_servers: { docket: { enabled: false, url: 'http://127.0.0.1:9/mcp' } } };
  const spec = {
    env: { CODEX_CONFIG: JSON.stringify(ours), A: '1' },
    merge_env: { CODEX_CONFIG: ['mcp_servers.docket'] },
  };
  const secrets = { GH_TOKEN: 'made-up', CODEX_HOME: '/p/sign-in/codex' };
  const env = agentEnv(machine, spec, secrets);
  // Theirs stays, ours wins, and the docket entry is ours alone: two transports would refuse it.
  assert.deepEqual(JSON.parse(env.CODEX_CONFIG), {
    model: 'theirs',
    mcp_servers: { mine: { url: 'http://mine' }, docket: ours.mcp_servers.docket },
  });
  assert.deepEqual(
    [env.HOME, env.A, env.GH_TOKEN, env.CODEX_HOME],
    ['/home/worker', '1', 'made-up', '/p/sign-in/codex'],
  );
  // A machine value that can't be read is left out; without merge_env, ours replaces it as before.
  assert.deepEqual(JSON.parse(agentEnv({ CODEX_CONFIG: '{' }, spec).CODEX_CONFIG), ours);
  assert.deepEqual(JSON.parse(agentEnv(machine, { env: spec.env }).CODEX_CONFIG), ours);
  // A docket entry the machine writes as dotted keys goes too, as on this PC.
  const dotted = {
    CODEX_CONFIG: JSON.stringify({
      'mcp_servers.docket.command': 'theirs',
      mcp_servers: { 'docket.command': 'theirs', mine: { url: 'http://mine' } },
    }),
  };
  assert.deepEqual(JSON.parse(agentEnv(dotted, spec).CODEX_CONFIG), {
    mcp_servers: { mine: { url: 'http://mine' }, docket: ours.mcp_servers.docket },
  });
});

test("DKT-451: the agent takes only its own launch's secrets, never an older launch's", async (t) => {
  const { launchSecrets } = require(wrapperFile);
  const folder = await mkdtemp(join(tmpdir(), 'dkt451-secrets-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'secrets.json');
  await writeFile(file, JSON.stringify({ launch_id: 'ssh_new', env: { GH_TOKEN: 'made-up' } }));
  assert.deepEqual(launchSecrets(file, 'ssh_new'), { GH_TOKEN: 'made-up' });
  // A wipe that failed leaves the file of a launch before: it is not this launch's.
  assert.deepEqual(launchSecrets(file, 'ssh_later'), {});
  await writeFile(file, JSON.stringify({ env: { GH_TOKEN: 'made-up' } }));
  assert.deepEqual(launchSecrets(file, 'ssh_new'), {});
  assert.deepEqual(launchSecrets(join(folder, 'none.json'), 'ssh_new'), {});
});

test('DKT-451: the askpass answers the whole prompts of the token host, and nothing else', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'dkt451-askpass-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'askpass'), askpass('https://github.com'));
  const env = { ...process.env, DOCKET_GIT_PASSWORD: 'made-up-token' };
  const ask = (prompt) => {
    const { status, stdout } = spawnSync('sh', [join(folder, 'askpass'), prompt], { env });
    return [status, String(stdout)];
  };
  assert.deepEqual(ask("Username for 'https://github.com': "), [0, 'x-access-token\n']);
  assert.deepEqual(ask("Password for 'https://x-access-token@github.com': "), [
    0,
    'made-up-token\n',
  ]);
  // A newer Git shows the user name decoded: this one copies the token host's prompt.
  for (const prompt of [
    "Password for 'https://x-access-token@github.com'@evil.example': ",
    "Username for 'https://github.com.evil.example': ",
    "Password for 'https://other@github.com': ",
  ])
    assert.deepEqual(ask(prompt), [1, ''], prompt);
});
