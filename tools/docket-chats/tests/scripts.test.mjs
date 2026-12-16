import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, posix, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = 'tools/docket-chats';
test('Linux CI runs the fake ACP suite including the POSIX launcher test', async () => {
  const workflow = await readFile('.github/workflows/ci.yml', 'utf8');
  assert.match(
    workflow,
    /lint:\s+[\s\S]*?runs-on: ubuntu-latest[\s\S]*?node --test tools\/docket-chats\/tests\/\*\.test\.mjs/,
  );
});
test('launchers pass configured Docket URL and host key to the runner', async () => {
  for (const file of ['launch.ps1', 'launch.sh']) {
    const source = await readFile(join(root, file), 'utf8');
    assert.match(source, /DOCKET_SYNC_HOST_KEY_FILE/);
    assert.match(source, /DOCKET_CHATS_URL/);
    assert.match(source, /docket-chats\.mjs/);
  }
});

test('Windows manager installs and removes a headless scheduled task and README covers custom ACP agents', async () => {
  const manage = await readFile(join(root, 'manage.ps1'), 'utf8');
  assert.match(manage, /Register-ScheduledTask/);
  assert.match(manage, /Unregister-ScheduledTask/);
  assert.match(manage, /WindowStyle Hidden/);
  const readme = await readFile(join(root, 'README.md'), 'utf8');
  assert.match(readme, /Claude Code 2\.1\.328/);
  assert.match(readme, /ACP agent/i);
  assert.match(readme, /host key/i);
});

test('Windows manager copies the complete installed runtime into an isolated folder', async (t) => {
  if (process.platform !== 'win32')
    return t.skip('PowerShell Scheduled Task installer is Windows only');
  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-manage-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const script = resolve(root, 'manage.ps1').replaceAll("'", "''");
  const path = temp.replaceAll("'", "''");
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `. '${script}'; $env:LOCALAPPDATA='${path}'; Copy-Known (Get-Paths)`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  for (const file of [
    'app/docket-chats.mjs',
    'app/lib/agent-checks.mjs',
    'app/lib/node-requirement.mjs',
    'app/lib/fallback.mjs',
    'app/lib/permissions.mjs',
    'app/lib/workers/state.mjs',
    'app/vendor/acp-sdk.mjs',
  ])
    assert.ok((await stat(join(temp, 'docket-chats', file))).isFile(), file);
  await import(
    pathToFileURL(join(temp, 'docket-chats', 'app', 'lib', 'workers', 'dispatch-loop.mjs')).href
  );
  const check = join(temp, 'docket-chats', 'app', 'check-ssh.mjs');
  const asked = spawnSync(process.execPath, [check], { encoding: 'utf8' });
  assert.equal(asked.status, 2, asked.stderr);
  assert.match(asked.stderr, /^Usage: node check-ssh\.mjs/);
});

// Install runs from the checkout only, and reads these two there.
const FROM_CHECKOUT = [
  '../windows-task-action.mjs',
  '../../server/src/domain/mcp-client-script.ts',
];

/**
 * Follows the installed files to every file that they need: each relative path that they import or
 * have in quotes, and each file of the runner whose name they have in quotes. That covers
 * join(here, ...), new URL(..., import.meta.url), $PSScriptRoot and the folder of launch.sh.
 */
