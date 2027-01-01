import { channel } from 'node:diagnostics_channel';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ChildProcess, execFile, spawn } from 'node:child_process';
import { inspect, promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import { createSshAdapter } from '../lib/workers/ssh.mjs';
import { readPresets } from '../lib/agent-checks.mjs';
import { bridgeServerForAgent } from '../lib/bridge.mjs';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { docketLink } from '../lib/workers/box-loop.mjs';
import { fakeDaytona } from './fake-daytona.mjs';
import { saveProviderKey } from '../lib/workers/credentials.mjs';
import { boxName, createBoxCommands } from '../lib/workers/boxes.mjs';

const exec = promisify(execFile);
const fixture = resolve('tools/docket-chats/tests/fixtures/sshd');
const repo = resolve('.');

/** The Docket client that the runner installs, as the server generates it. */
async function installClient(root) {
  const source = await readFile(resolve('server/src/domain/mcp-client-script.ts'), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext },
  }).outputText;
  const generated = await import(
    `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
  );
  const bridgePath = join(root, 'bridge.cjs');
  await writeFile(bridgePath, generated.mcpClientScript());
  return bridgePath;
}

const hostOf = (user) => (user === 'root' ? 'docket-test' : 'docket-worker');

async function sshd(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'docket-ssh-test-'));
  const name = `docket-ssh-test-${randomUUID().slice(0, 8)}`;
  const image = `${name}:test`;
  const key = join(root, 'key');
  await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  const publicKey = (await readFile(key + '.pub', 'utf8')).trim();
  await exec('docker', ['build', '-q', '-t', image, fixture], { timeout: 180_000 });
  let started = false;
  t.after(async () => {
    if (started) await exec('docker', ['rm', '-f', name], { timeout: 20_000 }).catch(() => {});
    if (process.getuid) {
      await exec(
        'docker',
        [
          'run',
          '--rm',
          '--mount',
          `type=bind,source=${root},target=/workspace`,
          '--entrypoint',
          'chown',
          image,
          '-R',
          `${process.getuid()}:${process.getgid()}`,
          '/workspace',
        ],
        { timeout: 30_000 },
      );
    }
    await exec('docker', ['image', 'rm', image], { timeout: 20_000 }).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await exec('docker', [
    'run',
    '-d',
    '--name',
    name,
    '--mount',
    `type=bind,source=${root},target=/workspace`,
    '--mount',
    `type=bind,source=${repo},target=/repo,readonly`,
    '-e',
    `AUTHORIZED_KEY=${publicKey}`,
    '-e',
    `GATEWAY_PORTS=${options.gatewayPorts ? 'yes' : 'no'}`,
    '-e',
    `ALLOW_FORWARDING=${options.noForward ? 'no' : 'remote'}`,
    '-p',
    '127.0.0.1::22',
    image,
  ]);
  started = true;
  const published = (await exec('docker', ['port', name, '22/tcp'])).stdout.trim();
  const port = Number(published.match(/:(\d+)$/)?.[1]);
  assert.ok(port > 0);
  const config = join(root, 'ssh-config');
  await writeFile(
    config,
    ['root', 'worker']
      .map(
        (user) =>
          `Host ${hostOf(user)}\n  HostName 127.0.0.1\n  Port ${port}\n  User ${user}\n  IdentityFile ${key.replace(/\\/g, '/')}\n  StrictHostKeyChecking no\n  UserKnownHostsFile ${join(root, 'known-hosts').replace(/\\/g, '/')}\n  BatchMode yes\n`,
      )
      .join(''),
  );
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await exec('ssh', ['-F', config, '-T', 'docket-test', 'node', '--version'], {
        timeout: 2000,
      });
      return { root, name, config };
    } catch {
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  throw new Error('Disposable SSH machine did not start');
}

test('SSH machine reports Node, git and ACP readiness, starts a worker at latest main, and loses life when unreachable', async (t) => {
  const host = await sshd(t);
  const origin = join(host.root, 'origin.git');
  const checkout = join(host.root, 'checkout');
  await exec('git', ['init', '--bare', origin]);
  await exec('git', ['init', '-b', 'main', checkout]);
  await exec('git', ['-C', checkout, 'config', 'user.name', 'SSH Test']);
  await exec('git', ['-C', checkout, 'config', 'user.email', 'ssh@example.invalid']);
  await exec('git', ['-C', checkout, 'remote', 'add', 'origin', origin]);
  await writeFile(join(checkout, 'marker.txt'), 'latest main');
  await exec('git', ['-C', checkout, 'add', '.']);
  await exec('git', ['-C', checkout, 'commit', '-m', 'latest']);
  await exec('git', ['-C', checkout, 'push', '-u', 'origin', 'main']);
  await exec('git', ['-C', checkout, 'switch', '-c', 'prefix/eps5000/dkt-448-ssh-gateway']);
  await writeFile(join(checkout, 'marker.txt'), 'wrong suffix branch');
  await exec('git', ['-C', checkout, 'add', '.']);
  await exec('git', ['-C', checkout, 'commit', '-m', 'suffix']);
  await exec('git', ['-C', checkout, 'push', 'origin', 'prefix/eps5000/dkt-448-ssh-gateway']);
  await exec('git', ['-C', checkout, 'switch', 'main']);
  await exec('ssh', [
    '-F',
    host.config,
    '-T',
    'docket-test',
    'git',
    '--git-dir',
    '/workspace/origin.git',
    'rev-parse',
    'refs/heads/main',
  ]);
  const machine = {
    id: 'wm_ssh',
    kind: 'ssh',
    config: { target: 'docket-test', work_dir: '/workspace/workers' },
  };
  const fakeAgent = {
    name: 'fake',
    command: 'node',
    args: ['/repo/tools/docket-chats/tests/fake-agent.mjs'],
    env: { FAKE_AGENT_EVENTS: '/workspace/agent-events.jsonl', CODEX_CONFIG: '{"pc_only":true}' },
  };
  const adapter = createSshAdapter({
    sshConfigPath: host.config,
    home: host.root,
    repository: '/workspace/missing-configured.git',
    bridgePath: join(host.root, 'bridge.cjs'),
    baseUrl: 'http://127.0.0.1:7420',
    workerBranchOwner: 'eps5000',
  });
  t.after(() => adapter.close());
  const facts = await adapter.check({ machine, agents: [fakeAgent] });
  t.diagnostic('machine check completed');
  assert.match(facts.node, /^v22\./);
  assert.match(facts.git, /^git version /);
  assert.equal(facts.agents.fake, 'ready');
  const checkEvents = (await readFile(join(host.root, 'agent-events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.equal(
    checkEvents.find((event) => event.event === 'initialize')?.codexConfigPresent,
    false,
  );
  // DKT-757: the check opens no session and sends no prompt, so it spends no tokens.
  assert.deepEqual(
    checkEvents.filter((event) => ['new', 'load', 'resume', 'prompt'].includes(event.event)),
    [],
  );
  assert.ok(Number.isInteger(facts.free_memory_mb) && facts.free_memory_mb > 0);
  assert.ok(Number.isInteger((await adapter.readMemory({ machine })).free_memory_mb));
  const broken = await adapter.check({
    machine,
    agents: [{ name: 'broken', command: 'node', args: ['/repo/no-such-agent.mjs'] }],
  });
  assert.equal(broken.agents.broken, 'unavailable');
  assert.equal(typeof broken.reasons.broken, 'string');
  assert.ok(broken.reasons.broken.length > 0 && broken.reasons.broken.length <= 200);
  // A check stopped while an agent starts (close()) still removes its probe folder there.
  const stop = new AbortController();
  const hung = { name: 'hung', command: 'node', args: ['-e', 'setInterval(() => {}, 1000)'] };
  setTimeout(() => stop.abort(), 3000);
  await adapter.check({ machine, agents: [hung], signal: stop.signal }).catch(() => {});
  const runs = 'ls -a /workspace/workers/.docket-runner 2>/dev/null; true';
  const left = await exec('ssh', ['-F', host.config, '-T', 'docket-test', runs]);
  assert.doesNotMatch(left.stdout, /dp_check_/);
  const dispatch = { id: 'dp_ssh_test', item_id: 'DKT-448', project_key: 'DKT' };
  const workspace = {
    repository: '/workspace/origin.git',
    base_ref: 'origin/main',
    branch_hint: 'eps5000/dkt-448-ssh-gateway',
  };
  const cwd = await adapter.prepare({ dispatch, workspace, machine });
  t.diagnostic('remote worktree prepared');
  assert.equal(cwd, '/workspace/workers/dp_ssh_test');
  assert.equal(
    (
      await exec('ssh', ['-F', host.config, '-T', 'docket-test', 'cat', `${cwd}/marker.txt`])
    ).stdout.trim(),
    'latest main',
  );
  const mainBefore = (
    await exec('docker', [
      'exec',
      host.name,
      'git',
      '--git-dir',
      '/workspace/origin.git',
      'rev-parse',
      'refs/heads/main',
    ])
  ).stdout.trim();
  await exec('docker', ['exec', host.name, 'git', '-C', cwd, 'config', 'push.default', 'upstream']);
  await exec('docker', ['exec', host.name, 'git', '-C', cwd, 'config', 'user.name', 'SSH Test']);
  await exec('docker', [
    'exec',
    host.name,
    'git',
    '-C',
    cwd,
    'config',
    'user.email',
    'ssh@example.invalid',
  ]);
  await exec('docker', [
    'exec',
    host.name,
    'node',
    '-e',
    "require('node:fs').writeFileSync(process.argv[1],'worker')",
    `${cwd}/worker.txt`,
  ]);
  await exec('docker', ['exec', host.name, 'git', '-C', cwd, 'add', '.']);
  await exec('docker', ['exec', host.name, 'git', '-C', cwd, 'commit', '-m', 'worker']);
  await assert.rejects(exec('docker', ['exec', host.name, 'git', '-C', cwd, 'push']));
  assert.equal(
    (
      await exec('docker', [
        'exec',
        host.name,
        'git',
        '--git-dir',
        '/workspace/origin.git',
        'rev-parse',
        'refs/heads/main',
      ])
    ).stdout.trim(),
    mainBefore,
  );
  const requested = { ...dispatch, id: 'dp_ssh_requested', requested_by: 'producer' };
  const inFolder = async (folder, ...args) =>
    (await exec('docker', ['exec', host.name, 'git', '-C', folder, ...args])).stdout.trim();
  const suffixBranch = 'prefix/' + workspace.branch_hint;
  const sha = (await exec('git', ['-C', checkout, 'rev-parse', suffixBranch])).stdout.trim();
  const prepareAt = (commit) =>
    adapter.prepare({
      dispatch: requested,
      workspace: { ...workspace, branch_hint: undefined, commit },
      machine,
    });
  await assert.rejects(prepareAt('a'.repeat(40)), {
    message: `Commit aaaaaaaaaaaa isn't on a branch of ${workspace.repository}. Push it, then ask for this worker again.`,
    refusedByGit: true,
  });
  // That try stopped between the clone and the checkout, as a killed one does. The next one goes on.
  const reviewed = await prepareAt(sha);
  assert.equal(await inFolder(reviewed, 'status', '--porcelain'), '');
  assert.equal(reviewed, '/workspace/workers/dp_ssh_requested');
  assert.equal(await inFolder(reviewed, 'rev-parse', 'HEAD'), sha);
  assert.equal(await inFolder(reviewed, 'branch', '--show-current'), '');
  const asks = [
    { kind: 'read', path: `${cwd}/marker.txt` },
    { kind: 'edit', path: `${cwd}/marker.txt` },
    { kind: 'read', path: '/workspace/elsewhere' },
  ];
  const agent = await adapter.start({
    agentConfig: {
      ...fakeAgent,
      env: { ...fakeAgent.env, FAKE_ACP_PERMISSIONS: JSON.stringify(asks) },
    },
    cwd,
    dispatch,
    workspace,
    machine,
    onUpdate: () => {},
    // The role's rule, as the runner gives it; this machine checks the paths.
    permissionPolicy: ({ toolCall }, _cwd, { pathsChecked }) =>
      pathsChecked && toolCall.kind !== 'edit',
  });
  const remoteAgent = JSON.parse(
    (
      await exec('docker', [
        'exec',
        host.name,
        'cat',
        '/workspace/workers/.docket-runner/dp_ssh_test/agent.json',
      ])
    ).stdout,
  );
  assert.equal(Object.hasOwn(remoteAgent.env, 'CODEX_CONFIG'), false);
  const session = await agent.newSession({ cwd, mcpServers: [] });
  await agent.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'test' }] });
  const answers = (await readFile(join(host.root, 'agent-events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((event) => event.event === 'permission');
  assert.deepEqual(
    answers.map(({ outcome }) => outcome.optionId),
    ['allow', 'reject', 'reject'],
  );
  assert.equal(agent.alive(), true);
  await exec('docker', ['pause', host.name]);
  try {
    for (let attempt = 0; attempt < 160 && agent.alive(); attempt++)
      await new Promise((done) => setTimeout(done, 100));
  } finally {
    await exec('docker', ['unpause', host.name]);
  }
  assert.equal(agent.alive(), false);
  await adapter.teardown({ agent, dispatch, workspace, machine, cwd, reason: 'lost' });
});

test('Codex on a fake SSH machine opens its runner bridge with the preset and retry', async (t) => {
  const host = await sshd(t);
  const origin = join(host.root, 'origin.git');
  const checkout = join(host.root, 'checkout');
  await exec('git', ['init', '--bare', origin]);
  await exec('git', ['init', '-b', 'main', checkout]);
  await exec('git', ['-C', checkout, 'config', 'user.name', 'SSH Test']);
  await exec('git', ['-C', checkout, 'config', 'user.email', 'ssh@example.invalid']);
  await exec('git', ['-C', checkout, 'remote', 'add', 'origin', origin]);
  await exec('git', ['-C', checkout, 'config', 'core.autocrlf', 'false']);
  const bridgePath = await installClient(host.root);
  const docket = createServer(async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'codex-ssh-test' });
    if (req.method === 'GET') return res.end('data: {}\n\n');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rpc = JSON.parse(Buffer.concat(chunks).toString());
    const result =
      rpc.method === 'initialize'
        ? { protocolVersion: '2025-03-26' }
        : rpc.params?.name === 'whoami'
          ? { structuredContent: { session_id: 'codex-ssh-test' } }
          : { structuredContent: { ok: true } };
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  });
  docket.listen(0, '127.0.0.1');
  await once(docket, 'listening');
  t.after(() => docket.close());
  const machine = {
    id: 'wm_ssh',
    kind: 'ssh',
    config: { target: 'docket-test', work_dir: '/workspace/workers' },
  };
  const adapter = createSshAdapter({
    sshConfigPath: host.config,
    home: host.root,
    bridgePath,
    baseUrl: `http://127.0.0.1:${docket.address().port}`,
  });
  t.after(() => adapter.close());
  const on = control(t, host.name);
  const preset = (await readPresets()).find((entry) => entry.name === 'Codex');
  const savedLocalConfig = process.env.CODEX_CONFIG;
  process.env.CODEX_CONFIG = '{broken locally';
  t.after(() => {
    if (savedLocalConfig === undefined) delete process.env.CODEX_CONFIG;
    else process.env.CODEX_CONFIG = savedLocalConfig;
  });
  // A command of the agent in its own session, and what it does when it is asked to stop.
  const command = (onStop) =>
    `setsid sh -c "trap '${onStop}' TERM; while :; do sleep 0.1; done" & `;
  for (const [kind, serverTable, expectedAttempts, start = ''] of [
    ['http', '[mcp_servers.docket]\nurl = "http://127.0.0.1:9/mcp"\n', 1],
    ['command', '[mcp_servers.docket]\ncommand = "node"\n', 2],
    ['slow', '[mcp_servers.docket]\ncommand = "sh"\n', 2, command('sleep 1; exit')],
    ['stubborn', '[mcp_servers.docket]\ncommand = "bash"\n', 2, command('')],
    ['both', '[mcp_servers.docket]\nurl = "http://127.0.0.1:9/mcp"\ncommand = "node"\n', 2],
  ]) {
    await mkdir(join(checkout, '.codex'), { recursive: true });
    await writeFile(join(checkout, '.codex', 'config.toml'), serverTable);
    await exec('git', ['-C', checkout, 'add', '.']);
    await exec('git', ['-C', checkout, 'commit', '-m', `configure ${kind}`]);
    await exec('git', ['-C', checkout, 'push', '-u', 'origin', 'main']);
    const dispatch = { id: `dp_codex_${kind}`, item_id: 'DKT-634', project_key: 'DKT' };
    const workspace = {
      repository: '/workspace/origin.git',
      base_ref: 'origin/main',
      branch_hint: `eps5000/dkt-634-${kind}`,
    };
    const cwd = await adapter.prepare({ dispatch, workspace, machine });
    const bridge = await adapter.openBridge({
      dispatch,
      machine,
      worktree: cwd,
      runHome: host.root,
    });
    const events = `/workspace/codex-${kind}.jsonl`;
    let agent;
    try {
      agent = await adapter.start({
        agentConfig: {
          ...preset,
          command: 'sh',
          args: ['-c', `${start}exec node /repo/tools/docket-chats/tests/fake-agent.mjs`],
          env: {
            FAKE_AGENT_EVENTS: events,
            FAKE_ACP_PROJECT_MCP_BEHAVIOR: 'codex',
            FAKE_ACP_CONNECT_MCP: '1',
          },
        },
        cwd,
        dispatch,
        workspace,
        machine,
        onUpdate: () => {},
        permissionPolicy: () => true,
      });
      const session = () =>
        agent.newSession({ cwd, mcpServers: [bridgeServerForAgent(preset, bridge.mcpServer)] });
      if (kind === 'both')
        await assert.rejects(session(), (error) => error.docketConnectionFailure === true);
      else {
        await session();
        await bridge.ready();
        assert.equal(bridge.sessionId, 'codex-ssh-test');
      }
      if (start) {
        const commands = ({ pids, read }, l) =>
          pids(l).filter((pid) => read(pid, 'cmdline').includes('while')).length;
        const launch = bridge.mcpServer.env[0].value;
        await until(async () => (await on(commands, launch)) < 2, 'the end of the first try');
        assert.equal(await on(commands, launch), 1, 'the first try stops only what is its own');
        assert.equal(agent.alive(), true);
      }
      // DKT-451: the wrapper merges this machine's CODEX_CONFIG under the runner's.
      const spec = JSON.parse(
        (
          await exec('docker', [
            'exec',
            host.name,
            'cat',
            `/workspace/workers/.docket-runner/${dispatch.id}/agent.json`,
          ])
        ).stdout,
      );
      assert.deepEqual(spec.merge_env, { CODEX_CONFIG: preset.config_env_json_replace || [] });
      const attempts = (await readFile(join(host.root, `codex-${kind}.jsonl`), 'utf8'))
        .trim()
        .split('\n')
        .map(JSON.parse)
        .filter((entry) => entry.event === 'new');
      assert.equal(attempts.length, expectedAttempts);
      assert.equal(attempts.at(-1).mcpServers[0].name, 'docket_chats_bridge');
    } finally {
      await agent?.close().catch(() => {});
      await bridge.close().catch(() => {});
      await adapter.teardown({ dispatch, machine, reason: 'ended' }).catch(() => {});
    }
  }
});

