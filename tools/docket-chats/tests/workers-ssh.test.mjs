import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { createLink } from '../lib/workers/ssh.mjs';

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
    const folder = await mkdtemp(join(tmpdir(), 'docket-wrapper-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const flood = `process.stdout.write('{"docket_link":"exited"}\\n');
      setInterval(() => process.stdout.write('x'.repeat(65535) + '\\n'), 1)`;
    const spec = { command: process.execPath, args: ['-e', flood], cwd: folder, watchdog_ms: 1500 };
    await writeFile(join(folder, 'agent.json'), JSON.stringify(spec));
    const wrapper = spawn(
      process.execPath,
      [resolve('tools/docket-chats/lib/workers/remote-agent.cjs'), join(folder, 'agent.json')],
      { env: { ...process.env, DOCKET_LAUNCH_ID: folder }, stdio: ['pipe', 'pipe', 'inherit'] },
    );
    t.after(() => wrapper.kill('SIGKILL'));
    const [first] = await once(wrapper.stdout, 'data');
    wrapper.stdout.pause();
    assert.equal(first.toString('latin1', 0, 1), 'x');
    const late = setTimeout(() => wrapper.kill('SIGKILL'), 10_000);
    const [code, signal] = await once(wrapper, 'exit');
    clearTimeout(late);
    assert.deepEqual([code, signal], [1, null], 'it ended by itself');
    assert.equal((await readdir(join(folder, 'launches'))).length, 1);
  },
);
