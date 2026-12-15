// A cloud provider that keeps its boxes as files in <folder>/boxes. No test uses a real one.
// plan.json changes a command: { made, exit, err, wait } (wait: until the file "go" is there).
// Usage: node fake-cloud.mjs <folder> <command> [name]
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const [folder, command, name] = process.argv.slice(2);
const boxes = join(folder, 'boxes');
mkdirSync(boxes, { recursive: true });
appendFileSync(join(folder, 'calls'), `${command}${name ? ` ${name}` : ''}\n`);
const file = join(folder, 'plan.json');
const plan = (existsSync(file) && JSON.parse(readFileSync(file, 'utf8'))[command]) || {};

if (command === 'create' && plan.made !== false) writeFileSync(join(boxes, name), '');
while (plan.wait && !existsSync(join(folder, 'go')))
  await new Promise((done) => setTimeout(done, 20));
if (command === 'delete' && !plan.exit) rmSync(join(boxes, name), { force: true });
if (command === 'list')
  process.stdout.write(JSON.stringify(readdirSync(boxes).map((one) => ({ name: one }))));
if (plan.err) process.stderr.write(plan.err);
process.exitCode = plan.exit ?? 0;