test('fake SSH Git has no sign-in prompt and bounds authentication and hung starts', async (t) => {
  const host = await sshd(t);
  const origin = join(host.root, 'origin.git');
  const checkout = join(host.root, 'checkout');
  await exec('git', ['init', '--bare', origin]);
  await exec('git', ['init', '-b', 'main', checkout]);
  await exec('git', ['-C', checkout, 'config', 'user.name', 'SSH Test']);
  await exec('git', ['-C', checkout, 'config', 'user.email', 'ssh@example.invalid']);
  await exec('git', ['-C', checkout, 'remote', 'add', 'origin', origin]);
  await writeFile(join(checkout, 'marker.txt'), 'main');
  await exec('git', ['-C', checkout, 'add', '.']);
  await exec('git', ['-C', checkout, 'commit', '-m', 'main']);
  await exec('git', ['-C', checkout, 'push', '-u', 'origin', 'main']);
  const wrapper = join(host.root, 'git-wrapper');
  await writeFile(
    wrapper,
    `#!/usr/bin/env node\nconst fs=require('node:fs');\n` +
      `const mode=fs.readFileSync('/workspace/git-mode','utf8');\n` +
      `fs.appendFileSync('/workspace/git-observations.jsonl',JSON.stringify({mode,prompt:process.env.GIT_TERMINAL_PROMPT,interactive:process.env.GCM_INTERACTIVE,askpass:process.env.GIT_ASKPASS})+'\\n');\n` +
      `if(mode==='hang'){const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync('/workspace/git-child-pid',String(child.pid));setInterval(()=>{},1000)}\n` +
      `else if(mode==='auth'){process.stderr.write('authentication required\\n');process.exit(128)}\n` +
      `else if(mode==='branch'&&process.argv.includes('switch')){process.stderr.write("fatal: 'eps5000/dkt-634-git' is already used by worktree at '/workspace/other'\\n");process.exit(128)}\n` +
      `else {const result=require('node:child_process').spawnSync('/usr/bin/git',process.argv.slice(2),{stdio:'inherit'});process.exit(result.status||0)}\n`,
  );
  await exec('docker', ['exec', host.name, 'cp', '/workspace/git-wrapper', '/usr/local/bin/git']);
  await exec('docker', ['exec', host.name, 'chmod', '+x', '/usr/local/bin/git']);
  assert.equal(
    (await exec('ssh', ['-F', host.config, '-T', 'docket-test', 'command -v git'])).stdout.trim(),
    '/usr/local/bin/git',
  );
  const machine = {
    id: 'wm_ssh',
    kind: 'ssh',
    config: { target: 'docket-test', work_dir: '/workspace/workers' },
  };
  const adapter = createSshAdapter({
    sshConfigPath: host.config,
    home: host.root,
    gitTimeoutMs: 700,
  });
  t.after(() => adapter.close());
  const workspace = {
    repository: '/workspace/origin.git',
    base_ref: 'origin/main',
    branch_hint: 'eps5000/dkt-634-git',
  };
  for (const mode of ['auth', 'hang', 'branch']) {
    await writeFile(join(host.root, 'git-mode'), mode);
    const started = Date.now();
    const failure = await adapter
      .prepare({
        dispatch: { id: `dp_${mode}`, item_id: 'DKT-634', project_key: 'DKT' },
        workspace,
        machine,
      })
      .then(
        () => null,
        (error) => error,
      );
    const observed = (
      await readFile(join(host.root, 'git-observations.jsonl'), 'utf8').catch(() => '')
    )
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse);
    assert.ok(
      observed.some((entry) => entry.mode === mode),
      `${mode} wrapper was not called`,
    );
    assert.ok(failure, `${mode} start resolved after calling the fake Git`);
    assert.match(
      failure.message,
      mode === 'branch'
        ? /branch eps5000\/dkt-634-git.*already open in another folder/i
        : /SSH worker could not get \/workspace\/origin\.git/,
    );
    assert.ok(Date.now() - started < 10_000);
    if (mode === 'hang') {
      const childPid = Number(await readFile(join(host.root, 'git-child-pid'), 'utf8'));
      let alive = true;
      for (let i = 0; i < 40 && alive; i++) {
        try {
          await exec('docker', ['exec', host.name, 'kill', '-0', String(childPid)]);
        } catch {
          alive = false;
        }
        if (alive) await new Promise((done) => setTimeout(done, 25));
      }
      assert.equal(alive, false, 'remote Git child survived the time limit');
    }
  }
  const observations = (await readFile(join(host.root, 'git-observations.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.ok(observations.length >= 2);
  for (const observed of observations) {
    assert.equal(observed.prompt, '0');
    assert.equal(observed.interactive, 'never');
    assert.equal(observed.askpass, '__docket_git_prompt_disabled__');
  }
});

test('an offline SSH machine keeps its machine reason separate from Git access', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-ssh-offline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const adapter = createSshAdapter({
    sshConfigPath: join(root, 'missing-ssh-config'),
    home: root,
    gitTimeoutMs: 100,
  });
  t.after(() => adapter.close());
  await assert.rejects(
    adapter.prepare({
      dispatch: { id: 'dp_offline', project_key: 'DKT' },
      workspace: {
        repository: '/workspace/origin.git',
        base_ref: 'origin/main',
        branch_hint: 'eps5000/dkt-634',
      },
      machine: { config: { target: 'docket-test', work_dir: '/workspace/workers' } },
    }),
    (error) =>
      /SSH machine|offline|unavailable/i.test(error.startReason) &&
      !/Git access/.test(error.startReason),
  );
});

test('remote bridge uses the keyed gateway and removes the private run credential at dispatch end', async (t) => {
  const host = await sshd(t);
  const origin = join(host.root, 'origin.git');
  const checkout = join(host.root, 'checkout');
  await exec('git', ['init', '--bare', origin]);
  await exec('git', ['init', '-b', 'main', checkout]);
  await exec('git', ['-C', checkout, 'config', 'user.name', 'SSH Test']);
  await exec('git', ['-C', checkout, 'config', 'user.email', 'ssh@example.invalid']);
  await exec('git', ['-C', checkout, 'remote', 'add', 'origin', origin]);
  await writeFile(join(checkout, 'marker.txt'), 'latest main');
  await exec('git', ['-C', checkout, 'add', '.']);
  await exec('git', ['-C', checkout, 'commit', '-m', 'latest']);
  await exec('git', ['-C', checkout, 'push', '-u', 'origin', 'main']);
  const bridgePath = await installClient(host.root);
  const requests = [];
  const docket = createServer(async (req, res) => {
    requests.push({ path: req.url, method: req.method });
    res.writeHead(200, {
      'content-type': 'application/json',
      'mcp-session-id': 'remote-test-session',
    });
    if (req.method === 'GET') return res.end('data: {}\n\n');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rpc = JSON.parse(Buffer.concat(chunks).toString());
    const name = rpc.params?.name;
    if (name) requests.push({ tool: name, session: req.headers['mcp-session-id'] });
    const result =
      rpc.method === 'initialize'
        ? { protocolVersion: '2025-03-26' }
        : name === 'whoami'
          ? { structuredContent: { session_id: 'remote-test-session' } }
          : name === 'claim_lead'
            ? {
                structuredContent: { run_id: 'run_ssh_test' },
                _meta: { 'docket/run_resume_token': 'a'.repeat(43) },
              }
            : name === 'get_context'
              ? { structuredContent: { context: { item: { id: 'DKT-448' } } } }
              : { structuredContent: { ok: true } };
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  });
  docket.listen(0, '127.0.0.1');
  await once(docket, 'listening');
  t.after(() => docket.close());
  const machine = {
    id: 'wm_ssh',
    kind: 'ssh',
    config: { target: 'docket-test', work_dir: '/workspace/workers' },
  };
  const adapter = createSshAdapter({
    sshConfigPath: host.config,
    home: host.root,
    bridgePath,
    baseUrl: `http://127.0.0.1:${docket.address().port}`,
  });
  t.after(() => adapter.close());
  const dispatch = { id: 'dp_bridge_test', item_id: 'DKT-448', project_key: 'DKT' };
  await exec('ssh', [
    '-F',
    host.config,
    '-T',
    'docket-test',
    'git',
    'config',
    '--global',
    'url./workspace/origin.git.insteadOf',
    'https://github.com/eps5000/docket.git',
  ]);
  const workspace = {
    repository: 'eps5000/docket',
    base_ref: 'origin/main',
    branch_hint: 'eps5000/dkt-448-ssh-gateway',
  };
  const cwd = await adapter.prepare({ dispatch, workspace, machine });
  const bridge = await adapter.openBridge({
    dispatch,
    machine,
    worktree: cwd,
    runHome: '/workspace/workers/.docket-runner/dp_bridge_test',
  });
  t.diagnostic('remote bridge opened');
  t.after(() => bridge.close());
  assert.equal(bridge.mcpServer.name, 'docket');
  assert.equal(bridge.gatewayAddress.host, '127.0.0.1');
  assert.equal(
    (
      await exec('ssh', [
        '-F',
        host.config,
        '-T',
        'docket-test',
        `node -e "fetch('http://127.0.0.1:${bridge.remoteForwardPort}/mcp').then(r=>console.log(r.status))"`,
      ])
    ).stdout.trim(),
    '403',
  );
  assert.equal(
    (
      await exec('ssh', [
        '-F',
        host.config,
        '-T',
        'docket-test',
        `node -e "fetch('http://127.0.0.1:${bridge.remoteForwardPort}/api/workers').then(r=>console.log(r.status))"`,
      ])
    ).stdout.trim(),
    '403',
  );
  assert.equal(
    (
      await exec('ssh', [
        '-F',
        host.config,
        '-T',
        'docket-test',
        `node -e "fetch('http://127.0.0.1:${bridge.remoteProxyPort}/mcp').then(r=>console.log(r.status))"`,
      ])
    ).stdout.trim(),
    '403',
  );
  // The fake ACP test agent starts the returned MCP entry. Its control port must
  // answer on the same bridge session, never a second Docket session.
  const agent = await adapter.start({
    agentConfig: {
      name: 'fake',
      command: 'node',
      args: ['/repo/tools/docket-chats/tests/fake-agent.mjs'],
      env: {
        FAKE_AGENT_EVENTS: '/workspace/agent-events.jsonl',
        FAKE_ACP_CONNECT_MCP: '1',
        FAKE_ACP_WORKER_JOURNEY: '1',
        FAKE_ACP_RUN_ID: 'run_ssh_test',
      },
    },
    cwd,
    dispatch,
    machine,
    onUpdate: () => {},
    permissionPolicy: () => true,
  });
  t.diagnostic('remote ACP initialized');
  t.after(() => agent.close());
  const session = await agent.newSession({ cwd, mcpServers: [bridge.mcpServer] });
  await bridge.ready();
  assert.equal(bridge.sessionId, 'remote-test-session');
  assert.equal(
    (await bridge.call('claim_lead', { id: 'DKT-448', agent_label: 'dkt-448-implementer' })).run_id,
    'run_ssh_test',
  );
  assert.ok(requests.some((request) => request.path === '/mcp'));
  assert.equal(await bridge.hasCredential('run_ssh_test'), true);
  for (const tool of ['heartbeat', 'park_run', 'recover_run_session']) {
    t.diagnostic(`control tool ${tool}`);
    await bridge.call(tool, { run_id: 'run_ssh_test' });
    assert.ok(
      requests.some((request) => request.tool === tool && request.session === bridge.sessionId),
    );
  }
  await bridge.call('get_context', { id: 'DKT-448' });
  assert.ok(
    requests.some(
      (request) => request.tool === 'get_context' && request.session === bridge.sessionId,
    ),
  );
  await agent.prompt({
    sessionId: session.sessionId,
    prompt: [{ type: 'text', text: 'finish ticket' }],
  });
  assert.ok(
    requests.some(
      (request) => request.tool === 'get_context' && request.session === 'remote-test-session',
    ),
  );
  assert.ok(
    requests.some(
      (request) => request.tool === 'finish_run' && request.session === 'remote-test-session',
    ),
  );
  assert.equal(
    (
      await exec('git', ['--git-dir', origin, 'show', 'eps5000/dkt-448-ssh-gateway:agent.txt'])
    ).stdout.trim(),
    'remote worker finished',
  );
  const takeover = await adapter.prepare({
    dispatch: { ...dispatch, id: 'dp_takeover_test' },
    workspace,
    machine,
  });
  assert.equal(
    (
      await exec('ssh', ['-F', host.config, '-T', 'docket-test', 'cat', `${takeover}/agent.txt`])
    ).stdout.trim(),
    'remote worker finished',
  );
  assert.equal(await bridge.hasCredential('run_ssh_test'), false);
  await bridge.call('claim_lead', { id: 'DKT-448', agent_label: 'dkt-448-implementer' });
  assert.equal(await bridge.hasCredential('run_ssh_test'), true);
  await bridge.call('finish_run', { run_id: 'run_ssh_test' });
  assert.equal(await bridge.hasCredential('run_ssh_test'), false);
  await bridge.call('claim_lead', { id: 'DKT-448', agent_label: 'dkt-448-implementer' });
  await bridge.call('release_lead', { run_id: 'run_ssh_test' });
  assert.equal(await bridge.hasCredential('run_ssh_test'), false);
  await bridge.call('claim_lead', { id: 'DKT-448', agent_label: 'dkt-448-implementer' });
  assert.equal(await bridge.hasCredential('run_ssh_test'), true);
  await exec('ssh', [
    '-F',
    host.config,
    '-T',
    'docket-test',
    `node -e "const fs=require('fs');const p='/workspace/workers/.docket-runner/dp_bridge_test/session.json';const s=JSON.parse(fs.readFileSync(p));s.session_id='remote-rebound';fs.writeFileSync(p,JSON.stringify(s))"`,
  ]);
  await bridge.call('get_context', { id: 'DKT-448' });
  assert.equal(bridge.sessionId, 'remote-rebound');
  await agent.close();
  await adapter.teardown({ agent, dispatch, machine, cwd, reason: 'parked' });
  await bridge.close();
  t.diagnostic('parked bridge closed');
  assert.equal(await bridge.hasCredential('run_ssh_test'), true);
  const broken = createSshAdapter({
    sshConfigPath: host.config,
    home: host.root,
    bridgePath: join(host.root, 'missing-bridge.cjs'),
    baseUrl: `http://127.0.0.1:${docket.address().port}`,
  });
  t.after(() => broken.close());
  await assert.rejects(broken.openBridge({ dispatch, machine, worktree: cwd }));
  assert.equal(
    await bridge.hasCredential('run_ssh_test'),
    true,
    'a failed wake keeps the credential',
  );
  const wakeBridge = await adapter.openBridge({ dispatch, machine, worktree: cwd });
  t.diagnostic('wake bridge opened');
  t.after(() => wakeBridge.close());
  assert.equal(wakeBridge.remoteProxyPort, bridge.remoteProxyPort, 'wake keeps the bridge URL');
  const wakeAgent = await adapter.start({
    agentConfig: {
      name: 'fake',
      command: 'node',
      args: ['/repo/tools/docket-chats/tests/fake-agent.mjs'],
      env: { FAKE_ACP_CONNECT_MCP: '1' },
    },
    cwd,
    dispatch,
    machine,
    onUpdate: () => {},
  });
  t.diagnostic('wake agent started');
  t.after(() => wakeAgent.close());
  await wakeAgent.newSession({ cwd, mcpServers: [wakeBridge.mcpServer] });
  await wakeBridge.ready();
  t.diagnostic('wake bridge ready');
  await wakeBridge.call('heartbeat', { run_id: 'run_ssh_test' });
  t.diagnostic('wake heartbeat sent');
  assert.equal(await wakeBridge.hasCredential('run_ssh_test'), true);
  await adapter.teardown({ agent: wakeAgent, dispatch, machine, cwd, reason: 'ended' });
  t.diagnostic('terminal teardown complete');
  await wakeBridge.close();
  assert.equal(await bridge.hasCredential('run_ssh_test'), false);
});

test('a public reverse bind is refused even when sshd accepts it', async (t) => {
  const host = await sshd(t, { gatewayPorts: true });
  const bridgePath = join(host.root, 'bridge.cjs');
  await writeFile(bridgePath, 'module.exports = () => ({});\n');
  const adapter = createSshAdapter({ sshConfigPath: host.config, home: host.root, bridgePath });
  t.after(() => adapter.close());
  const machine = { config: { target: 'docket-test', work_dir: '/workspace/workers' } };
  const dispatch = { id: 'dp_public_test' };
  let bridge;
  try {
    bridge = await adapter.openBridge({ dispatch, machine });
    assert.fail('reverse bind unexpectedly accepted');
  } catch (error) {
    assert.match(error.message, /public reverse bind/);
  } finally {
    await bridge?.close();
  }
});

test('failed close retries cleanup and terminal teardown after restart removes the private folder', async (t) => {
  const host = await sshd(t);
  const bridgePath = join(host.root, 'bridge.cjs');
  await writeFile(bridgePath, 'module.exports = () => ({});\n');
  const config = { sshConfigPath: host.config, home: host.root, bridgePath };
  const adapter = createSshAdapter(config);
  t.after(() => adapter.close());
  const machine = { config: { target: 'docket-test', work_dir: '/workspace/workers' } };
  const dispatch = { id: 'dp_retry_test' };
  const folder = '/workspace/workers/.docket-runner/dp_retry_test';
  const bridge = await adapter.openBridge({ dispatch, machine });
  await exec('docker', ['stop', host.name]);
  await assert.rejects(bridge.close());
  await exec('docker', ['start', host.name]);
  const published = (await exec('docker', ['port', host.name, '22/tcp'])).stdout.trim();
  const port = Number(published.match(/:(\d+)$/)?.[1]);
  await writeFile(
    host.config,
    (await readFile(host.config, 'utf8')).replace(/  Port \d+/, `  Port ${port}`),
  );
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await exec('ssh', ['-F', host.config, '-T', 'docket-test', 'true'], { timeout: 2000 });
      break;
    } catch {
      if (attempt === 29) throw new Error('SSH machine did not restart');
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  await bridge.close();
  await assert.rejects(exec('ssh', ['-F', host.config, '-T', 'docket-test', 'test', '-d', folder]));
  await exec('ssh', ['-F', host.config, '-T', 'docket-test', 'mkdir', '-p', folder]);
  const restarted = createSshAdapter(config);
  t.after(() => restarted.close());
  await restarted.teardown({ dispatch, machine, reason: 'ended' });
  await assert.rejects(exec('ssh', ['-F', host.config, '-T', 'docket-test', 'test', '-d', folder]));
});

test('DKT-775: over SSH, a dirty or unpushed worktree is kept and a clean pushed one removed', async (t) => {
  const host = await sshd(t);
  const bridgePath = join(host.root, 'bridge.cjs');
  await writeFile(bridgePath, 'module.exports = () => ({});\n');
  const adapter = createSshAdapter({ sshConfigPath: host.config, home: host.root, bridgePath });
  t.after(() => adapter.close());
  const machine = { config: { target: 'docket-test', work_dir: '/workspace/workers' } };
  const on = (script) => exec('ssh', ['-F', host.config, '-T', 'docket-test', script]);
  const git = 'git -c user.email=t@example.invalid -c user.name=T';
  await on(
    [
      'set -e',
      'git init -q --bare -b main /workspace/origin.git',
      'mkdir -p /workspace/workers',
      ...['dp_rwt_dirty', 'dp_rwt_unpushed', 'dp_rwt_clean'].flatMap((id) => [
        `git clone -q /workspace/origin.git /workspace/workers/${id}`,
        `cd /workspace/workers/${id}`,
        `${git} commit -q --allow-empty -m ${id}`,
      ]),
      'cd /workspace/workers/dp_rwt_clean && git push -q origin HEAD:refs/heads/rcp-1',
      'echo draft > /workspace/workers/dp_rwt_dirty/notes.txt',
      'cd /workspace/workers/dp_rwt_dirty && git push -q origin HEAD:refs/heads/rcp-2',
    ].join(' && '),
  );
  const remove = (id) =>
    adapter.removeWorktree({
      dispatch: { id },
      machine,
      folder: `/workspace/workers/${id}`,
      repository: '/workspace/origin.git',
    });
  const there = (id) =>
    on(`test -d /workspace/workers/${id}`).then(
      () => true,
      () => false,
    );
  assert.deepEqual(await remove('dp_rwt_dirty'), { result: 'kept', reason: 'uncommitted' });
  assert.deepEqual(await remove('dp_rwt_unpushed'), { result: 'kept', reason: 'not_on_origin' });
  assert.deepEqual(await remove('dp_rwt_clean'), { result: 'removed' });
  assert.deepEqual(
    [await there('dp_rwt_dirty'), await there('dp_rwt_unpushed'), await there('dp_rwt_clean')],
    [true, true, false],
  );
  assert.deepEqual(await remove('dp_rwt_clean'), { result: 'gone' });
  // A folder that isn't <workDir>/<dispatch id> is never asked for over SSH.
  assert.deepEqual(
    await adapter.removeWorktree({
      dispatch: { id: 'dp_rwt_dirty' },
      machine,
      folder: '/workspace/workers/dp_rwt_unpushed',
      repository: '/workspace/origin.git',
    }),
    { result: 'kept', reason: 'unreadable' },
  );
  assert.equal(await there('dp_rwt_unpushed'), true);
  // A work folder that isn't there (a disk not mounted) is kept, and never made, also with a token.
  const unmounted = { config: { target: 'docket-test', work_dir: '/workspace/not-mounted' } };
  const askpass = { token: 'ghp_madeUpTokenForTests0000000000000000', repository: 'acme/meals' };
  assert.deepEqual(
    await adapter.removeWorktree({
      dispatch: { id: 'dp_rwt_dirty' },
      machine: unmounted,
      folder: '/workspace/not-mounted/dp_rwt_dirty',
      ...askpass,
    }),
    { result: 'kept', reason: 'unreadable' },
  );
  assert.equal(
    await on('test -e /workspace/not-mounted').then(
      () => true,
      () => false,
    ),
    false,
  );
});

// ---- One launch on a cloud box (DKT-681). All cases share one container.
const RUN = 'run_box_test';
const DOCKET = 'http://127.0.0.1:7420';
const token = (n) => `made-up-${n}-`.padEnd(43, 'x');
const fakeAgent = 'exec node /repo/tools/docket-chats/tests/fake-agent.mjs';
// Each has a command in its own session, which a stop of the agent's process group can't reach.
const AGENTS = {
  normal: `setsid sleep 600 & ${fakeAgent}`,
  stubborn: `(trap '' TERM; exec setsid sleep 600) & ${fakeAgent}`,
  silent: 'setsid sleep 600 & exec sleep 600',
};

async function until(check, what, ms = 12_000) {
  for (const end = Date.now() + ms; ; await new Promise((done) => setTimeout(done, 100))) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `${what} did not happen`);
  }
}

