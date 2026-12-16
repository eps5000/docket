// A cloud box provider that does what plan.json says. Same behaviour on Windows and Linux.
// Usage: node fake-provider.mjs <folder> <command> [name]
// Every spawn sets windowsHide: a detached process has no console on Windows, so a console
// program it starts would open a visible window that takes the focus (DKT-782).
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, command, ...rest] = process.argv.slice(2);
const note = (file, line) => appendFileSync(join(folder, file), `${line}\n`);
const stay = () => setInterval(() => {}, 1000);

if (command === 'lost') {
  // Starts a child that holds the output, then ends, so that nothing names the child's origin.
  const child = spawn(process.execPath, [process.argv[1], folder, 'child', '0'], {
    stdio: 'inherit',
    detached: true,
    windowsHide: true,
  });
  child.unref();
} else if (command === 'child') {
  // rest: how many more generations to start, each holding or leaving the output.
  note('pids', process.pid);
  if (Number(rest[0]) > 0) {
    const apart = rest[1] === 'apart';
    spawn(process.execPath, [process.argv[1], folder, 'child', Number(rest[0]) - 1], {
      stdio: apart ? 'ignore' : 'inherit',
      detached: apart,
      windowsHide: true,
    });
  }
  stay();
} else {
  note('calls', JSON.stringify([command, ...rest]));
  const plan = JSON.parse(readFileSync(join(folder, 'plan.json'), 'utf8'));
  const say = (stream, text) => new Promise((done) => stream.write(text, done));
  if (plan.out) await say(process.stdout, plan.out);
  if (plan.base64) await say(process.stdout, Buffer.from(plan.base64, 'base64'));
  if (plan.err) await say(process.stderr, plan.err);
  if (plan.flood) await say(process[plan.flood], 'x'.repeat(2 * 1024 * 1024));
  const started = () => {
    try {
      return readFileSync(join(folder, 'pids'), 'utf8').trim().split('\n').length;
    } catch {
      return 0;
    }
  };
  if (plan.lost) {
    const between = spawn(process.execPath, [process.argv[1], folder, 'lost'], {
      stdio: 'inherit',
      windowsHide: true,
    });
    await new Promise((done) => between.on('exit', done));
    while (!started()) await new Promise((done) => setTimeout(done, 20));
  }
  if (plan.children) {
    const child = spawn(
      process.execPath,
      [process.argv[1], folder, 'child', plan.children - 1, plan.apart ? 'apart' : 'held'],
      // On Windows, Node ends its own children with itself; other programs, like a real CLI, don't.
      { stdio: 'inherit', detached: process.platform === 'win32', windowsHide: true },
    );
    child.unref();
    while (started() < plan.children) await new Promise((done) => setTimeout(done, 20));
  }
  if (plan.then === 'hang') {
    note('pids', process.pid);
    note('ready', 'yes');
    stay();
  } else if (plan.then === 'die') process.kill(process.pid, 'SIGKILL');
  else process.exit(plan.exit ?? 0);
}
