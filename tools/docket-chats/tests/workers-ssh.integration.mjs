import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import { createSshAdapter } from '../lib/workers/ssh.mjs';
import { readPresets } from '../lib/agent-checks.mjs';
import { bridgeServerForAgent } from '../lib/bridge.mjs';

const exec = promisify(execFile);
const fixture = resolve('tools/docket-chats/tests/fixtures/sshd');
const repo = resolve('.');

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
    `Host docket-test\n  HostName 127.0.0.1\n  Port ${port}\n  User root\n  IdentityFile ${key.replace(/\\/g, '/')}\n  StrictHostKeyChecking no\n  UserKnownHostsFile ${join(root, 'known-hosts').replace(/\\/g, '/')}\n  BatchMode yes\n`,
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
    message: `Commit aaaaaaaaaaaa isn't in ${workspace.repository}. Push it, then ask for this worker again.`,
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
  const source = await readFile(resolve('server/src/domain/mcp-client-script.ts'), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext },
  }).outputText;
  const generated = await import(
    `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
  );
  const bridgePath = join(host.root, 'bridge.cjs');
  await writeFile(bridgePath, generated.mcpClientScript());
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
  const preset = (await readPresets()).find((entry) => entry.name === 'Codex');
  const savedLocalConfig = process.env.CODEX_CONFIG;
  process.env.CODEX_CONFIG = '{broken locally';
  t.after(() => {
    if (savedLocalConfig === undefined) delete process.env.CODEX_CONFIG;
    else process.env.CODEX_CONFIG = savedLocalConfig;
  });
  for (const [kind, serverTable, expectedAttempts] of [
    ['http', '[mcp_servers.docket]\nurl = "http://127.0.0.1:9/mcp"\n', 1],
    ['command', '[mcp_servers.docket]\ncommand = "node"\n', 2],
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
          command: 'node',
          args: ['/repo/tools/docket-chats/tests/fake-agent.mjs'],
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
  const source = await readFile(resolve('server/src/domain/mcp-client-script.ts'), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext },
  }).outputText;
  const generated = await import(
    `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
  );
  const bridgePath = join(host.root, 'bridge.cjs');
  await writeFile(bridgePath, generated.mcpClientScript());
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