/** A process that sees everything on the box and is older than every launch. */
function control(t, name) {
  const helper = () => {
    const fs = require('node:fs');
    const exec = require('node:child_process').execFileSync;
    const read = (pid, file) => {
      try {
        return fs.readFileSync(`/proc/${pid}/${file}`, 'latin1');
      } catch {
        return '';
      }
    };
    const pids = (launch) =>
      fs
        .readdirSync('/proc')
        .filter((pid) => /^[0-9]+$/.test(pid))
        .filter((pid) =>
          read(pid, 'environ')
            .split('\0')
            .includes('DOCKET_LAUNCH_ID=' + launch),
        );
    const find = (launch, text) => pids(launch).find((pid) => read(pid, 'cmdline').includes(text));
    const sshdOf = (pid) => {
      while (read(pid, 'comm').trim() !== 'sshd')
        pid = /PPid:\s+(\d+)/.exec(read(pid, 'status'))[1];
      return Number(pid);
    };
    const sh = (text, user) => {
      const worker = { uid: 2000, gid: 2000, env: { ...process.env, HOME: '/home/worker' } };
      return exec('sh', ['-ec', text], { encoding: 'utf8', ...(user === 'worker' ? worker : {}) });
    };
    const box = { fs, read, pids, find, sshdOf, sh };
    const lines = require('node:readline').createInterface({ input: process.stdin });
    lines.on('line', (line) => {
      const { id, body, arg } = JSON.parse(line);
      let reply;
      try {
        reply = {
          id,
          value: new Function('require', `return (${body})`)(require)(box, arg) ?? null,
        };
      } catch (error) {
        reply = { id, error: String(error.stderr || error.stack) };
      }
      process.stdout.write(JSON.stringify(reply) + '\n');
    });
  };
  const args = ['exec', '-i', '--privileged', name, 'node', '-e', `(${helper})()`];
  const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const waiting = new Map();
  let rest = '';
  child.stdout.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const { id, value, error } of lines.map((line) => JSON.parse(line))) {
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error));
      else resolve(value);
    }
  });
  return (body, arg) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      waiting.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, body: String(body), arg }) + '\n');
    });
}

const MACHINE = {
  linkPingMs: 250,
  linkLostMs: 2500,
  watchdogMs: 4000,
  stopGraceMs: 1000,
  stopLimitMs: 3000,
};

async function boxes(t, settings = {}, sshOptions) {
  const host = await sshd(t, sshOptions);
  const on = control(t, host.name);
  await on(({ sh }) =>
    sh(`
      git config --system --add safe.directory '*'
      git config --system user.name Test && git config --system user.email test@example.invalid
      git init -q --bare -b main /srv/origin.git && git clone -q /srv/origin.git /srv/seed 2>&1
      cd /srv/seed && echo one > file.txt && git add . && git commit -qm one && git push -q origin HEAD:main
      git switch -qc squashed && echo two > two.txt && git add . && git commit -qm two
      git push -q origin HEAD:refs/pull/7/head && git push -q origin HEAD~:refs/heads/deleted
      chown -R worker /srv && chmod -R a+rwX /srv`),
  );
  const adapter = createSshAdapter({
    sshConfigPath: host.config,
    home: host.root,
    ...MACHINE,
    ...settings,
  });
  t.after(() => adapter.close());
  let count = 0;
  return {
    host,
    on,
    adapter,
    /** A prepared box of its own, with a run that this PC holds. */
    async box(user, { change = '', mark = true } = {}) {
      const id = `dp_box${++count}`;
      const work = user === 'root' ? '/root/workers' : '/home/worker/workers';
      const folder = `${work}/.docket-runner/${id}`;
      const cwd = `${work}/${id}`;
      await on(
        ({ sh, fs }, a) => {
          sh(`umask 077; mkdir -p ${a.folder}; git clone -q /srv/origin.git ${a.cwd}`, a.user);
          const bridge = { proxyPort: 1, proxyKey: 'a'.repeat(64) };
          fs.writeFileSync(`${a.folder}/bridge.json`, JSON.stringify(bridge), { mode: 0o644 });
        },
        { folder, cwd, user },
      );
      const pc = join(host.root, 'workers', 'box-runs', id);
      await mkdir(join(pc, 'copy-seed'), { recursive: true });
      const seed = { launches: ['seed'], saved: 'seed', store: 'copy-seed', run_id: RUN };
      await writeFile(join(pc, 'current.json'), JSON.stringify(seed));
      const copy = { url: DOCKET, run_id: RUN, item_id: 'DKT-681', token: token(1) };
      await writeFile(join(pc, 'copy-seed', `${RUN}.json`), JSON.stringify(copy));
      const dispatch = { id, item_id: 'DKT-681', project_key: 'DKT' };
      const config = { target: hostOf(user), work_dir: work };
      const machine = { id: 'wm_box', kind: 'box', config };
      const x = { user, host, on, folder, cwd, pc, dispatch, machine, links: [] };
      x.launchId = `${id}:1:launch:7`;
      x.pids = (launch = x.launchId) => on(({ pids }, l) => pids(l).length, launch);
      x.change = (text) => on(({ sh }, a) => sh(`cd ${a.cwd}; ${a.text}`, a.user), { ...x, text });
      if (change) await x.change(change);
      if (mark)
        assert.deepEqual(await adapter.markBox({ dispatch, machine, generation: 3 }), {
          result: 'done',
        });
      x.start = async (kind = 'normal', launchId = x.launchId) => {
        x.agent = await adapter.start({
          agentConfig: { name: 'fake', command: 'sh', args: ['-c', AGENTS[kind]] },
          cwd,
          dispatch,
          machine,
          launchId,
          onUpdate: () => {},
          onLink: (event) => x.links.push(event),
        });
        t.after(() => x.agent.close().catch(() => {}));
      };
      x.finish = (launchId = x.launchId, generation = 3) =>
        adapter.finish({ dispatch, machine, launchId, generation });
      // The worker's client on the box replaces the credential each time it binds the run again.
      x.boxCopy = (next) =>
        on(
          ({ fs, sh }, a) => {
            if (!fs.existsSync(`${a.folder}/resume`)) return null;
            const file = sh(`ls ${a.folder}/resume/*/*.json`).trim();
            const before = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (a.next !== undefined) fs.writeFileSync(file, a.next);
            return { url: before.url, token: before.token };
          },
          { folder, next },
        );
      x.rotate = async (n) => {
        const before = await x.boxCopy(JSON.stringify({ ...copy, token: token(n) }));
        assert.equal(before.url, `http://127.0.0.1:1/${'a'.repeat(64)}`, 'the box has its address');
        return before.token;
      };
      x.pcCopy = async () => {
        const saved = await adapter.savedRun({ dispatch });
        if (!saved) return null;
        const file = JSON.parse(await readFile(join(saved.store, `${RUN}.json`), 'utf8'));
        assert.deepEqual([saved.run_id, saved.url, file.url], [RUN, DOCKET, DOCKET]);
        return file.token;
      };
      return x;
    },
  };
}

const running = async (x, kind) => {
  await x.start(kind);
  assert.equal(await x.rotate(2), token(1), 'this PC writes its copy to the box before the launch');
  await until(() => x.links.some((event) => event.state === 'heard'), 'the first answer');
  assert.ok((await x.pids()) >= 3, 'wrapper, agent and its command run');
};
const signal = (x, text, name) =>
  x.on(({ find }, a) => process.kill(find(a.launchId, a.text), a.name), { ...x, text, name });
