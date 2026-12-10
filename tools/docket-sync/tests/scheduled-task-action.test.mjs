import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { scheduledTaskAction } from '../../windows-task-action.mjs';

const tools = fileURLToPath(new URL('../..', import.meta.url));
const helper = join(tools, 'windows-task-action.mjs');
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const conhost = 'C:\\Windows\\System32\\conhost.exe';

for (const [name, path] of [
  ['Sync', 'docket-sync/manage.ps1'],
  ['Relay', 'docket-relay/manage.ps1'],
  ['Updater', 'docket-deploy/manage.ps1'],
]) {
  test(`${name} registers the shared generated task action`, () => {
    const source = readFileSync(join(tools, path), 'utf8');
    assert.match(source, /windows-task-action\.mjs/);
    assert.match(
      source,
      /New-ScheduledTaskAction\s+-Execute\s+\$taskSpec\.execute\s+-Argument\s+\$taskSpec\.arguments/,
    );
    const install = source.slice(
      source.indexOf(name === 'Updater' ? "      'Install' {" : 'function Invoke-Install('),
    );
    assert.ok(
      install.indexOf('$actionJson =') < install.indexOf('Copy-Item'),
      `${name} must preflight before copying`,
    );
    assert.ok(
      install.indexOf('$actionJson =') < install.indexOf('Register-ScheduledTask'),
      `${name} must preflight before registration`,
    );
  });
}

test('Sync, Relay, and Updater preserve their launcher arguments under headless conhost', () => {
  for (const [name, argumentsLine] of [
    ['Sync', '-File "C:\\docket sync\\launch.ps1" -Node "C:\\node.exe" -WorktreeRoot "C:\\tree"'],
    ['Relay', '-File "C:\\docket relay\\launch.ps1" -Node "C:\\node.exe"'],
    [
      'Updater',
      '-File "C:\\docket updater\\launch.ps1" -Node "C:\\node.exe" -Config "C:\\config.json" -Log "C:\\updater.log"',
    ],
  ]) {
    const action = scheduledTaskAction({
      powershell,
      arguments: `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass ${argumentsLine}`,
      conhost,
      build: 17763,
      exists: () => true,
    });
    assert.equal(action.execute, conhost, name);
    assert.equal(
      action.arguments,
      `--headless "${powershell}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass ${argumentsLine}`,
      name,
    );
  }
});

test('older Windows keeps the hidden PowerShell action', () => {
  const action = scheduledTaskAction({
    powershell,
    arguments: '-WindowStyle Hidden -File "launch.ps1"',
    conhost,
    build: 17762,
    exists: () => false,
  });
  assert.deepEqual(action, {
    execute: powershell,
    arguments: '-WindowStyle Hidden -File "launch.ps1"',
  });
});

test('missing conhost fails closed on supported Windows before any task change', () => {
  assert.throws(
    () =>
      scheduledTaskAction({
        powershell,
        arguments: '-WindowStyle Hidden',
        conhost,
        build: 17763,
        exists: () => false,
      }),
    /existing task was left unchanged/,
  );
});

test('CLI generates a concrete task action and rejects a missing conhost', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dkt245-action-'));
  try {
    const host = join(dir, 'conhost.exe');
    writeFileSync(host, 'fixture');
    const args = [
      '--powershell',
      powershell,
      '--arguments-base64',
      Buffer.from('-WindowStyle Hidden -File "launch.ps1"').toString('base64'),
      '--conhost',
      host,
      '--build',
      '17763',
    ];
    const good = spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8' });
    assert.equal(good.status, 0, good.stderr);
    assert.deepEqual(JSON.parse(good.stdout), {
      execute: host,
      arguments: `--headless "${powershell}" -WindowStyle Hidden -File "launch.ps1"`,
    });
    rmSync(host);
    assert.equal(existsSync(host), false);
    const bad = spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /existing task was left unchanged/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI emits ASCII-only JSON for a non-ASCII launcher path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dkt245-unicode-'));
  try {
    const host = join(dir, 'conhost.exe');
    writeFileSync(host, 'fixture');
    const launcher = 'C:\\Users\\Jos\u00e9\\docket sync\\launch.ps1';
    const argumentsLine = `-WindowStyle Hidden -File "${launcher}"`;
    const result = spawnSync(
      process.execPath,
      [
        helper,
        '--powershell',
        powershell,
        '--arguments-base64',
        Buffer.from(argumentsLine, 'utf8').toString('base64'),
        '--conhost',
        host,
        '--build',
        '17763',
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\\u00e9/i);
    assert.doesNotMatch(result.stdout, /[^\x00-\x7f]/);
    assert.equal(
      JSON.parse(result.stdout).arguments,
      `--headless "${powershell}" ${argumentsLine}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Updater replaces a legacy action even when its config is unchanged', () => {
  const source = readFileSync(join(tools, 'docket-deploy/manage.ps1'), 'utf8');
  assert.match(source, /\$sameAction\s*=\s*\(\[string\]\$registeredAction\.Execute/);
  assert.match(source, /\$owner\.node\s+-ieq\s+\$nodePath\s+-and\s+\$sameAction/);
});
