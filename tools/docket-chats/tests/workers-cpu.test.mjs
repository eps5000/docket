import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const wrapper = readFileSync(new URL('../lib/workers/remote-agent.cjs', import.meta.url), 'utf8');

// Send the standalone wrapper just as SSH does. Keep its control pipe open until exit.
function probe(cpus) {
  const agent = `
    const fs = require('node:fs');
    const count = () => fs.readFileSync('/proc/self/status','utf8').match(/^Cpus_allowed_list:.*$/m)[0];
    console.log(JSON.stringify([count(), require('node:child_process').execFileSync(
      'node', ['-e', 'console.log((' + count + ')())'], {encoding:'utf8'}).trim()]));
  `;
  const bootstrap = `
    const fs = require('node:fs');
    fs.writeFileSync('/tmp/remote.cjs', fs.readFileSync(0));
    fs.writeFileSync('/tmp/spec', JSON.stringify({command:'node', args:['-e', ${JSON.stringify(agent)}]}));
    const child = require('node:child_process').spawn('node',['/tmp/remote.cjs','/tmp/spec'],
      {stdio:['pipe','inherit','inherit'], env:{...process.env, DOCKET_LAUNCH_ID:'cpu-probe'}});
    child.on('exit', code => process.exit(code ?? 1));
  `;
  const args = [
    'run',
    '--rm',
    '-i',
    ...(cpus ? ['--cpus', String(cpus)] : []),
    'node:22-bookworm-slim',
    'node',
    '-e',
    bootstrap,
  ];
  const [parent, child] = JSON.parse(
    execFileSync('docker', args, { input: wrapper, timeout: 120000 }).toString().split('\n')[0],
  );
  assert.equal(child, parent);
  return parent
    .split(':')[1]
    .trim()
    .split(',')
    .reduce((total, range) => {
      const [first, last = first] = range.split('-').map(Number);
      return total + last - first + 1;
    }, 0);
}

test(
  'remote agent and child inherit the two CPU quota on a larger host',
  { skip: process.platform !== 'linux' },
  () => {
    const visible = probe();
    assert.ok(visible > 2);
    assert.equal(probe(visible), visible);
    assert.equal(probe(2), 2);
  },
);