const gone = (x) => until(async () => !(await x.pids()), 'the stop');

const STEPS = {
  prepared: async () => {},
  starting: async (x) => {
    x.pending = assert.rejects(x.start('silent'));
    await until(() => x.pids(), 'the wrapper');
  },
  running: (x) => running(x, 'normal'),
  stopping: async (x) => {
    await running(x, 'stubborn');
    await x.agent.close();
    await until(() => x.on(({ find }, l) => !find(l, 'fake-agent'), x.launchId), 'the agent end');
  },
  finishing: async (x) => {
    await running(x, 'stubborn');
    x.first = x.finish();
    await until(() => x.on(({ find }, l) => !find(l, 'fake-agent'), x.launchId), 'the agent end');
  },
  finished: async (x) => {
    await running(x, 'normal');
    x.first = x.finish();
    await x.first;
  },
};
const EVENTS = {
  nothing: async () => {},
  'link silent': async (x) => {
    await signal(x, 'configPath', 'SIGSTOP');
    await until(() => x.links.at(-1).state === 'link_lost', 'the report');
  },
  'wrapper hangs': (x) => signal(x, 'configPath', 'SIGSTOP'),
  'box suspended': async (x) => {
    await signal(x, 'configPath', 'SIGSTOP');
    await new Promise((done) => setTimeout(done, MACHINE.watchdogMs + 500));
    await signal(x, 'configPath', 'SIGCONT');
    await gone(x);
  },
  'ssh ends': async (x) => {
    await x.on(({ find, sshdOf }, l) => process.kill(sshdOf(find(l, 'configPath')), 9), x.launchId);
    await gone(x);
  },
  'input closes': async (x) => {
    const started = Date.now();
    await x.agent.close();
    await gone(x);
    assert.ok(Date.now() - started < MACHINE.watchdogMs, 'it does not wait for the watchdog');
  },
  'agent ends': async (x) => {
    await signal(x, 'fake-agent', 'SIGKILL');
    await gone(x);
  },
  'finish repeated': async (x) => {
    const answers = await Promise.all([x.first, x.finish(), x.finish(), x.finish()]);
    for (const answer of answers) assert.deepEqual(answer, { ...CLEAN, launch_id: x.launchId });
  },
  'answer lost': async (x) => {
    // Only this finish is at work on the box now.
    await x.on(({ fs, read, sshdOf }) => {
      const pid = fs.readdirSync('/proc').find((one) => read(one, 'cmdline') === 'node\0-\0');
      process.kill(sshdOf(pid), 9);
    });
    assert.equal((await x.first).result, 'unclear');
    x.first = null;
  },
  'late wrapper': async (x) => {
    const path = `${x.folder}/remote-agent.cjs`;
    const late = `DOCKET_LAUNCH_ID=${x.launchId} node ${path} ${x.folder}/agent.json`;
    const refused = { code: 3, stdout: '' };
    await assert.rejects(
      exec('ssh', ['-F', x.host.config, '-T', x.machine.config.target, `env ${late}`]),
      refused,
    );
    await assert.rejects(x.start());
  },
  'newer launch': async (x) => {
    x.links = [];
    await x.start('normal', `${x.launchId}1`);
    assert.equal((await x.boxCopy()).token, token(2), 'a kept box gets the copy too');
    // A finish of the older launch that reaches the box only now, after its link broke.
    await x.on((_, a) => {
      const box = require('/repo/tools/docket-chats/lib/workers/remote-agent.cjs');
      box.workState(a, () => Promise.reject(new Error('not needed'))).catch(() => {});
    }, x);
    assert.equal((await x.boxCopy())?.token, token(2), 'it takes nothing from the newer launch');
  },
};
const CLEAN = { result: 'done', stopped: true, clean: true, run_id: RUN };
const NEWER = { result: 'done', stopped: true, clean: false, run_id: null, reason: 'newer_launch' };
const ANY = 'one'; // finish ends the agent and the link: either report may be first.

// What happens at which step | what the runner reports | processes left before finish |
// what finish answers then, also a second time | the number of the valid credential, on this PC
const TABLE = [
  ['prepared', 'nothing', [], false, CLEAN, 1],
  ['starting', 'nothing', [], true, CLEAN, 1],
  ['starting', 'ssh ends', [], false, CLEAN, 1],
  ['running', 'nothing', ANY, true, CLEAN, 2],
  ['running', 'link silent', ['link_lost'], true, CLEAN, 2],
  ['running', 'box suspended', ['link_lost'], false, CLEAN, 2],
  ['running', 'ssh ends', ['link_lost'], false, CLEAN, 2],
  ['running', 'input closes', [], false, CLEAN, 2],
  ['running', 'agent ends', ['ended'], false, CLEAN, 2],
  ['stopping', 'nothing', [], true, CLEAN, 2],
  ['stopping', 'wrapper hangs', [], true, CLEAN, 2],
  ['finishing', 'finish repeated', ANY, false, CLEAN, 2],
  ['finishing', 'answer lost', ANY, undefined, CLEAN, 2],
  ['finished', 'finish repeated', ANY, false, CLEAN, 2],
  ['finished', 'late wrapper', ANY, false, CLEAN, 2],
  ['finished', 'newer launch', [], false, NEWER, 2],
];

// What was done in the clone before finish, and what finish says about the work there.
const commit = 'echo $PWD > new.txt && git add . && git commit -qm new';
// A commit in a submodule that only the box has, recorded in a commit of the clone.
const submodule =
  'git -c protocol.file.allow=always submodule add -q /srv/origin.git sub' +
  ` && (cd sub && ${commit}) && git add . && git commit -qm "$PWD"`;
const WORK = [
  ['nothing', '', true],
  ['a pushed branch', `git switch -qc pushed && ${commit} && git push -q origin pushed`, true],
  [
    'a branch that only its PR keeps on origin',
    'git fetch -q origin refs/pull/7/head && git switch -qc squashed FETCH_HEAD && git switch -q main',
    true,
  ],
  [
    'an untracked file',
    'echo x > left.txt; git config status.showUntrackedFiles no',
    'uncommitted',
  ],
  ['a changed file', 'echo x > file.txt', 'uncommitted'],
  ['a stash', 'echo x > file.txt && git stash -q', 'stash'],
  [
    'a commit on another branch',
    `git switch -qc b && ${commit} && git switch -q main`,
    'not_on_origin',
  ],
  [
    'a branch that origin no longer has',
    'git switch -qc gone origin/deleted && git commit -q --allow-empty -m new' +
      ' && git update-ref refs/remotes/origin/gone HEAD && git switch -q main',
    'not_on_origin',
  ],
  [
    'a file in a second worktree',
    'git worktree add -q ../$PWD2 && echo x > ../$PWD2/x',
    'uncommitted',
  ],
  [
    'a commit without a branch in a second worktree',
    `git worktree add -q --detach ../$PWD2 && cd ../$PWD2 && ${commit}`,
    'not_on_origin',
  ],
  [
    'a worktree that is missing',
    'git worktree add -q ../$PWD2 && rm -r ../$PWD2',
    'worktree_missing',
  ],
  [
    'a rebase in a second worktree that holds a change',
    `git worktree add -q -b rebased ../$PWD2 && cd ../$PWD2 && ${commit} && git push -q origin rebased` +
      ' && echo x > file.txt && (git rebase -q --autostash -x false origin/main || true)',
    'unfinished',
  ],
  [
    'a merge that holds a change',
    'echo x > file.txt && git fetch -q origin refs/pull/7/head' +
      ' && git merge -q -s ours --autostash --no-ff --no-commit FETCH_HEAD',
    'unfinished',
  ],
  ['a cherry-pick', 'git cherry-pick HEAD || true', 'unfinished'],
  [
    'a revert',
    'git fetch -q origin refs/pull/7/head && git switch -q --detach FETCH_HEAD && git revert -n HEAD',
    'unfinished',
  ],
  ['a submodule', `${submodule} && git push -q origin HEAD:refs/heads/sub1`, 'submodule'],
  [
    'a submodule that was put away',
    `${submodule} && git push -q origin HEAD:refs/heads/sub2 && git submodule deinit -q -f sub`,
    'submodule',
  ],
  [
    'a repository inside the clone',
    `git clone -q /srv/origin.git sub && git add sub && git commit -qm "$PWD" && git push -q origin HEAD:refs/heads/sub3`,
    'submodule',
  ],
  [
    'a submodule that nobody fetched',
    'git config -f .gitmodules submodule.sub.path sub && git config -f .gitmodules submodule.sub.url /srv/x' +
      ' && git add . && git update-index --add --cacheinfo 160000,$(git rev-parse HEAD),sub && mkdir sub' +
      ' && git commit -qm declared && git push -q origin HEAD:refs/heads/sub4',
    true,
  ],
  [
    // DKT-700 (G35): a reviewed commit that was force-pushed away is no work of this worker.
    'the commit it started at, force-pushed away since',
    `git switch -q --detach && ${commit} && git push -q origin HEAD:refs/heads/reviewed` +
      ' && git push -q origin :refs/heads/reviewed',
    true,
  ],
  [
    // DKT-700 (G36): a submodule list that fails is no answer.
    'a submodule list that Git cannot read',
    // Git reads .gitmodules only for a submodule in the index, so the list fails only with one.
    "printf '[submodule' > .gitmodules && git add .gitmodules" +
      ' && git update-index --add --cacheinfo "160000,$(git rev-parse HEAD),sub"' +
      ' && git commit -qm bad' +
      ' && git push -q origin HEAD:refs/heads/bad1',
    'unclear',
  ],
  ['another origin', 'git remote set-url origin /srv/seed', 'origin_changed'],
  ['the lock of a Git command', 'touch .git/refs/remotes/origin/main.lock', 'unclear'],
  [
    'programs in the settings of the clone',
    'printf "#!/bin/sh\\ntouch $PWD/../ran-$(basename $PWD)\\n" > .git/hooks/reference-transaction' +
      ' && chmod +x .git/hooks/reference-transaction && cp .git/hooks/reference-transaction .git/watch' +
      ' && git config core.fsmonitor $PWD/.git/watch' +
      ' && git -c core.hooksPath=/dev/null update-ref -d refs/remotes/origin/deleted', // fetch brings it back
    true,
  ],
];

