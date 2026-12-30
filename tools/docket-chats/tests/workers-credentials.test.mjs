/**
 * DKT-451: what this PC hands a remote worker. Every sign-in and token here is made up.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createBoxCommands } from '../lib/workers/boxes.mjs';

import { boxRecordPath, openBoxStore } from '../lib/workers/box-record.mjs';
import {
  createCredentials,
  providerHome,
  saveProviderKey,
  signInMethod,
} from '../lib/workers/credentials.mjs';

const script = resolve('tools/docket-chats/save-github-token.mjs');
const TOKEN = `github_pat_${'Made0Up'.repeat(8)}`;
const CODEX = {
  name: 'Codex',
  command: 'npx',
  args: ['-y', '@agentclientprotocol/codex-acp@2.12.0'],
};
const CLAUDE = {
  name: 'Claude',
  command: 'npx',
  args: ['-y', '@agentclientprotocol/claude-agent-acp@0.117.1'],
};
const folder = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dkt451-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};
/** The save script, with the token on stdin only. */
async function save(home, project, input, ...flags) {
  const child = spawn(process.execPath, [script, home, project, ...flags], { stdio: 'pipe' });
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (out += chunk));
  child.stdin.end(input);
  const [code] = await once(child, 'close');
  return { code, out, argv: child.spawnargs };
}

test('a GitHub token is saved from stdin, reported by project, and never shown', async (t) => {
  const home = await folder(t);
  const credentials = createCredentials({ home });
  assert.deepEqual(await credentials.savedProjects(), []);
  const saved = await save(home, 'DKT', `${TOKEN}\n`);
  assert.equal(saved.code, 0, saved.out);
  assert.ok(!saved.argv.join(' ').includes(TOKEN), 'never in argv');
  assert.ok(!saved.out.includes(TOKEN), 'never printed');
  if (process.platform !== 'win32')
    assert.equal((await stat(join(home, 'github-tokens', 'DKT'))).mode & 0o777, 0o600);
  assert.deepEqual(await credentials.savedProjects(), ['DKT']);
  // A heartbeat never waits for the disk: unknown until the first read is done.
  assert.equal(credentials.savedProjectsNow(), undefined);
  await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual(credentials.savedProjectsNow(), ['DKT']);
  assert.equal(await credentials.token('DKT'), TOKEN);
  assert.equal(await credentials.token('GF'), null);
  assert.ok(credentials.known().includes(TOKEN), 'a token read is a known secret');
  assert.equal(credentials.mask(`push failed for ${TOKEN}`), 'push failed for [masked secret]');

  const junk = await save(home, 'GF', 'not-a-token-at-all-but-long-enough\n');
  assert.notEqual(junk.code, 0);
  assert.ok(!junk.out.includes('not-a-token'), 'a refused value is not echoed');
  assert.equal((await save(home, 'not a key', `${TOKEN}\n`)).code === 0, false);
  assert.deepEqual(await credentials.savedProjects(), ['DKT']);
  assert.equal((await save(home, 'DKT', '', '--remove')).code, 0);
  assert.deepEqual(await createCredentials({ home }).savedProjects(), []);
});

