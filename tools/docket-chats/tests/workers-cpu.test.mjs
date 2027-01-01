import remote from '../lib/workers/remote-agent.cjs';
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
    assert.ok(visible >= 2);
    assert.equal(probe(visible), visible);
    assert.equal(probe(2), 2);
    if (visible === 2) assert.equal(probe(1), 1);
  },
);

test('unlimited and nonbinding quotas preserve the original launch, even in a sparse cpuset', () => {
  const spec = { command: 'agent', args: ['one argument'] };
  for (const limit of ['', 'max 100000', '300000 100000', '400000 100000']) {
    const read = (file) =>
      file === '/proc/self/status'
        ? 'Cpus_allowed_list: 2,5-6'
        : file.endsWith('cpu.max')
          ? limit
          : '';
    assert.equal(remote.agentCommand(spec, read), spec);
  }
});

test('v1 fractional CPU quota rounds up within the inherited affinity', () => {
  const files = {
    '/sys/fs/cgroup/cpu/cpu.cfs_quota_us': '150000',
    '/sys/fs/cgroup/cpu/cpu.cfs_period_us': '100000',
    '/proc/self/status': 'Cpus_allowed_list: 2,5-6',
  };
  assert.deepEqual(
    remote.agentCommand({ command: 'agent', args: ['one argument'] }, (file) => files[file] ?? ''),
    {
      command: 'taskset',
      args: ['-c', '2,5', 'agent', 'one argument'],
    },
  );
});