/** The MCP side of a Docket, which accepts only the last of its tokens for the run. */
async function madeUpDocket(t) {
  const tokens = [];
  const calls = []; // DKT-447: each tool call, with its arguments.
  const docket = createServer(async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': randomUUID() });
    if (req.method !== 'POST') return res.end('data: {}\n\n');
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const args = params?.arguments;
    if (params?.name) calls.push({ name: params.name, args });
    let result = { structuredContent: { ok: true, session_id: 'made-up' } };
    if (method === 'initialize') result = { protocolVersion: '2025-03-26' };
    if (params?.name === 'claim_lead') {
      tokens.push(token('claim'));
      const _meta = { 'docket/run_resume_token': tokens[0] };
      result = { structuredContent: { run_id: RUN }, _meta };
    }
    if (params?.name === 'recover_run_session') {
      if (args.resume_token !== tokens.at(-1))
        result = { isError: true, structuredContent: { code: 'forbidden' } };
      else if (args.next_resume_token) tokens.push(args.next_resume_token);
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  docket.listen(0, '127.0.0.1');
  await once(docket, 'listening');
  t.after(() => docket.close());
  return { tokens, calls, baseUrl: `http://127.0.0.1:${docket.address().port}` };
}
const GITHUB = 'url./srv/origin.git.insteadOf https://github.com/eps5000/docket.git';

/** Prepare, launch, finish, use on this PC, launch again on the kept box, finish. */
async function journey(t, { host, on }) {
  const { tokens, baseUrl } = await madeUpDocket(t);
  const bridgePath = await installClient(host.root);
  const config = { sshConfigPath: host.config, home: host.root, bridgePath, baseUrl };
  const adapter = createSshAdapter({ ...config, ...MACHINE });
  t.after(() => adapter.close());
  const dispatch = { id: 'dp_journey', item_id: 'DKT-681', project_key: 'DKT' };
  const work = '/home/worker/workers';
  const target = { target: 'docket-worker', work_dir: work };
  const machine = { id: 'wm_box', kind: 'box', config: target };
  await on(({ sh }, text) => sh(text, 'worker'), `git config --global ${GITHUB}`);
  const workspace = {
    repository: 'eps5000/docket',
    base_ref: 'origin/main',
    branch_hint: 'eps5000/dkt-681',
  };
  // DKT-634's checked preparation serves a box as it is.
  const cwd = await adapter.prepare({ dispatch, workspace, machine });
  for (const repository of ['eps5000/other', 'other/docket', '/srv/origin.git'])
    await assert.rejects(
      adapter.prepare({ dispatch, machine, workspace: { ...workspace, repository } }),
    );
  assert.equal((await adapter.markBox({ dispatch, machine, generation: 1 })).result, 'done');
  const broken = createSshAdapter({ ...config, bridgePath: join(host.root, 'missing.cjs') });
  t.after(() => broken.close());
  await assert.rejects(broken.openBridge({ dispatch, machine, launchId: 'failed' }));
  const other = await adapter.markBox({ dispatch, machine, generation: 2 });
  assert.equal(other.result, 'refused', 'a bridge that fails to open leaves the mark of the box');

  const seen = []; // Everything that an agent, the loop, the log or the owner could get to see.
  const folder = `${work}/.docket-runner/${dispatch.id}`;
  async function launch(launchId, first) {
    const bridge = await adapter.openBridge({ dispatch, machine, launchId });
    const agent = await adapter.start({
      agentConfig: {
        name: 'fake',
        command: 'node',
        args: ['/repo/tools/docket-chats/tests/fake-agent.mjs'],
        env: { FAKE_ACP_CONNECT_MCP: '1', FAKE_AGENT_EVENTS: `/home/worker/agent.jsonl` },
      },
      cwd,
      dispatch,
      machine,
      launchId,
      onUpdate: (...update) => seen.push(update),
      onLink: (event) => seen.push(event),
    });
    const session = await agent.newSession({ cwd, mcpServers: [bridge.mcpServer] });
    await bridge.ready();
    // Codex hands its MCP server nothing but this list.
    assert.deepEqual(bridge.mcpServer.env, [{ name: 'DOCKET_LAUNCH_ID', value: launchId }]);
    seen.push(
      first
        ? await bridge.call('claim_lead', { id: 'DKT-681', agent_label: 'made-up' })
        : await bridge.call('heartbeat', { run_id: RUN }),
      await agent.prompt({ ...session, prompt: [{ type: 'text', text: 'work' }] }),
      await on(({ pids, read }, l) => pids(l).map((pid) => read(pid, 'cmdline')), launchId),
    );
    const bridged = ({ find }, l) => find(l, 'remote-bridge.cjs') ?? null;
    assert.ok(await on(bridged, launchId), "Docket's own bridge belongs to the launch");
    if (first) await bridge.close();
    await adapter.teardown({ agent, dispatch, machine, reason: 'ended' });
    await bridge.close();
    assert.equal(await bridge.hasCredential(RUN), true, 'only finish takes it from the box');
    const answer = await adapter.finish({ dispatch, machine, launchId, generation: 1 });
    assert.deepEqual(answer, { ...CLEAN, launch_id: launchId });
    seen.push(answer);
    const saved = await adapter.savedRun({ dispatch });
    const copy = JSON.parse(await readFile(join(saved.store, `${RUN}.json`), 'utf8'));
    assert.equal(copy.token, tokens.at(-1), 'this PC holds the copy that Docket accepts');
    return { ...saved, agent };
  }
  const { run_id, ...options } = await launch('dp_journey:1:launch:1', true);
  const client = createRequire(import.meta.url)(bridgePath)(options);
  await client.call('park_run', { run_id });
  await client.close();
  assert.equal(tokens.length, 2, 'this PC bound the run again');
  await launch('dp_journey:1:launch:2', false);
  assert.ok(tokens.length > 2, 'the box bound it again');

  seen.push(
    await on(({ fs }) => fs.readFileSync('/home/worker/agent.jsonl', 'utf8')),
    await on(({ sh }, f) => sh(`grep -r '' ${f}`), folder),
    (await exec('docker', ['logs', host.name])).stderr,
  );
  for (const file of await readdir(host.root, { recursive: true, withFileTypes: true }))
    if (file.isFile() && file.name !== `${RUN}.json`)
      seen.push(await readFile(join(file.parentPath, file.name), 'utf8'));
  const text = JSON.stringify(seen);
  assert.ok(text.length > 1000);
  for (const secret of tokens) assert.equal(text.includes(secret), false);
}

/**
 * DKT-563: the loop of the runner takes one worker through a box that a made-up provider makes.
 * DKT-447 `limited`: its agent hits its usage limit, the run parks until the reset and the box goes.
 */
async function wholeRun(t, { host, on }, { limited = false, daytona } = {}) {
  const { baseUrl, calls: tools } = await madeUpDocket(t);
  const id = limited ? 'dp_limit' : 'dp_loop';
  // DKT-750: the made-up Docket's instance is in the name.
  const name = boxName(id, 'aaaaaaaa');
  const sshConfigPath = join(host.root, limited ? 'loop-config-limit' : 'loop-config');
  const known = await readFile(host.config, 'utf8');
  await writeFile(sshConfigPath, known.replace('Host docket-worker', `Host ${name}`));
  const cloud = join(host.root, limited ? 'cloud-limit' : 'cloud');
  const fake = [process.execPath, resolve('tools/docket-chats/tests/fake-cloud.mjs'), cloud];
  let config = { provider: 'made-up', target: '{name}', work_dir: '/home/worker/workers' };
  for (const kind of ['create', 'reach', 'setup', 'delete'])
    config[kind] = [...fake, kind, '{name}'];
  config.list = [...fake, 'list'];
  const home = join(host.root, limited ? 'loop-home-limit' : 'loop-home');
  if (daytona) {
    config = daytona.config;
    await saveProviderKey(home, 'daytona', daytona.key);
  }
  let action;
  let resting = false;
  await on(({ sh }, text) => sh(text, 'worker'), `git config --global ${GITHUB}`);
  const dispatch = { id, item_id: 'DKT-563', project_key: 'DKT', agent: 'fake' };
  const machine = { id: 'wm_box', kind: 'box', name: 'Box', provider: config.provider, config };
  const heard = [];
  const ends = [];
  let offered = true;
  let worked = false;
  const answers = {
    wait: () => (offered ? { dispatch, machine } : { dispatch: null, machine: null }),
    claim: () => {
      offered = false;
      const branch_hint = 'eps5000/dkt-563-loop';
      const workspace = { repository: 'eps5000/docket', base_ref: 'origin/main', branch_hint };
      return { dispatch, machine, workspace, lease_token: 'b'.repeat(64), box_name: name };
    },
    brief: () => ({ brief: 'Do the work' }),
    machines: () => ({ instance: 'aaaaaaaa', machines: [] }),
    messages: () => ({ messages: [] }),
    heartbeat: () => ({
      workers: [{ dispatch_id: dispatch.id, accepted: true }],
      instructions: action ? [{ dispatch_id: id, action }] : [],
    }),
  };
  let passed = 0;
  const agentEvents = `/home/worker/${id}-agent.jsonl`;
  const agent = { name: 'fake', command: 'node' };
  agent.args = ['/repo/tools/docket-chats/tests/fake-agent.mjs'];
  agent.env = { FAKE_ACP_CONNECT_MCP: '1', FAKE_AGENT_EVENTS: agentEvents };
  if (limited) {
    agent.env.FAKE_ACP_MODE = 'limit';
    agent.env.FAKE_ACP_LIMIT_FIXTURE = '/repo/tools/docket-chats/tests/fixtures/limits/claude.json';
  }
  const parked = () => tools.some((call) => call.name === 'park_run');
  const logs = [];
  const options = {
    log: (text) => logs.push(text),
    baseUrl,
    sshConfigPath,
    home,
    ...daytona?.options,
    hostCapability: 'made-up',
    workerBranchOwner: 'eps5000',
    bridgePath: await installClient(host.root),
    agents: [agent],
    boxes: true,
    clock: { now: () => Date.now() + passed },
    mcp: {
      call() {
        const state = resting || (limited && parked()) ? 'parked' : worked ? 'finished' : 'open';
        const runs = [{ run_id: RUN, state }];
        return { structuredContent: { item: { status: 'progress', runs } } };
      },
      close() {},
    },
    async fetchImpl(url, init) {
      const last = new URL(url).pathname.split('/').at(-1);
      const body = init.body && JSON.parse(init.body);
      if (!answers[last] || last === 'claim')
        heard.push(body.event ?? body.state ?? body.outcome ?? last);
      if (last === 'end') ends.push(body);
      return new Response(
        JSON.stringify(
          daytona && !worked && body?.state === 'starting'
            ? {
                machine: {
                  ...machine,
                  config: { ...config, work_dir: '/home/worker/replacement' },
                },
              }
            : (answers[last]?.() ?? {}),
        ),
      );
    },
  };
  let loop = createDispatchLoop(options);
  t.after(() => loop.close());
  await loop.waitForBoxes();
  await loop.dispatchOnce();
  await loop.waitForBoxes();
  if (daytona) assert.ok(heard.includes('working'), JSON.stringify({ heard, ends, logs }));
  // A limited agent's fact may follow at once; it comes after these five.
  assert.deepEqual((limited ? heard.slice(0, 5) : heard).toSorted(), [
    'claim',
    'created',
    'prepared',
    'session',
    'working',
  ]);
  const prompted = ({ fs }, file) => fs.readFileSync(file, 'utf8').includes('"prompt"');
  await until(() => on(prompted, agentEvents), 'the first prompt');
  if (daytona) {
    await daytona.work(id);
    const tick = async (next) => {
      action = next;
      passed += 60_000;
      await loop.heartbeat();
      await loop.waitForBoxes();
      action = undefined;
    };
    await tick('stop');
    resting = true;
    for (let i = 0; i < 8 && !heard.includes('parked'); i++) await tick();
    assert.ok(heard.includes('parked'), JSON.stringify({ heard, ends, logs }));
    const before = daytona.count();
    resting = false;
    await tick('wake');
    for (let i = 0; i < 12 && heard.filter((x) => x === 'working').length < 2; i++) await tick();
    assert.equal(
      heard.filter((x) => x === 'working').length,
      2,
      JSON.stringify({ heard, ends, logs }),
    );
    assert.ok(daytona.count() > before);
    assert.ok(tools.some((x) => x.name === 'claim_lead'));
    assert.ok(tools.some((x) => x.name === 'get_item'));
    assert.ok(tools.some((x) => x.name === 'add_note'));
    await loop.close();
    const beforeRestart = daytona.count();
    daytona.restart();
    passed += 61 * 60_000;
    worked = true;
    loop = createDispatchLoop(options);
    await loop.waitForBoxes();
    await tick();
    daytona.checkRestart();
    assert.ok(daytona.count() > beforeRestart, 'finish after JSON restart must refresh access');
  }
  if (limited) {
    await until(parked, 'the park until the reset');
    const park = tools.find((call) => call.name === 'park_run');
    assert.deepEqual(park.args.waiting_on, { until: '2030-01-01T01:00:00.000Z' });
  } else worked = true;
  // A parked box is listed again 5 minutes after its delete before it counts as gone.
  for (let minute = 0; minute < (limited ? 16 : 8); minute++) {
    passed += 60_000;
    await loop.heartbeat();
    await loop.waitForBoxes();
  }
  if (daytona) {
    assert.ok(
      heard.includes('ended') && heard.at(-1) === 'deleted',
      JSON.stringify({ heard, ends, logs }),
    );
    assert.ok(!JSON.stringify({ logs, ends }).includes('sc766tokenfixture'));
    assert.ok((await readFile(join(home, 'daytona-known-hosts'), 'utf8')).trim());
    return;
  }
  if (limited) {
    // The fact first, then the box loop's own park: parked, the box deleted, the dispatch kept.
    assert.deepEqual(heard.slice(5), ['limit', 'parked', 'deleted'], logs.join('\n'));
    assert.deepEqual(ends, []);
  } else {
    assert.deepEqual(heard.slice(5), ['ended', 'deleted']);
    // DKT-447: the agent's usage_update of $0.02, and no token count.
    assert.deepEqual(ends[0].usage, { cost_usd: 0.02 });
  }
  assert.deepEqual(await readdir(join(cloud, 'boxes')), []);
  const calls = (await readFile(join(cloud, 'calls'), 'utf8')).trim().split('\n');
  const made = ['list', `create ${name}`, `reach ${name}`, `setup ${name}`];
  assert.deepEqual(calls.slice(0, 4), made);
  assert.equal(calls.filter((call) => call === `delete ${name}`).length, 1);
}

/**
 * The way of SSH to the machine, through a process that notes itself and ssh. The connection whose
 * number is in "hang" never gets there.
 */
const GATE = `const fs = require('node:fs');
const [dir, host, port] = process.argv.slice(2);
fs.appendFileSync(dir + '/pids', process.pid + ' ' + process.ppid + '\\n');
const number = fs.readFileSync(dir + '/pids', 'utf8').trim().split('\\n').length;
if (number === Number(fs.readFileSync(dir + '/hang', 'utf8')))
  process.stdin.resume().on('end', () => process.exit());
else {
  const socket = require('node:net').connect(Number(port), host);
  process.stdin.pipe(socket).pipe(process.stdout);
  socket.on('close', () => process.exit()).on('error', () => process.exit(1));
}`;
/** What Git and SSH print, and whether it is a refusal of this repository. */
const GIT_ANSWERS = [
  [true, "remote: Repository not found.\nfatal: repository 'https://github.com/o/r/' not found"],
  [true, "fatal: Authentication failed for 'https://github.com/o/r/'"],
  [true, "fatal: could not read Username for 'https://github.com': terminal prompts disabled"],
  [true, 'git@github.com: Permission denied (publickey).'],
  [true, 'ERROR: Repository not found.'],
  [false, "fatal: unable to access 'https://o/r/': Could not resolve host: github.com"],
  [false, "fatal: unable to access 'https://o/r/': Failed to connect to github.com port 443"],
  [false, "fatal: unable to access 'https://o/r/': CONNECT tunnel failed, response 403"],
  [false, "fatal: unable to access 'https://o/r/': The requested URL returned error: 503"],
  [false, 'ssh: connect to host github.com port 22: Connection timed out'],
  [false, 'Host key verification failed.'],
  [false, 'something new'],
];
/** How the runner calls each step that has a stop signal. */
const STOPPED = {
  prepare: ({ adapter, dispatch, ...args }) => {
    const workspace = { repository: '/srv/origin.git', base_ref: 'origin/main' };
    workspace.branch_hint = 'eps5000/stopped';
    return adapter.prepare({
      ...args,
      dispatch: { ...dispatch, id: `${dispatch.id}p` },
      workspace,
    });
  },
  markBox: ({ adapter, ...args }) => adapter.markBox(args),
  openBridge: ({ adapter, ...args }) => adapter.openBridge(args),
  start: ({ adapter, ...args }) =>
    adapter.start({
      ...args,
      agentConfig: { name: 'fake', command: 'sh', args: ['-c', AGENTS.normal] },
      onUpdate() {},
      onLink() {},
    }),
  finish: ({ adapter, ...args }) => adapter.finish(args),
};
/** Stops the step at its n-th connection. False once it needs fewer than that. */
async function stopAt(t, { host, box, bridgePath }, step, n) {
  const x = await box('worker');
  // It names a port that only root may use. A start needs the file.
  if (step === 'openBridge') await x.change(`rm ${x.folder}/bridge.json`);
  const dir = await mkdtemp(join(host.root, 'gate-'));
  await writeFile(join(dir, 'hang'), String(n));
  const sshConfigPath = join(dir, 'config');
  const way = `node ${join(host.root, 'gate.cjs')} ${dir} %h %p`.replaceAll('\\', '/');
  const hosts = host.config.replaceAll('\\', '/');
  await writeFile(sshConfigPath, `Include ${hosts}\nHost *\n  ProxyCommand ${way}\n`);
  const paths = { sshConfigPath, bridgePath, home: host.root };
  const adapter = createSshAdapter({ ...paths, baseUrl: 'http://127.0.0.1:9', ...MACHINE });
  const pids = async () =>
    ((await readFile(join(dir, 'pids'), 'utf8').catch(() => '')).match(/\d+/g) || []).map(Number);
  const lives = (pid) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  t.after(async () => {
    for (const pid of (await pids()).filter(lives)) process.kill(pid, 'SIGKILL');
    await adapter.close();
  });
  const stop = new AbortController();
  const { dispatch, machine, cwd, launchId } = x;
  const args = { adapter, dispatch, machine, cwd, launchId, generation: 3, signal: stop.signal };
  let answer;
  const asked = STOPPED[step](args).then(
    (value) => (answer = { value }),
    (error) => (answer = { error }),
  );
  await until(async () => answer || (await pids()).length === 2 * n, `connection ${n}`, 30_000);
  if (answer) {
    assert.equal(answer.error, undefined);
    await answer.value?.close?.();
    return false;
  }
  stop.abort();
  const limit = new Promise((done) => setTimeout(done, 5_000));
  await Promise.race([asked, limit]);
  assert.ok(answer, `${step} goes on after a stop at connection ${n}`);
  assert.ok(answer.error || answer.value.result === 'unclear', JSON.stringify(answer.value));
  await Promise.race([until(async () => !(await pids()).some(lives), 'the end of ssh'), limit]);
  assert.deepEqual((await pids()).filter(lives), [], `${step}, connection ${n}`);
  return true;
}

test('a launch on a cloud box', { concurrency: 10, timeout: 120_000 }, async (t) => {
  const { host, on, adapter, box } = await boxes(t);

  async function row(user, step, event, links, left, finish, copy) {
    const x = await box(user);
    await STEPS[step](x);
    await EVENTS[event](x);
    if (left !== undefined) assert.equal((await x.pids()) > 0, left, 'processes before finish');
    const first = x.first && (await x.first);
    if (first) assert.deepEqual(first, { ...CLEAN, launch_id: x.launchId });
    const expected = { ...finish, launch_id: x.launchId };
    assert.deepEqual(await x.finish(), expected);
    assert.deepEqual(await x.finish(), expected, 'a second time');
    assert.equal(await x.pids(), 0);
    await x.pending;
    assert.equal(await x.pcCopy(), token(copy));
    const heard = x.links.filter((one) => one.state !== 'heard');
    if (links === ANY) assert.equal(heard.length, 1);
    else
      assert.deepEqual(
        heard,
        links.map((state) => ({ state, launch_id: x.launchId })),
      );
    if (event === 'newer launch') {
      assert.ok(await x.pids(`${x.launchId}1`), 'the newer launch goes on');
      assert.equal((await x.boxCopy()).token, token(2));
      assert.equal((await x.finish(`${x.launchId}1`)).clean, true);
    }
    assert.equal(await x.boxCopy(), null, 'the only copy is on this PC');
  }
  const alone = (event) => event === 'answer lost';
  await Promise.all(
    ['root', 'worker'].flatMap((user) =>
      TABLE.filter(([, event]) => !alone(event)).map(([step, event, ...rest]) =>
        t.test(`${user}: ${step}, ${event}`, () => row(user, step, event, ...rest)),
      ),
    ),
  );

  await Promise.all(
    WORK.map(([name, change, clean]) =>
      t.test(`work: ${name}`, async () => {
        const x = await box('worker', { mark: false });
        const second = `${x.dispatch.id}-second`;
        const url = clean === 'origin_changed' ? null : change.replaceAll('$PWD2', second);
        if (url) await x.change(url);
        const { dispatch, machine } = x;
        assert.equal((await adapter.markBox({ dispatch, machine, generation: 3 })).result, 'done');
        if (!url && change) await x.change(change);
        const answer = await x.finish();
        assert.equal(answer.clean, clean === true, JSON.stringify(answer));
        assert.equal(answer.stopped, true);
        assert.equal(answer.result, clean === 'unclear' ? 'unclear' : 'done');
        if (typeof clean === 'string' && clean !== 'unclear') assert.equal(answer.reason, clean);
        assert.equal(
          await on(({ fs }, file) => fs.existsSync(file), `${x.cwd}/../ran-${dispatch.id}`),
          false,
          'no program of the worker ran',
        );
      }),
    ),
  );

  await t.test('finish works only on the box of its launch', async () => {
    const x = await box('worker');
    const { dispatch, machine } = x;
    assert.equal((await adapter.markBox({ dispatch, machine, generation: 4 })).result, 'refused');
    await x.start();
    const other = await x.finish(x.launchId, 4);
    assert.deepEqual([other.result, other.stopped, other.clean], ['refused', false, false]);
    assert.ok(await x.pids(), 'another box is left alone');
    const unmarked = await box('worker', { mark: false });
    assert.equal((await unmarked.finish()).result, 'unclear');
    const unreachable = { ...machine, config: { ...machine.config, target: 'no-such-host' } };
    const lost = await adapter.finish({
      dispatch,
      machine: unreachable,
      launchId: x.launchId,
      generation: 3,
    });
    assert.deepEqual([lost.result, lost.stopped], ['unclear', false]);
  });

  await t.test('a credential that is missing or not saved', async () => {
    const x = await box('worker');
    await running(x);
    await x.boxCopy(`{"token":"${token(9)}`);
    const broken = await x.finish();
    assert.deepEqual([broken.result, broken.stopped, broken.clean], ['unclear', true, false]);
    assert.equal(broken.reason, 'credential_not_saved', 'unclear, so that the core asks again');
    assert.equal(await x.pcCopy(), token(1), 'the old copy stays');
    await assert.rejects(
      x.start('normal', `${x.launchId}1`),
      (error) => !/made-up/.test(inspect(error, { depth: 9 })) && /unreadable/.test(error.message),
    );
    const copy = { run_id: RUN, item_id: 'DKT-681', token: token(3) };
    await x.on(
      ({ fs, sh }, a) =>
        fs.writeFileSync(sh(`ls ${a.folder}/resume/*/*.json`).trim(), JSON.stringify(a.copy)),
      { ...x, copy },
    );
    // The next launch first brings back what the last finish could not save.
    await x.start('normal', `${x.launchId}2`);
    assert.equal((await x.boxCopy()).token, token(3));
    assert.equal(await x.pcCopy(), token(3));
    await x.on(({ sh }, a) => sh(`rm ${a.folder}/resume/*/*.json`), x);
    const ended = await x.finish(`${x.launchId}2`);
    assert.deepEqual([ended.clean, ended.run_id], [true, null], 'the worker ended its run');
    assert.equal(await x.pcCopy(), null);
    await writeFile(join(x.pc, 'current.json'), '{');
    const unreadable = await x.finish();
    assert.deepEqual([unreadable.result, unreadable.clean], ['unclear', false]);
  });

  await t.test(
    'the work check of the sweep and the push turn stops nothing and moves no credential (DKT-527)',
    async () => {
      const x = await box('worker');
      await running(x);
      const { dispatch, machine } = x;
      // A run copy from before launch IDs: a finish of any launch would take it; this check must not.
      const runCopy = () =>
        x.on(
          ({ fs }, a) => {
            const file = `${a.folder}/run-copy.json`;
            if (!fs.existsSync(file)) return null;
            const { launch_id: _launch, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (a.strip) fs.writeFileSync(file, JSON.stringify(older));
            return older;
          },
          { ...x, strip: true },
        );
      const older = await runCopy();
      assert.ok(older, 'the box has its run copy while the worker runs');
      const [pids, boxCopy, pcCopy] = [await x.pids(), await x.boxCopy(), await x.pcCopy()];
      assert.ok(boxCopy, 'the box has its copy while the worker runs');
      assert.deepEqual(await adapter.checkWork({ dispatch, machine }), { clean: true });
      assert.deepEqual(
        [await x.pids(), await x.boxCopy(), await x.pcCopy()],
        [pids, boxCopy, pcCopy],
        'the worker goes on with its credential where it was',
      );
      assert.deepEqual(await runCopy(), older, 'the run copy stays');
      const unreachable = { ...machine, config: { ...machine.config, target: 'no-such-host' } };
      await assert.rejects(adapter.checkWork({ dispatch, machine: unreachable }));
    },
  );

  await t.test('a finish that is repeated leaves the newer copy of this PC alone', async () => {
    const x = await box('worker');
    await running(x);
    // The credential is saved here, and then the box can't clear its copy or check the work.
    await x.change(`chmod 500 ${x.folder}`);
    const first = await x.finish();
    assert.deepEqual([first.result, first.reason], ['unclear', 'work_not_checked']);
    assert.equal(await x.pcCopy(), token(2));
    assert.equal((await x.boxCopy()).token, token(2), 'the box still has its copy');
    const file = join((await adapter.savedRun(x)).store, `${RUN}.json`);
    const bound = { ...JSON.parse(await readFile(file, 'utf8')), token: token(5) };
    await writeFile(file, JSON.stringify(bound));
    await x.change(`chmod 700 ${x.folder}`);
    assert.deepEqual(await x.finish(), { ...CLEAN, launch_id: x.launchId });
    assert.equal(await x.pcCopy(), token(5));
  });

  await t.test(
    'a file that Windows holds for a moment is still saved',
    { skip: process.platform !== 'win32' && 'only Windows refuses to replace an open file' },
    async () => {
      const x = await box('worker');
      await running(x);
      const open = `$f=[IO.File]::Open('${join(x.pc, 'current.json')}','Open','Read','Read');'held';Start-Sleep 60`;
      const holder = spawn('powershell', ['-NoProfile', '-Command', open]);
      await once(holder.stdout, 'data');
      const answer = x.finish();
      const saving = async () =>
        (await readdir(x.pc)).some((name) => /^current\.json\..*tmp$/.test(name));
      await until(saving, 'the save').finally(() => setTimeout(() => holder.kill(), 300));
      assert.deepEqual(await answer, { ...CLEAN, launch_id: x.launchId });
      assert.equal(await x.pcCopy(), token(2));
    },
  );

  await t.test('the runner is killed', async () => {
    const x = await box('worker');
    const config = { sshConfigPath: host.config, home: host.root, ...MACHINE };
    const agentConfig = { name: 'fake', command: 'sh', args: ['-c', AGENTS.normal] };
    const { dispatch, machine, cwd, launchId } = x;
    const start = { agentConfig, cwd, dispatch, machine, launchId };
    const module = new URL('../lib/workers/ssh.mjs', import.meta.url).href;
    const code = `import { createSshAdapter } from ${JSON.stringify(module)};
      await createSshAdapter(${JSON.stringify(config)}).start({ ...${JSON.stringify(start)}, onUpdate() {} });
      console.log('started');`;
    const runner = spawn(process.execPath, ['--input-type=module', '-e', code], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await once(runner.stdout, 'data');
    assert.ok(await x.pids());
    runner.kill('SIGKILL');
    await gone(x);
    assert.equal((await x.finish()).clean, true);
  });

  await t.test('a real run moves between this PC and a box, and its credential stays private', () =>
    journey(t, { host, on }),
  );

  await t.test('the loop takes one worker through a box, and the box is deleted', () =>
    wholeRun(t, { host, on }),
  );

  await t.test('a box worker at its usage limit parks until the reset, and its box goes', () =>
    wholeRun(t, { host, on }, { limited: true }),
  );

  await t.test('prepare says whether Git refused, or only the machine', async () => {
    const x = await box('worker', { mark: false });
    const workspace = { base_ref: 'origin/main', branch_hint: 'eps5000/no' };
    const dispatch = { ...x.dispatch, id: 'dp_refused' };
    const prepare = (repository, machine) =>
      adapter.prepare({ dispatch, machine, workspace: { ...workspace, repository } });
    await assert.rejects(prepare('/srv/none.git', x.machine), { refusedByGit: true });
    const gone = { ...x.machine, config: { ...x.machine.config, target: 'no-such-host' } };
    await assert.rejects(prepare('/srv/origin.git', gone), (error) => !error.refusedByGit);
    // Real answers, through the real Git: an ssh of ours gives them, in English only if asked to.
    const git = (text) => on(({ sh }, command) => sh(command, 'worker'), text);
    await git(`cat > ~/answer <<'END'
[ "$LC_ALL" = C ] || { echo 'fatal: Nein'; exit 1; } >&2
cat ~/answer.txt >&2; exit 1
END
git config --global core.sshCommand 'sh ~/answer'
git config --global url.ssh://box/.insteadOf https://github.com/nobody/`);
    for (const [refused, text] of GIT_ANSWERS) {
      await git(`cat > ~/answer.txt <<'END'\n${text}\nEND`);
      await assert.rejects(prepare('nobody/recipes', x.machine), (error) => {
        assert.equal(error.refusedByGit, refused, text);
        return /could not get nobody\/recipes/.test(error.message);
      });
    }
    await git('git config --global --unset core.sshCommand');
  });

  const bridgePath = await installClient(host.root);
  await writeFile(join(host.root, 'gate.cjs'), GATE);
  const { mock } = t.mock.method(globalThis, 'setTimeout');
  await Promise.all(
    Object.keys(STOPPED).map((step) =>
      t.test(`a stopped ${step} ends within 5 seconds and leaves no SSH process`, async () => {
        let n = 1;
        while (await stopAt(t, { host, box, bridgePath }, step, n)) n++;
        assert.ok(n > 1, 'it never used SSH');
      }),
    ),
  );

  const limits = mock.calls.filter((one) => one.arguments[1] === 15_000).map((one) => one.result);
  assert.ok(limits.length && limits.every((timer) => timer._destroyed), 'a tunnel keeps its timer');

  // From here on one at a time: a hidden process makes every other launch on the box unclear.
  for (const user of ['root', 'worker'])
    for (const [step, event, ...rest] of TABLE.filter((one) => alone(one[1])))
      await t.test(`${user}: ${step}, ${event}`, () => row(user, step, event, ...rest));

  for (const user of ['root', 'worker'])
    await t.test(`${user}: a process that hides its environment`, async () => {
      const x = await box(user);
      await x.start();
      // Every user may start ssh-agent, and it lets nobody read its memory.
      const hide = `env DOCKET_LAUNCH_ID=${x.launchId} ssh-agent -a ${x.folder}/agent.sock`;
      const ssh = ['-F', host.config, '-T', x.machine.config.target];
      await exec('ssh', [...ssh, hide]);
      // Codex's second try begins after the hidden process. It ends at once, and only itself.
      const again = `node ${x.folder}/remote-agent.cjs ${x.folder}/agent.json </dev/null`;
      await assert.rejects(exec('ssh', [...ssh, `env DOCKET_LAUNCH_ID=${x.launchId} ${again}`]), {
        code: 1,
      });
      assert.equal(x.agent.alive(), true);
      const hidden = await x.finish();
      assert.deepEqual([hidden.result, hidden.stopped, hidden.clean], ['unclear', false, false]);
      assert.equal(await x.pids(), 1, 'all others are stopped');
      // An older launch of another user is no reason for doubt, nor is one before a restart.
      const other = await box(user === 'root' ? 'worker' : 'root');
      await other.start();
      assert.equal((await other.finish()).clean, true);
      await on(({ fs }, a) => {
        const name = fs.readdirSync(`${a.folder}/launches`).find((one) => /started/.test(one));
        const file = `${a.folder}/launches/${name}`;
        const trace = JSON.parse(fs.readFileSync(file));
        fs.writeFileSync(file, JSON.stringify({ ...trace, boot_id: 'the-boot-before' }));
      }, x);
      assert.equal((await x.finish()).clean, true, 'nothing outlives a restart');
      await on(({ sh }) => sh('kill -9 $(pidof ssh-agent)'));
    });
});

/** DKT-451: a Git server on the machine that answers only to the made-up token (by its hash). */
const GIT_HTTP = `const http = require('node:http');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const expected = require('node:fs').readFileSync('/srv/http/expected', 'utf8').trim();
http.createServer((req, res) => {
  const auth = createHash('sha256').update(req.headers.authorization || '').digest('hex');
  if (auth !== expected) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' });
    return res.end();
  }
  const url = new URL(req.url, 'http://git');
  const env = { ...process.env, GIT_PROJECT_ROOT: '/srv/http', GIT_HTTP_EXPORT_ALL: '1',
    PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method,
    CONTENT_TYPE: req.headers['content-type'] || '', REMOTE_ADDR: '127.0.0.1' };
  const cgi = spawn('git', ['http-backend'], { env });
  req.pipe(cgi.stdin);
  let head = Buffer.alloc(0);
  let sent = false;
  cgi.stdout.on('data', (chunk) => {
    if (sent) return res.write(chunk);
    head = Buffer.concat([head, chunk]);
    const text = head.toString('latin1');
    const end = text.search(/\\r?\\n\\r?\\n/);
    if (end < 0) return;
    let status = 200;
    for (const line of text.slice(0, end).split(/\\r?\\n/)) {
      const [name, ...value] = line.split(':');
      if (name.toLowerCase() === 'status') status = parseInt(value.join(':'), 10);
      else res.setHeader(name, value.join(':').trim());
    }
    res.writeHead(status);
    sent = true;
    res.write(head.subarray(text.slice(0, end).length + text.slice(end).match(/^\\r?\\n\\r?\\n/)[0].length));
  });
  cgi.stdout.on('end', () => res.end());
}).listen(8471, '127.0.0.1');
`;

test(
  'DKT-451: a remote worker gets its sign-in and GitHub token for one launch, in its private folder',
  { timeout: 180_000 },
  async (t) => {
    // The token's host stands for https://github.com; 8472 is any other host.
    const { host, on, adapter, box } = await boxes(t, { gitHost: 'http://127.0.0.1:8471' });
    const { createCredentials } = await import('../lib/workers/credentials.mjs');
    const TOKEN = `github_pat_${'Made0Up'.repeat(8)}`;
    const SIGNED = 'made-up-refresh-token-of-this-pc-0001';
    const basic = 'Basic ' + Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    const { createHash } = await import('node:crypto');
    await writeFile(join(host.root, 'git-http.cjs'), GIT_HTTP);
    await on(
      ({ sh, fs }, a) => {
        sh('mkdir -p /srv/http && git clone -q --bare /srv/origin.git /srv/http/private.git');
        fs.writeFileSync('/srv/http/expected', a.hash);
        sh('nohup node /workspace/git-http.cjs >/dev/null 2>&1 &');
        // Another host: it notes what each request says to sign in with, and asks for a password.
        fs.writeFileSync(
          '/srv/other.cjs',
          `require('node:http').createServer((req, res) => {
            require('node:fs').appendFileSync('/srv/other-auth', (req.headers.authorization || 'none') + '\\n');
            res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="other"' }).end();
          }).listen(8472, '127.0.0.1');`,
        );
        sh('nohup node /srv/other.cjs >/dev/null 2>&1 &');
        // A machine whose Git keeps every password it is given, unless it is told not to.
        sh(
          'git config --global url.http://127.0.0.1:8471/private.git.insteadOf https://github.com/eps5000/private.git && git config --global credential.helper store',
          'worker',
        );
      },
      { hash: createHash('sha256').update(basic).digest('hex') },
    );
    // This PC: a made-up Codex sign-in, read by the runner's own code.
    const pc = await mkdtemp(join(tmpdir(), 'dkt451-pc-'));
    t.after(() => rm(pc, { recursive: true, force: true }));
    await mkdir(join(pc, '.codex'));
    const auth = JSON.stringify({ tokens: { refresh_token: SIGNED } });
    await writeFile(join(pc, '.codex', 'auth.json'), auth);
    const credentials = createCredentials({ home: pc, homedir: pc, env: {} });
    const codex = {
      name: 'Codex',
      command: 'npx',
      args: ['@agentclientprotocol/codex-acp@2.12.0'],
    };
    const signIn = await credentials.signIn(codex);
    /** Every file that holds either secret, outside the given folder, where Git, the agent or a log could write. */
    const leaks = (inside = '/nowhere') =>
      on(
        ({ sh }, a) =>
          sh(
            `for s in "${a.token}" "${a.signed}"; do grep -rlsF -D skip -- "$s" /home /root /tmp /var /etc /srv /opt /run /dev/shm || true; done`,
          )
            .split('\n')
            .filter((file) => file && !file.startsWith(a.inside + '/')),
        { token: TOKEN, signed: SIGNED, inside },
      );
    const exists = (file) => on(({ fs }, f) => fs.existsSync(f), file);

    await t.test('on an SSH machine', async () => {
      const work = '/home/worker/workers';
      const machine = {
        id: 'wm_ssh',
        kind: 'ssh',
        config: { target: hostOf('worker'), work_dir: work },
      };
      const workspace = {
        repository: 'eps5000/private',
        base_ref: 'origin/main',
        branch_hint: 'eps5000/dkt-451-private',
      };
      const without = { id: 'dp_no_token', item_id: 'DKT-451', project_key: 'GF' };
      await assert.rejects(adapter.prepare({ dispatch: without, workspace, machine }), {
        message: /could not get eps5000\/private/,
      });
      const dispatch = { id: 'dp_cred_ssh', item_id: 'DKT-451', project_key: 'DKT' };
      const folder = `${work}/.docket-runner/${dispatch.id}`;
      const cwd = await adapter.prepare({ dispatch, workspace, machine, token: TOKEN });
      assert.deepEqual(await leaks(), [], 'the clone kept the token nowhere');
      // A stop during the copy fails it, and the end removes whatever arrived.
      const stopped = { ...dispatch, id: 'dp_cred_stopped' };
      const stop = new AbortController();
      const copy = adapter.handOver({
        dispatch: stopped,
        machine,
        signIn,
        token: TOKEN,
        signal: stop.signal,
      });
      setImmediate(() => stop.abort());
      await assert.rejects(copy);
      // Nothing is written outside the private folder, nor through a link in it.
      const bad = (files) =>
        adapter.handOver({ dispatch: stopped, machine, signIn: { ...signIn, files }, token: null });
      const refused = { code: 'remote_command_failed' }; // at once, not by a timeout
      await assert.rejects(bad({ '../../../outside': signIn.files['auth.json'] }), refused);
      const into = `${work}/.docket-runner/${stopped.id}/sign-in`;
      await on(
        ({ sh }, d) =>
          sh(`mkdir -p ${d} /tmp/elsewhere; ln -s /tmp/elsewhere ${d}/codex`, 'worker'),
        into,
      );
      await assert.rejects(bad(signIn.files), refused);
      const written = await on(
        ({ fs }, w) => [
          fs.existsSync(`${w}/.docket-runner/outside`),
          fs.readdirSync('/tmp/elsewhere'),
        ],
        work,
      );
      assert.deepEqual(written, [false, []]);
      await adapter.teardown({ dispatch: stopped, machine, reason: 'ended' });
      assert.equal(await exists(`${work}/.docket-runner/${stopped.id}`), false);

      // As the bridge does for the runner: the hand-over and the start name one launch.
      const launchId = 'ssh_dkt451';
      await adapter.handOver({ dispatch, machine, launchId, signIn, token: TOKEN });
      const seen = `${work}/seen-${dispatch.id}`;
      const agent = await adapter.start({
        agentConfig: {
          name: 'Codex',
          command: 'sh',
          args: [
            '-c',
            `{ printf '%s\\n' "$CODEX_HOME"; test -n "$GH_TOKEN" && echo token; grep -q oauth_token "$GH_CONFIG_DIR/hosts.yml" && echo gh; git ls-remote http://127.0.0.1:8472/other.git >/dev/null 2>&1; git ls-remote https://github.com/eps5000/private.git refs/heads/main >/dev/null && echo git; } > ${seen}; ${fakeAgent}`,
          ],
        },
        cwd,
        dispatch,
        machine,
        launchId,
        onUpdate: () => {},
      });
      t.after(() => agent.close().catch(() => {}));
      const lines = await until(
        () =>
          on(
            ({ fs }, f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim().split('\n'),
            seen,
          ),
        'the agent',
      );
      assert.deepEqual(
        lines,
        [`${folder}/sign-in/codex`, 'token', 'gh', 'git'],
        'the agent signs in, and gh and Git have the token',
      );
      const copied = await on(
        ({ fs }, f) => ({ text: fs.readFileSync(f, 'utf8'), mode: fs.statSync(f).mode & 0o777 }),
        `${folder}/sign-in/codex/auth.json`,
      );
      assert.deepEqual(copied, { text: auth, mode: 0o600 });
      assert.deepEqual(await leaks(folder), [], 'only the private folder holds them');
      assert.equal(await exists('/home/worker/.git-credentials'), false);
      // Git asked the other host too, and gave it no token.
      const other = await on(({ fs }) => fs.readFileSync('/srv/other-auth', 'utf8'));
      assert.deepEqual([...new Set(other.trim().split('\n'))], ['none'], 'no other host gets it');

      // A park keeps the run's folder, and the sign-in and token go, without the caller waiting.
      // The next hand-over waits for that wipe, so the wipe can't take the new copy.
      await adapter.teardown({ agent, dispatch, machine, cwd, reason: 'parked' });
      await adapter.handOver({ dispatch, machine, signIn, token: TOKEN });
      assert.equal(await exists(`${folder}/sign-in/codex/auth.json`), true, 'the new copy stays');
      await adapter.teardown({ dispatch, machine, cwd, reason: 'parked' });
      await until(async () => !(await exists(`${folder}/sign-in`)), 'the wipe');
      assert.equal(await exists(`${folder}/secrets.json`), false);
      assert.equal(
        await exists(`${folder}/remote-agent.cjs`),
        true,
        'the folder stays for the wake',
      );
      assert.deepEqual(await leaks(), []);
      await adapter.teardown({ dispatch, machine, cwd, reason: 'ended' });
      assert.equal(await exists(folder), false);
    });

    await t.test('on a box that is kept', async () => {
      const x = await box('worker');
      await adapter.handOver({ ...x, launchId: x.launchId, signIn, token: TOKEN });
      await running(x);
      assert.equal(await exists(`${x.folder}/sign-in/codex/auth.json`), true);
      assert.deepEqual(await leaks(x.folder), []);
      await x.change('echo $PWD > new.txt');
      const kept = await x.finish();
      assert.deepEqual([kept.stopped, kept.clean], [true, false], 'the box is kept');
      assert.equal(await exists(`${x.folder}/sign-in`), false, 'the kept box has no sign-in');
      assert.equal(await exists(`${x.folder}/secrets.json`), false);
      assert.deepEqual(await leaks(), [], 'nothing of either is left on the box');
    });

    await t.test("on a box whose origin needs the token, finish's Git has it", async () => {
      const x = await box('worker', { mark: false });
      await x.change('git remote set-url origin https://github.com/eps5000/private.git');
      await adapter.markBox({ dispatch: x.dispatch, machine: x.machine, generation: 3 });
      await adapter.handOver({ ...x, launchId: x.launchId, signIn: null, token: TOKEN });
      await running(x);
      const done = await adapter.finish({ ...x, generation: 3, token: TOKEN });
      assert.deepEqual([done.stopped, done.clean, done.reason], [true, true, undefined]);
      assert.deepEqual(await leaks(), [], 'the fetch kept the token nowhere');
    });

    await t.test(
      "on a box whose origin needs the token, the work check has it; without it the work can't be read (DKT-527)",
      async () => {
        const x = await box('worker', { mark: false });
        await x.change('git remote set-url origin https://github.com/eps5000/private.git');
        await adapter.markBox({ dispatch: x.dispatch, machine: x.machine, generation: 3 });
        await adapter.handOver({ ...x, launchId: x.launchId, signIn: null, token: TOKEN });
        await running(x);
        const { dispatch, machine } = x;
        // The push turn: the agent still works, so its token stays.
        assert.deepEqual(await adapter.checkWork({ dispatch, machine, token: TOKEN }), {
          clean: true,
        });
        assert.notDeepEqual(await leaks(), [], 'the running agent keeps its token');
        assert.deepEqual(await leaks(x.folder), [], 'the check kept the token nowhere else');
        assert.deepEqual(await adapter.checkWork({ dispatch, machine }), {
          clean: false,
          reason: 'origin_unreachable',
        });
        // The sweep, after the end: the box's secrets go after the check.
        assert.deepEqual(await adapter.checkWork({ dispatch, machine, token: TOKEN, wipe: true }), {
          clean: true,
        });
        assert.deepEqual(await leaks(), [], 'nothing of the token is left on the box');
      },
    );

    // close() waits for a wipe under way.
    const work = '/home/worker/workers';
    const machine = {
      id: 'wm_ssh',
      kind: 'ssh',
      config: { target: hostOf('worker'), work_dir: work },
    };
    const last = { id: 'dp_cred_close', item_id: 'DKT-451', project_key: 'DKT' };
    await adapter.handOver({ dispatch: last, machine, signIn, token: TOKEN });
    await adapter.teardown({ dispatch: last, machine, reason: 'parked' });
    await adapter.close();
    assert.equal(await exists(`${work}/.docket-runner/${last.id}/sign-in`), false);
  },
);

// Observe even short-lived SSH installation commands. Only report the surface
// that failed, never the fixture key, command lines or environment values.
function observeLink(t) {
  const commands = [];
  const logs = [];
  const launch = ChildProcess.prototype.spawn;
  t.mock.method(ChildProcess.prototype, 'spawn', function (options) {
    const result = launch.call(this, options);
    if (options.file === 'ssh' || options.file === process.execPath) {
      assert.ok(Array.isArray(options.envPairs) && options.envPairs.length > 0);
      commands.push({ file: options.file, args: options.args, env: options.envPairs });
      this.stderr?.on('data', (chunk) => logs.push(chunk.toString()));
    }
    return result;
  });
  for (const output of [process.stdout, process.stderr]) {
    const write = output.write;
    t.mock.method(output, 'write', function (chunk, ...rest) {
      logs.push(chunk.toString());
      return write.call(this, chunk, ...rest);
    });
  }
  return {
    log: (text) => logs.push(text),
    async check(host, key) {
      assert.ok(/^[a-zA-Z0-9_-]{43}$/.test(key));
      const ssh = commands.filter((command) => command.file === 'ssh');
      assert.ok(ssh.some((command) => command.args.at(-1) === 'node -'));
      assert.ok(ssh.some((command) => command.args.at(-1).includes('node -e')));
      assert.ok(commands.some((command) => command.file === process.execPath));
      const sshd = await exec('docker', ['logs', host.name]);
      assert.ok(sshd.stderr.includes('Accepted publickey'));
      for (const [surface, values] of [
        ['runner arguments', [...process.execArgv, ...process.argv]],
        ['SSH arguments', ssh.flatMap((command) => command.args)],
        ['child environments', commands.flatMap((command) => command.env)],
        ['runner and SSH logs', [logs.join(''), sshd.stdout, sshd.stderr]],
      ])
        assert.equal(values.join('\n').includes(key), false, surface);
    },
  };
}

for (const stream of [false, true]) {
  test(`DKT-767 ticket and note over ${stream ? 'stdio without forwarding' : 'default reverse forwarding'}`, async (t) => {
    const host = await sshd(t, { noForward: stream });
    const presets = join(host.root, 'providers.json');
    await writeFile(
      presets,
      JSON.stringify({
        test: { config: { provider: 'fixture', ...(stream ? { docket_link: 'stream' } : {}) } },
      }),
    );
    if (stream)
      await writeFile(join(host.root, 'provider-hosts'), await readFile(host.config), {
        mode: 0o600,
      });
    const seen = [];
    const docket = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const rpc = body ? JSON.parse(body) : null;
      seen.push([req.url, rpc?.params, req.headers['x-docket-gateway-key']]);
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc?.id,
          result: rpc?.params.name === 'get_item' ? { title: 'Ticket' } : { saved: true },
        }),
      );
    });
    docket.listen(0, '127.0.0.1');
    await once(docket, 'listening');
    t.after(() => docket.close());
    const observed = observeLink(t);
    const adapter = createSshAdapter({
      log: observed.log,
      home: host.root,
      sshConfigPath: stream ? undefined : host.config,
      bridgePath: await installClient(host.root),
      baseUrl: `http://127.0.0.1:${docket.address().port}`,
    });
    t.after(() => adapter.close());
    const machine = {
      config: {
        target: 'docket-test',
        work_dir: '/workspace/workers',
        docket_link: await docketLink({ provider: 'fixture' }, presets),
      },
    };
    const bridge = await adapter.openBridge({ machine, dispatch: { id: 'dp_link' } });
    let key;
    try {
      const spec = await exec('docker', [
        'exec',
        host.name,
        'cat',
        '/workspace/workers/.docket-runner/dp_link/proxy.json',
      ]);
      key = JSON.parse(spec.stdout).key;
      await exec(process.execPath, ['-e', 'process.exitCode = 0']);
      assert.equal(Boolean(bridge.remoteForwardPort), !stream);
      async function worker() {
        const { readFile } = await import('node:fs/promises');
        const { proxyPort, proxyKey } = JSON.parse(
          await readFile('/workspace/workers/.docket-runner/dp_link/bridge.json', 'utf8'),
        );
        const url = `http://127.0.0.1:${proxyPort}/${proxyKey}`;
        async function call(name, args) {
          const response = await fetch(url + '/mcp', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name, arguments: args },
            }),
          });
          return (await response.json()).result;
        }
        const item = await call('get_item', { id: 'DKT-767' });
        const note = await call('add_note', { id: 'DKT-767', text: item.title });
        const statuses = await Promise.all(
          ['/agent/changes/wait?after=1', '/api/workers', '/mcp?other=1', '/'].map(
            async (path) => (await fetch(url + path)).status,
          ),
        );
        console.log(JSON.stringify([item, note, statuses]));
      }
      const source = `(${worker.toString()})();`;
      const { stdout } = await exec('docker', ['exec', host.name, 'node', '-e', source], {
        timeout: 15000,
      });
      assert.deepEqual(JSON.parse(stdout), [
        { title: 'Ticket' },
        { saved: true },
        [200, 403, 403, 403],
      ]);
      assert.deepEqual(seen, [
        ['/mcp', { name: 'get_item', arguments: { id: 'DKT-767' } }, undefined],
        ['/mcp', { name: 'add_note', arguments: { id: 'DKT-767', text: 'Ticket' } }, undefined],
        ['/agent/changes/wait?after=1', undefined, undefined],
      ]);
    } finally {
      await bridge.close();
    }
    await observed.check(host, key);
  });
}