test('a preset sign-in is read from its file; others and missing files are refused plainly', async (t) => {
  const home = await folder(t);
  const user = await folder(t);
  const codexHome = join(user, 'elsewhere');
  await mkdir(codexHome, { recursive: true });
  const codex = {
    tokens: {
      access_token: 'made-up-access-token-0001',
      refresh_token: 'made-up-refresh-token-0001',
      account_id: 'made-up-account-id-00001',
    },
    last_refresh: '2026-12-15T10:00:00.000Z',
  };
  await writeFile(join(codexHome, 'auth.json'), JSON.stringify(codex));
  await mkdir(join(user, '.claude'), { recursive: true });
  const claude = {
    claudeAiOauth: { accessToken: 'made-up-claude-access-01', refreshToken: 'short' },
    mcpOAuth: { server: { accessToken: 'made-up-mcp-server-token-01' } },
  };
  await writeFile(join(user, '.claude', '.credentials.json'), JSON.stringify(claude));
  const credentials = createCredentials({ home, homedir: user, env: {} });

  // The agent's own setting wins over this PC's environment and the default folder.
  const fromEnv = await credentials.signIn({ ...CODEX, env: { CODEX_HOME: codexHome } });
  assert.deepEqual(Object.keys(fromEnv.files), ['auth.json']);
  assert.equal(fromEnv.variable, 'CODEX_HOME');
  assert.equal(Buffer.from(fromEnv.files['auth.json'], 'base64').toString(), JSON.stringify(codex));
  const byDefault = await credentials.signIn(CLAUDE);
  assert.deepEqual(
    [byDefault.variable, Object.keys(byDefault.files)],
    ['CLAUDE_CONFIG_DIR', ['.credentials.json']],
  );
  for (const value of [
    'made-up-access-token-0001',
    'made-up-refresh-token-0001',
    'made-up-claude-access-01',
  ])
    assert.ok(credentials.known().includes(value), `${value} is known`);
  assert.equal(credentials.mask('x made-up-refresh-token-0001 y'), 'x [masked secret] y');
  // Ids and times are not secrets: they would mask plain text.
  for (const value of ['made-up-account-id-00001', '2026-12-15T10:00:00.000Z'])
    assert.ok(!credentials.known().includes(value), `${value} is not a secret`);
  // Claude's file also holds MCP servers' tokens: only its own sign-in goes.
  assert.deepEqual(
    JSON.parse(Buffer.from(byDefault.files['.credentials.json'], 'base64').toString()),
    { claudeAiOauth: claude.claudeAiOauth },
  );
  await writeFile(join(user, '.claude', '.credentials.json'), JSON.stringify({ mcpOAuth: {} }));
  const none = await credentials.signIn(CLAUDE).then(
    () => null,
    (error) => error,
  );
  assert.match(none.startReason, /^Claude has no sign-in file on this PC to copy\./);
  // A file that isn't JSON is copied too, and its whole text is a known secret.
  const plainHome = join(user, 'plain');
  await mkdir(plainHome, { recursive: true });
  await writeFile(join(plainHome, 'auth.json'), 'made-up-sign-in-that-is-not-json');
  await credentials.signIn({ ...CODEX, env: { CODEX_HOME: plainHome } });
  assert.ok(credentials.known().includes('made-up-sign-in-that-is-not-json'));

  const missing = await credentials.signIn(CODEX).then(
    () => null,
    (error) => error,
  );
  assert.match(missing.startReason, /^Codex has no sign-in file on this PC to copy\./);
  assert.match(missing.startReason, /Signed in on that machine/);
  const custom = await credentials
    .signIn({ name: 'Codex', command: 'my-codex', args: ['--acp'] })
    .then(
      () => null,
      (error) => error,
    );
  assert.match(custom.startReason, /can't copy the sign-in of Codex/);
  const unreadable = join(user, 'bad');
  await mkdir(join(unreadable, 'auth.json'), { recursive: true });
  const broken = await credentials.signIn({ ...CODEX, env: { CODEX_HOME: unreadable } }).then(
    () => null,
    (error) => error,
  );
  assert.ok(broken.startReason && !/made-up/.test(String(broken.stack)));
});

test('the method comes from the claim answer; no entry means the machine signs in', () => {
  const workspace = {
    remote_sign_in: { Codex: 'copy_from_this_pc', Claude: 'signed_in_on_machine' },
  };
  assert.equal(signInMethod(workspace, 'Codex'), 'copy_from_this_pc');
  assert.equal(signInMethod(workspace, 'Claude'), 'signed_in_on_machine');
  assert.equal(signInMethod(workspace, 'Other'), 'signed_in_on_machine');
  assert.equal(signInMethod({}, 'Codex'), 'signed_in_on_machine', 'an older Docket sends none');
  assert.equal(
    signInMethod({ remote_sign_in: { Codex: 'anything' } }, 'Codex'),
    'signed_in_on_machine',
  );
});

test('DKT-765 private replacement, metadata and masking', async (t) => {
  const home = await folder(t);
  const credentials = createCredentials({ home });
  const first = randomUUID();
  const second = randomUUID();
  assert.ok(!credentials.mask('dtn_' + first).includes(first));
  await assert.rejects(saveProviderKey(home, '../escape', first));
  await assert.rejects(saveProviderKey(home, 'daytona', ''));
  await saveProviderKey(home, 'daytona', first);
  assert.ok((await credentials.readProviderKey('daytona')) === first);
  await saveProviderKey(home, 'daytona', second);
  assert.ok((await credentials.readProviderKey('daytona')) === second);
  assert.equal(await credentials.readProviderKey('other'), null);
  assert.ok([first, second].every((value) => !credentials.mask(value).includes(value)));
  const status = await credentials.providerKeyStatus();
  assert.ok(Number.isFinite(Date.parse(status.daytona.saved_at)));
  assert.ok(
    JSON.stringify(status) === JSON.stringify({ daytona: { saved_at: status.daytona.saved_at } }),
  );
  const paths = await readdir(home, { recursive: true, withFileTypes: true });
  const files = paths.filter((p) => p.isFile());
  assert.equal(files.length, 1);
  const file = join(files[0].parentPath, files[0].name);
  assert.equal(files[0].parentPath, join(home, 'provider-keys'));
  assert.ok(!(await readFile(file, 'utf8')).includes(first));
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test('DKT-765 only the provider child gets a key, even across concurrent calls', async (t) => {
  const home = await folder(t);
  const key = randomUUID();
  await saveProviderKey(home, 'daytona', key);
  const { readProviderKey } = createCredentials({ home });
  const digest = createHash('sha256').update(key).digest('hex');
  const probe = [
    process.execPath,
    '-e',
    `
 const key=process.env.DOCKET_BOX_KEY;
 const valid=key && require('node:crypto').createHash('sha256').update(key).digest('hex')===process.argv[1];
 if(key && process.argv.some(arg=>arg.includes(key))) process.exit(2);
 console.log(JSON.stringify([valid?'present':key?'wrong':'absent']));
 `.replaceAll('\n', ' '),
    digest,
  ];
  const logs = [];
  const commands = (provider) =>
    createBoxCommands(
      {
        provider,
        list: probe,
        create: [...probe, '{name}'],
        reach: [...probe, '{name}'],
        delete: [...probe, '{name}'],
        setup: [process.execPath, '-e', 'if(process.env.DOCKET_BOX_KEY) process.exit(1)'],
      },
      {
        readProviderKey,
        log: (line) => logs.push(line),
      },
    );
  const daytona = commands('daytona');
  const [one, two, setup] = await Promise.all([
    daytona.list(),
    commands('other').list(),
    daytona.setup('box'),
  ]);
  assert.deepEqual(one.names, ['present']);
  assert.deepEqual(two.names, ['absent']);
  assert.equal(setup.result, 'done');
  assert.ok(!Object.values(process.env).includes(key));
  const echo = createBoxCommands(
    {
      provider: 'daytona',
      create: [
        process.execPath,
        '-e',
        'console.error(process.env.DOCKET_BOX_KEY);process.exit(1)',
        '{name}',
      ],
      reach: [...probe, '{name}'],
      delete: [...probe, '{name}'],
      list: [process.execPath, '-e', 'console.log(JSON.stringify([process.env.DOCKET_BOX_KEY]))'],
    },
    { readProviderKey, log: (line) => logs.push(line) },
  );
  assert.equal((await echo.create('box')).result, 'unclear');
  assert.equal((await echo.list()).result, 'unclear');
  assert.ok(logs.length > 0 && !JSON.stringify(logs).includes(key));
});

function runnerConfig(home) {
  return JSON.stringify({
    home,
    agents: [],
    repository: home,
    chatsFolder: home,
    bridgePath: join(home, 'bridge.cjs'),
  });
}

test('DKT-765 Windows config and home must be independent of the caller drive', async () => {
  const config = String.raw`C:\runner\config.json`;
  const home = String.raw`D:\runner\home`;
  const read = async () => runnerConfig(home);
  assert.equal(await providerHome(config, win32, read), home);
  assert.equal(await providerHome(String.raw`\\server\share\config.json`, win32, read), home);
  for (const rooted of [String.raw`\runner\config.json`, '/runner/config.json', 'C:config.json']) {
    let opened = false;
    await assert.rejects(
      providerHome(rooted, win32, async () => {
        opened = true;
        return runnerConfig(home);
      }),
    );
    assert.equal(opened, false);
    await assert.rejects(providerHome(config, win32, async () => runnerConfig(rooted)));
  }
});

test('DKT-765 a home-only config cannot replace a saved key', async (t) => {
  const root = await folder(t);
  const home = join(root, 'custom home');
  const original = randomUUID();
  await saveProviderKey(home, 'daytona', original);
  await writeFile(join(root, 'custom config.json'), JSON.stringify({ home }));
  const result = await promptForKey(t, root, randomUUID());
  if (!result) return;
  assert.ok(
    (await createCredentials({ home }).readProviderKey('daytona')) === original,
    'invalid runner config overwrote the saved key',
  );
  assert.equal(result.code, 1);
});

async function promptForKey(t, root, key) {
  const shell = ['pwsh', 'powershell'].find(
    (name) => spawnSync(name, ['-NoProfile', '-Command', 'exit']).status === 0,
  );
  if (!shell) return t.skip('PowerShell is absent');
  const child = spawn(
    shell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
 function Get-ScheduledTask {
   $app = Join-Path $env:LOCALAPPDATA 'docket-chats/app'
   $launcher = Join-Path $app 'launch.ps1'
   $config = Join-Path $env:LOCALAPPDATA 'custom config.json'
   $action = [pscustomobject]@{
     WorkingDirectory = $app
     Execute = Join-Path $PSHOME 'powershell.exe'
     Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $launcher + '" -Node "node" -Config "' + $config + '" -DocketUrl "http://127.0.0.1:7420" -HostKeyFile "host"'
   }
   [pscustomobject]@{TaskName='Docket Chats'; TaskPath='\\'; Actions=@($action)}
 }
 function Read-Host([switch]$AsSecureString,[string]$Prompt) {
   if (!$AsSecureString) { throw 'Visible input' }
   ConvertTo-SecureString ([Console]::ReadLine()) -AsPlainText -Force
 }
 & ./tools/docket-chats/manage.ps1 save-provider-key daytona
 exit $LASTEXITCODE`,
    ],
    { env: { ...process.env, WINDIR: process.env.WINDIR || root, LOCALAPPDATA: root } },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  child.stdin.on('error', () => {});
  child.stdin.end(key + '\n');
  const [code] = await once(child, 'close');
  assert.ok(!output.includes(key) && !child.spawnargs.join(' ').includes(key));
  return { code, output };
}

test('DKT-765 manage prompts securely and never echoes the entry', async (t) => {
  const root = await folder(t);
  const key = randomUUID();
  const home = join(root, 'docket-chats', 'home');
  await writeFile(join(root, 'custom config.json'), runnerConfig(home));
  const result = await promptForKey(t, root, key);
  if (!result) return;
  assert.equal(result.code, 0);
  assert.match(result.output, /saved for daytona/);
  assert.ok((await createCredentials({ home }).readProviderKey('daytona')) === key);
});

test('DKT-765 rotation follows the installed task and leaves the default home untouched', async (t) => {
  const root = await folder(t);
  const home = join(root, 'custom home');
  const fallback = join(root, 'docket-chats', 'home');
  const config = join(root, 'custom config.json');
  await mkdir(join(root, 'docket-chats'));
  await writeFile(join(root, 'docket-chats', 'config.json'), runnerConfig(fallback));
  await writeFile(config, runnerConfig(home));
  const other = randomUUID();
  await saveProviderKey(fallback, 'daytona', other);
  await saveProviderKey(home, 'daytona', randomUUID());
  const replacement = randomUUID();
  const runner = createCredentials({ home });
  assert.ok((await runner.readProviderKey('daytona')) !== replacement);
  const result = await promptForKey(t, root, replacement);
  if (!result) return;
  assert.equal(result.code, 0);
  assert.ok(
    (await runner.readProviderKey('daytona')) === replacement,
    'installed runner still reads the old key',
  );
  assert.ok((await createCredentials({ home: fallback }).readProviderKey('daytona')) === other);
  const failed = await promptForKey(t, root, 'invalid-short');
  assert.equal(failed.code, 1);
  assert.ok((await runner.readProviderKey('daytona')) === replacement);
  await writeFile(config, '{}');
  const missing = await promptForKey(t, root, randomUUID());
  assert.equal(missing.code, 1);
  assert.ok((await runner.readProviderKey('daytona')) === replacement);
  assert.ok((await createCredentials({ home: fallback }).readProviderKey('daytona')) === other);
});

test('DKT-765 a saved provider key stays out of box records and outgoing actions', async (t) => {
  const home = await folder(t);
  const credentials = createCredentials({ home });
  const key = randomUUID();
  await saveProviderKey(home, 'daytona', key);
  await credentials.readProviderKey('daytona');
  const actions = [];
  const store = await openBoxStore(home, { send: async (_, action) => actions.push(action) });
  const dispatchId = 'dp_provider';
  try {
    await store.start(0);
    for (const secret of credentials.known()) store.addKnownSecret(secret);
    await store.begin({
      dispatchId,
      claimAttempt: 1,
      provider: 'daytona',
      boxName: 'box-provider',
    });
    await store.advance(
      dispatchId,
      { type: 'want', want: 'end', by: 'worker', reason: 'Provider returned ' + key },
      1,
    );
    const record = await readFile(boxRecordPath(home, dispatchId), 'utf8');
    assert.ok(!record.includes(key) && record.includes('[masked secret]'));
    assert.ok(!JSON.stringify(actions).includes(key));
  } finally {
    await store.close();
  }
});