async function notInstalled(folder, installed) {
  const source = (await readdir(folder, { recursive: true }))
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => !file.startsWith('tests/'));
  const followed = new Set([...installed, ...FROM_CHECKOUT]);
  const missing = installed.filter((file) => !source.includes(file));
  for (const file of followed) {
    if (!source.includes(file) || !/\.(mjs|cjs|ps1|sh)$/.test(file)) continue;
    const text = await readFile(join(folder, file), 'utf8');
    const relative = [
      ...text.matchAll(/\b(?:from|import|require)\s*\(?\s*['"`](\.{1,2}\/[^'"`]+)/g),
      ...text.matchAll(/['"`](\.{1,2}\/[^'"`\s]+\.\w+)['"`]/g),
    ];
    const names = [...text.matchAll(/([\w.-]+\.\w+)['"`]/g)].map((match) => match[1]);
    for (const needed of [
      ...relative.map((match) => posix.join(posix.dirname(file), match[1])),
      ...source.filter((other) => names.includes(posix.basename(other))),
    ])
      if (!followed.has(needed)) {
        followed.add(needed);
        missing.push(needed);
      }
  }
  return missing.sort();
}

test('Windows manager lists every file that the installed runner needs', async () => {
  const manage = await readFile(join(root, 'manage.ps1'), 'utf8');
  const listed = Object.entries({ Top: '', Lib: 'lib', Worker: 'lib/workers', Vendor: 'vendor' });
  const installed = listed.flatMap(([list, folder]) => {
    const [, names] = new RegExp(`\\$script:${list}Files = @\\(([^)]*)\\)`).exec(manage);
    return [...names.matchAll(/'([^']+)'/g)].map((match) => posix.join(folder, match[1]));
  });
  assert.deepEqual(await notInstalled(root, installed), []);
  // Nothing imports the presets. DKT-701: the installed runner switches cloud boxes on itself,
  // after the settings, so that no setting switches them either way.
  for (const file of ['providers.json', 'lib/workers/boxes.mjs', 'lib/workers/box-loop.mjs'])
    assert.ok(installed.includes(file), file);
  const entry = await readFile(join(root, 'docket-chats.mjs'), 'utf8');
  // DKT-757 review: the same for the idle machine checks and the box sweep, which only a test
  // turns off: a config asking for either is overridden.
  assert.match(
    entry,
    /\.\.\.config,\s+boxes: true,[^\n]*\n\s+machineChecks: true,[^\n]*\n\s+sweep: true,/,
  );
  for (const word of ['boxes', 'machineChecks', 'sweep']) {
    assert.equal(entry.match(new RegExp(`\\b${word}\\b`, 'g'))?.length, 1, word);
    for (const file of ['lib/runner.mjs', 'lib/config.mjs'])
      assert.doesNotMatch(await readFile(join(root, file), 'utf8'), new RegExp(`\\b${word}\\b`));
  }
});

test('the check of the installed files notices each way to need one', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'docket-chats-files-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, 'lib'));
  const files = {
    'main.mjs': `import { a } from './lib/static.mjs';
      const b = await import('./lib/dynamic.mjs');
      export * from "./gone.mjs";
      const c = new URL('./read.json', import.meta.url);`,
    'start.sh': 'exec node "$(dirname -- "$0")/shell.mjs" "$1"',
    'start.ps1': "& $Node (Join-Path $PSScriptRoot 'power.mjs')",
    'lib/static.mjs': "spawn('node', [join(here, 'started.cjs')]); // not unused.mjs",
    'lib/started.cjs':
      "const d = require('../required.cjs'), e = join(here, '../../outside.json');",
  };
  for (const name of ['lib/dynamic.mjs', 'read.json', 'shell.mjs', 'power.mjs', 'required.cjs'])
    files[name] = '';
  files['unused.mjs'] = '';
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  assert.deepEqual(
    await notInstalled(folder, ['main.mjs', 'start.sh', 'start.ps1', 'left.mjs']),
    [...Object.keys(files), 'gone.mjs', 'left.mjs', '../outside.json']
      .filter((name) => !['main.mjs', 'start.sh', 'start.ps1', 'unused.mjs'].includes(name))
      .sort(),
  );
});

test('Windows manager registers, re-registers and removes with a fake task scheduler', async (t) => {
  if (process.platform !== 'win32')
    return t.skip('PowerShell Scheduled Task installer is Windows only');
  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-lifecycle-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-File',
      resolve(root, 'tests/manage-lifecycle.ps1'),
      '-TempRoot',
      temp,
      '-Source',
      resolve(root, 'manage.ps1'),
      '-Node',
      process.execPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PROVEN: install, repeat install, remove/);
});

test('PowerShell launcher passes URL and host key path to its child', async (t) => {
  if (process.platform !== 'win32') return t.skip('PowerShell launcher is Windows only');
  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-launch-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const capture = join(temp, 'capture.txt');
  const fakeNode = join(temp, 'fake-node.cmd');
  await writeFile(
    fakeNode,
    `@echo off\r\n>"${capture}" echo %DOCKET_CHATS_URL%\r\n>>"${capture}" echo %DOCKET_SYNC_HOST_KEY_FILE%\r\n>>"${capture}" echo %*\r\n`,
  );
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-File',
      resolve(root, 'launch.ps1'),
      '-Node',
      fakeNode,
      '-Config',
      join(temp, 'config.json'),
      '-DocketUrl',
      'http://127.0.0.1:7421',
      '-HostKeyFile',
      join(temp, 'host-capability'),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  const lines = (await readFile(capture, 'utf8')).trim().split(/\r?\n/);
  assert.equal(lines[0], 'http://127.0.0.1:7421');
  assert.equal(lines[1], join(temp, 'host-capability'));
  assert.match(lines[2], /docket-chats\.mjs/);
});

test('POSIX launcher passes URL and host key path to its child', async (t) => {
  if (process.platform === 'win32')
    return t.skip('POSIX path semantics are tested on macOS and Linux');
  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-sh-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const capture = join(temp, 'capture.txt');
  const fakeNode = join(temp, 'node');
  await writeFile(
    fakeNode,
    `#!/bin/sh\nprintf '%s\\n%s\\n%s\\n' "$DOCKET_CHATS_URL" "$DOCKET_SYNC_HOST_KEY_FILE" "$*" > '${capture.replaceAll("'", "'\\''")}'\n`,
  );
  await chmod(fakeNode, 0o755);
  const result = spawnSync(
    'bash',
    [
      resolve(root, 'launch.sh'),
      join(temp, 'config.json'),
      'http://127.0.0.1:7421',
      join(temp, 'host-capability'),
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${temp}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`,
      },
    },
  );
  if (result.error?.code === 'ENOENT') return t.skip('bash is unavailable');
  assert.equal(result.status, 0, result.stderr);
  const lines = (await readFile(capture, 'utf8')).trim().split(/\r?\n/);
  assert.equal(lines[0], 'http://127.0.0.1:7421');
  assert.equal(lines[1], join(temp, 'host-capability'));
  assert.match(lines[2], /config\.json/);
});