test(
  'DKT-768 stream recovers both SSH ends and reports sustained loss',
  { timeout: 110_000 },
  async (t) => {
    const host = await sshd(t, { noForward: true });
    const on = control(t, host.name);
    const launchId = 'dp_relay:1:launch:7';
    const commands = [];
    const ports = [];
    const spawnChild = ChildProcess.prototype.spawn;
    t.mock.method(ChildProcess.prototype, 'spawn', function (options) {
      const result = spawnChild.call(this, options);
      if (options.file === 'ssh' && options.args.at(-1).includes('DOCKET_LAUNCH_ID=' + launchId)) {
        commands.push(this);
        let line = '';
        const capture = (chunk) => {
          line += chunk.toString();
          if (!line.includes('\n')) return;
          this.stdout.off('data', capture);
          ports.push(JSON.parse(line.split('\n')[0]).port);
        };
        this.stdout.on('data', capture);
      }
      return result;
    });
    const started = Promise.withResolvers();
    const docket = createServer((req, res) => {
      if (req.url.startsWith('/agent/changes/wait')) return started.resolve();
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { title: 'Recovered' } }));
    });
    docket.listen(0, '127.0.0.1');
    await once(docket, 'listening');
    t.after(() => {
      docket.closeAllConnections();
      docket.close();
    });
    const adapter = createSshAdapter({
      home: host.root,
      sshConfigPath: host.config,
      bridgePath: await installClient(host.root),
      baseUrl: 'http://127.0.0.1:' + docket.address().port,
    });
    t.after(() => adapter.close());
    const reached = [],
      events = [];
    let blocked = false;
    const bridge = await adapter.openBridge({
      machine: {
        config: {
          target: 'docket-test',
          work_dir: '/workspace/workers',
          docket_link: 'stream',
          reach_each_connect: true,
        },
      },
      dispatch: { id: 'dp_relay' },
      launchId,
      onLink: (event) => events.push(event),
      reach: async () => {
        reached.push(commands.length);
        return { result: blocked ? 'refused' : 'done' };
      },
    });
    try {
      const call = (path) =>
        exec(
          'docker',
          [
            'exec',
            host.name,
            'node',
            '-e',
            `
      const {proxyPort,proxyKey}=require('/workspace/workers/.docket-runner/dp_relay/bridge.json');
      fetch('http://127.0.0.1:'+proxyPort+'/'+proxyKey+process.argv[1],process.argv[1].endsWith('/mcp') ? {
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_item',arguments:{id:'DKT-768'}}})
      }:{}).then(r=>r.text()).then(console.log)
    `,
            path,
          ],
          { timeout: 10000 },
        );
      const wait = call('/agent/changes/wait?after=1').catch(() => null);
      await started.promise;
      commands[0].kill('SIGKILL');
      await wait;
      const recovered = async (count) => {
        await until(() => commands.length >= count, 'replacement SSH command');
        await until(() => ports.length >= count, 'replacement proxy readiness');
        assert.equal(ports[count - 1], bridge.remoteProxyPort);
        assert.equal(JSON.parse((await call('/mcp')).stdout).result.title, 'Recovered');
        assert.deepEqual(
          reached,
          Array.from({ length: count - 1 }, (_, i) => i + 1),
        );
        assert.deepEqual(events, []);
      };
      await recovered(2);
      await on(({ pids }, id) => process.kill(Number(pids(id)[0]), 'SIGKILL'), launchId);
      await recovered(3);
      blocked = true;
      const since = performance.now();
      commands[2].kill('SIGKILL');
      await until(() => events.length, 'link_lost', 65000);
      assert.ok(performance.now() - since >= 60000);
      assert.deepEqual(reached, [1, 2, 3, 3, 3]);
      assert.deepEqual(events, [{ launch_id: launchId, state: 'link_lost' }]);
    } finally {
      await bridge.close();
    }
  },
);

