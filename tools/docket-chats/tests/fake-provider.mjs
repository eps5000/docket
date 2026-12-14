// A cloud box provider that does what plan.json says. Same behaviour on Windows and Linux.
// Usage: node fake-provider.mjs <folder> <command> [name]
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, command, ...rest] = process.argv.slice(2);
const note = (file, line) => appendFileSync(join(folder, file), `${line}\n`);
const stay = () => setInterval(() => {}, 1000);

if (command === 'child') {
  // rest: how many more generations to start, each holding or leaving the output.
  note('pids', process.pid);
  if (Number(rest[0]) > 0) {
    const options =
      rest[1] === 'apart' ? { stdio: 'ignore', detached: true } : { stdio: 'inherit' };
    spawn(process.execPath, [process.argv[1], folder, 'child', Number(rest[0]) - 1], options);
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
  if (plan.children) {
    const child = spawn(
      process.execPath,
      [process.argv[1], folder, 'child', plan.children - 1, plan.apart ? 'apart' : 'held'],
      // On Windows, Node ends its own children with itself; other programs, like a real CLI, don't.
      { stdio: 'inherit', detached: process.platform === 'win32' },
    );
    child.unref();
    const started = () => {
      try {
        return readFileSync(join(folder, 'pids'), 'utf8').trim().split('\n').length;
      } catch {
        return 0;
      }
    };
    while (started() < plan.children) await new Promise((done) => setTimeout(done, 20));
  }
  if (plan.then === 'hang') {
    note('pids', process.pid);
    note('ready', 'yes');
    stay();
  } else if (plan.then === 'die') process.kill(process.pid, 'SIGKILL');
  else process.exit(plan.exit ?? 0);
}