async function launchRelay(host, x, closed = false) {
  const command = `env DOCKET_LAUNCH_ID=${x.launchId} node /repo/tools/docket-chats/lib/workers/remote-proxy.cjs ${x.folder}/proxy.json`;
  await x.on(
    ({ fs }, folder) =>
      fs.writeFileSync(folder + '/proxy.json', JSON.stringify({ upstream: 'stdio' })),
    x.folder,
  );
  const relay = spawn('ssh', ['-F', host.config, '-T', x.machine.config.target, command]);
  if (closed) return assert.deepEqual(await once(relay, 'exit'), [3, null]);
  await once(relay.stdout, 'data');
  return relay;
}

test('DKT-768 finish stops a live stream relay by launch ID', async (t) => {
  const { host, box } = await boxes(t);
  const x = await box('worker');
  const relay = await launchRelay(host, x);
  t.after(() => relay.kill());
  assert.equal(await x.pids(), 1);
  assert.equal((await x.finish()).stopped, true);
  await gone(x);
  await launchRelay(host, x, true);
});

test('DKT-768 without the runner the agent stops after 90 seconds by the wall clock', async (t) => {
  const { host, on, box } = await boxes(t);
  const x = await box('worker');
  await on(
    ({ fs, sh }, a) => {
      fs.writeFileSync(`${a.folder}/agent.json`, JSON.stringify(a.spec));
      fs.copyFileSync(a.file, `${a.folder}/remote-agent.cjs`);
      fs.writeFileSync(`${a.folder}/passed`, '0');
      const passed = `Number(require('fs').readFileSync('${a.folder}/passed'))`;
      const clock = `const now=Date.now;Date.now=()=>now()+1000*${passed};`;
      fs.writeFileSync(`${a.folder}/clock.cjs`, clock);
      sh(`chown -R worker ${a.folder}`);
    },
    {
      ...x,
      spec: { stream_link: true, command: 'sleep', args: ['600'], cwd: x.cwd },
      file: '/repo/tools/docket-chats/lib/workers/remote-agent.cjs',
    },
  );
  const env = `DOCKET_LAUNCH_ID=${x.launchId} NODE_OPTIONS=--require=${x.folder}/clock.cjs`;
  const command = `env ${env} node ${x.folder}/remote-agent.cjs ${x.folder}/agent.json`;
  const link = spawn('ssh', ['-F', host.config, '-T', x.machine.config.target, command]);
  const relay = await launchRelay(host, x);
  t.after(() => relay.kill());
  const pass = (seconds) => on(({ sh }, text) => sh(text), `echo ${seconds} > ${x.folder}/passed`);
  await until(async () => (await x.pids()) === 3, 'the agent and relay');
  await pass(85);
  await new Promise((done) => setTimeout(done, 2000));
  assert.equal(await x.pids(), 3);
  await pass(91);
  await gone(x);
  await launchRelay(host, x, true);
  link.kill();
});

async function tokenAliases(on) {
  // Token aliases have the fixture worker's uid, home and public key.
  await on(({ fs }) => {
    const line = fs
      .readFileSync('/etc/passwd', 'utf8')
      .split('\n')
      .find((l) => l.startsWith('worker:'));
    for (let i = 1; i <= 100; i++) {
      fs.appendFileSync(
        '/etc/passwd',
        line.replace(/^worker:/, 'sc766tokenfixture' + i + ':') + '\n',
      );
      fs.appendFileSync('/etc/shadow', 'sc766tokenfixture' + i + ':*:20000:0:99999:7:::\n');
    }
  });
}

test('DKT-766 SC-001 Daytona claim, setup, work, park, wake and delete without forwarding', async (t) => {
  const children = [];
  const spawned = channel('child_process');
  const capture = ({ process }) => children.push(process);
  spawned.subscribe(capture);
  t.after(() => spawned.unsubscribe(capture));
  const context = await boxes(t, {}, { noForward: true });
  const { host, on } = context;
  const api = await fakeDaytona(t);
  api.key = 'daytona-integration-fake-key';
  const live = new Set();
  let sandbox;
  let count = 0;
  await tokenAliases(on);
  api.reply = ({ path, method, body }) => {
    if (path.endsWith('/ssh-access')) {
      if (method === 'DELETE') {
        live.clear();
        return {};
      }
      const token = 'sc766tokenfixture' + ++count;
      live.add(token);
      return { token };
    }
    if (method === 'GET') return { items: sandbox ? [sandbox] : [], nextCursor: null };
    if (path === '/sandbox') sandbox = body;
    if (method === 'DELETE') sandbox = null;
    return { state: 'started' };
  };
  const preset = JSON.parse(await readFile(resolve('tools/docket-chats/providers.json'))).daytona
    .config;
  const port = Number(/Port (\d+)/.exec(await readFile(host.config, 'utf8'))[1]);
  const home = join(host.root, 'loop-home');
  const config = {
    ...preset,
    work_dir: '/home/worker/workers',
    box_settings: {
      setup: 'test -z "$DOCKET_BOX_KEY" && touch /home/worker/setup-ok',
      ...preset.box_settings,
      create_flags:
        '--cpu 3 --memory 7 --disk 12 --region us --auto-stop 45 --auto-archive 1440 --auto-delete never'.split(
          ' ',
        ),
    },
  };
  await wholeRun(t, context, {
    daytona: {
      config,
      key: api.key,
      count: () => count,
      restart() {
        this.first = children.length;
      },
      checkRestart() {
        const after = children.slice(this.first).map((c) => c.spawnargs);
        const firstSSH = after.findIndex((args) => args[0] === 'ssh');
        assert.ok(
          firstSSH > 0 && after.slice(0, firstSSH).some((args) => args.includes('reach')),
          'provider reach must precede the first SSH launch after restart',
        );
        const ssh = after[firstSSH];
        assert.ok(
          ssh.some((arg) => arg.includes('daytona-hosts/')),
          'first SSH after restart must use a fresh token file',
        );
      },
      options: {
        boxTimes: { prepare: 45000 },
        sweep: false,
        daytonaTestUrl: api.url,
        daytonaTestSsh: { port, identity: join(host.root, 'key') },
      },
      async work(id) {
        assert.deepEqual([sandbox.cpu, sandbox.memory, sandbox.disk], [3, 7, 12]);
        await on(({ sh }) => sh('test -f /home/worker/setup-ok'));
        const failed = createBoxCommands(
          { ...config, box_settings: { ...config.box_settings, setup: 'exit 23' } },
          {
            ...this.options,
            home,
            readProviderKey: async () => api.key,
            addKnownSecret: (value) => assert.ok(live.has(value)),
          },
        );
        assert.equal((await failed.setup(sandbox.name)).result, 'unclear');
        async function worker(id) {
          const { readFile } = await import('node:fs/promises');
          const { proxyPort, proxyKey } = JSON.parse(
            await readFile('/home/worker/workers/.docket-runner/' + id + '/bridge.json'),
          );
          for (const name of ['get_item', 'add_note']) {
            const response = await fetch(
              'http://127.0.0.1:' + proxyPort + '/' + proxyKey + '/mcp',
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  jsonrpc: '2.0',
                  id: 1,
                  method: 'tools/call',
                  params: {
                    name,
                    arguments: {
                      id: 'DKT-563',
                      ...(name === 'add_note' ? { text: 'working' } : {}),
                    },
                  },
                }),
              },
            );
            if (!(await response.json()).result.structuredContent.ok) throw Error();
          }
        }
        await exec('docker', [
          'exec',
          '-u',
          'worker',
          host.name,
          'node',
          '-e',
          '(' + worker.toString() + ')(' + JSON.stringify(id) + ')',
        ]);
      },
    },
  });
  assert.equal(sandbox, null);
  assert.equal(live.size, 0);
  assert.equal(api.calls.at(-1).method, 'GET');
  const argv = children.map((child) => child.spawnargs);
  const launches = argv.filter((args) =>
    args.includes(config.target.replace('{name}', boxName('dp_loop', 'aaaaaaaa'))),
  );
  assert.ok(launches.length > 2);
  assert.ok(!JSON.stringify(argv).includes(config.box_settings.setup));
  assert.ok(!JSON.stringify(argv).includes(api.key));
  const files = launches.map((args) => args[args.indexOf('-F') + 1]);
  assert.equal(new Set(files).size, files.length);
  const dir = join(home, 'workers', 'boxes');
  const records = await Promise.all(
    (await readdir(dir)).map((file) => readFile(join(dir, file), 'utf8')),
  );
  assert.ok(!JSON.stringify([argv, records, api.calls]).includes('sc766tokenfixture'));
  assert.deepEqual(await readdir(join(home, 'daytona-hosts')), []);
});

async function dockerfileRepo(t, host) {
  const origin = join(host.root, 'gf');
  await mkdir(origin);
  const git = (...args) =>
    exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd: origin,
    });
  await git('init', '-b', 'main');
  const commit = async (content) => {
    await writeFile(join(origin, 'Dockerfile'), content);
    await git('add', 'Dockerfile');
    await git('commit', '-m', 'fixture');
  };
  await commit('FROM alpine\n');
  // Keep even a misconfigured clone local and ignore host URL rewrites.
  const env = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.' + origin + '.insteadOf',
    GIT_CONFIG_VALUE_0: 'https://github.com/eps5000/docket.git',
    GIT_ALLOW_PROTOCOL: 'file',
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  return commit;
}

test('DKT-731 J7 shared Daytona machine uses project settings and repository snapshots', async (t) => {
  const { docket } = await import('./j7-docket.mjs');
  const { sharedDaytona } = await import('./j7-daytona.mjs');
  const { api, snapshots, sandboxes, privateName, live, creates, builds } = await sharedDaytona(t);
  const preset = JSON.parse(await readFile(resolve('tools/docket-chats/providers.json'))).daytona
    .config;
  const d = await docket(t, {
    ...preset,
    work_dir: '/home/worker/workers',
    box_settings: {
      ...preset.box_settings,
      region: 'us',
      account_limits: { vcpu: 16, ram_gib: 32, disk_gib: 100 },
      rates: {
        vcpu_hour: 0.05,
        ram_gib_hour: 0.02,
        disk_gib_hour: 0.001,
        free_disk_gib: 5,
        as_of: '2026-12-01',
        set_by_owner: true,
      },
    },
  });
  const { host, on } = await boxes(t, {}, { noForward: true });
  await tokenAliases(on);
  const home = join(host.root, 'runner');
  await saveProviderKey(home, 'daytona', api.key);
  const port = Number(/Port (\d+)/.exec(await readFile(host.config, 'utf8'))[1]);
  const commit = await dockerfileRepo(t, host);
  const logs = [];
  const options = {
    ...d.options,
    mcp: { call: () => ({ structuredContent: { item: { runs: [] } } }), close() {} },
    home,
    boxes: true,
    sweep: false,
    machineChecks: false,
    daytonaTestUrl: api.url,
    daytonaTestSsh: { port, identity: join(host.root, 'key') },
    agents: [{ name: 'fake', command: 'node' }],
    workerBranchOwner: 'eps5000',
    log: (line) => logs.push(line),
  };
  const ssh = createSshAdapter(options);
  // Stop at checkout after real SSH readiness and setup. SC-001 covers work through finish.
  const stop = 'J7 reached checkout';
  const box = {
    ...ssh,
    async prepare() {
      throw Object.assign(Error(stop), { refusedByGit: true, startReason: stop });
    },
  };
  const loop = createDispatchLoop({ ...options, machines: { ssh, box } });
  t.after(async () => {
    await loop.close();
    await ssh.close();
  });
  await loop.waitForBoxes();
  await loop.heartbeat();
  const size = { vcpu: 4, ram_gib: 8, disk_gib: 20 };
  const gf = { size, dockerfile: 'Dockerfile', auto_delete_min: 90 };
  d.settings('DKT', {
    size: { vcpu: 2, ram_gib: 4, disk_gib: 10 },
    auto_delete_min: 60,
    setup: 'echo DKT >> /home/worker/setup-log',
  });
  d.settings('GF', gf);
  const start = async (id, reason = stop) => {
    assert.deepEqual(d.place(id), []);
    const row = d.row(id);
    assert.equal(row?.machine_id, 'wm_box', JSON.stringify({ row, logs }));
    await loop.dispatchOnce();
    await loop.waitForBoxes();
    // Drive the runner's repeated absence checks with virtual minutes.
    for (let i = 0; i < 12 && d.row(id).state !== 'ended'; i++) {
      d.advance();
      await loop.heartbeat();
      await loop.waitForBoxes();
    }
    assert.equal(
      d.row(id).end_reason,
      reason,
      JSON.stringify({ row: d.row(id), logs, calls: api.calls.map((c) => c.path) }),
    );
    assert.equal(d.row(id).state, 'ended');
    // Retire this ready fixture so the dispatcher cannot select it again.
    d.cancel(id);
    assert.deepEqual([...sandboxes.keys()], ['other']);
    assert.equal(live.size, 0);
  };
  await start('DKT-2');
  await start('GF-2');
  assert.equal(builds.length, 1);
  await start('GF-3');
  assert.equal(builds.length, 1);
  await commit('FROM debian\n');
  await start('GF-4');
  d.settings('GF', { ...gf, size: { ...size, vcpu: 6 } });
  await start('GF-5');
  api.key = 'j7-sandbox-only-key';
  await saveProviderKey(home, 'daytona', api.key);
  await commit('FROM busybox\n');
  await start(
    'GF-6',
    "Daytona refused to build GF's snapshot: the saved key can't create snapshots. Save a key that may create snapshots, or clear the Dockerfile to use the setup command.",
  );
  assert.deepEqual(
    api.calls
      .filter((c) => c.method === 'DELETE' && c.path.startsWith('/snapshots/'))
      .map((c) => c.path),
    ['/snapshots/build-1', '/snapshots/build-2'],
  );
  const waits = d.place('ALT-2');
  assert.equal(
    waits.find((w) => w.item_id === 'ALT-2')?.reason,
    "Set this project's Daytona sandbox size, auto-delete and tools in Settings > Workers.",
  );
  assert.equal(d.row('ALT-2'), undefined);
  // Known SHA-256 prefixes for the committed bytes and [cpu, memory, disk].
  const first = 'docket-GF-1f6c48af03ef';
  const changed = 'docket-GF-86dcbcd8a52a';
  const resized = 'docket-GF-6d30691089f5';
  const denied = 'docket-GF-e7be3020d7ba';
  assert.deepEqual(
    builds.map(({ name, buildInfo, cpu, memory, disk }) => [
      name,
      buildInfo.dockerfileContent,
      cpu,
      memory,
      disk,
    ]),
    [
      [first, 'FROM alpine\n', 4, 8, 20],
      [changed, 'FROM debian\n', 4, 8, 20],
      [resized, 'FROM debian\n', 6, 8, 20],
      [denied, 'FROM busybox\n', 6, 8, 20],
    ],
  );
  assert.deepEqual(
    creates.map(({ labels, cpu, memory, disk, autoDeleteInterval, snapshot }) => [
      labels.dispatch,
      cpu,
      memory,
      disk,
      autoDeleteInterval,
      snapshot,
    ]),
    [
      [d.row('DKT-2').id, 2, 4, 10, 60, undefined],
      [d.row('GF-2').id, 4, 8, 20, 90, first],
      [d.row('GF-3').id, 4, 8, 20, 90, first],
      [d.row('GF-4').id, 4, 8, 20, 90, changed],
      [d.row('GF-5').id, 6, 8, 20, 90, resized],
    ],
  );
  assert.deepEqual([...snapshots.keys()], [privateName, resized]);
  assert.deepEqual([...sandboxes.values()], [{ name: 'other' }]);
  assert.deepEqual(await readdir(join(home, 'daytona-hosts')), []);
  assert.ok(api.calls.every((c) => c.authorized));
  assert.equal(await on(({ fs }) => fs.readFileSync('/home/worker/setup-log', 'utf8')), 'DKT\n');
});
