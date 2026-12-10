import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tool = join(root, 'tools', 'docket-deploy');
const psHarness = join(root, 'server', 'tests', 'fixtures', 'docket-updater-manage-harness.ps1');
const loadTool = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(tool, path)).href);
const { serve } = await loadTool('lib/updater.mjs');
const { requestUpdaterStop } = await loadTool('lib/state.mjs');

// Every install action below is a real child process (PowerShell or bash, and for an install a
// Node child that validates the config). Nothing on these paths sleeps or retries: the harness
// fakes Start-Sleep and the Scheduled Tasks calls. The time is process start-up, which depends on
// runner load: a PowerShell action takes about 0.7 s on an idle host and 1.7 to 1.9 s on a loaded
// merge-queue runner (DKT-165: 3 actions took 5,075 ms and failed vitest's 5 s default; 2 took
// 3,876 ms; 10 took 18,385 ms). So the limit is per process, about 10x the slowest observed: a
// stuck process is killed and named. A test's timeout covers the most processes any test runs at
// that limit, so it never fires before a named process limit and doesn't depend on runner load.
const PROCESS_LIMIT_MS = 20_000;
const TEST_LIMIT_MS = 10 * PROCESS_LIMIT_MS; // the lifecycle tests run 10 actions, the most

function run(label: string, executable: string, args: string[], env?: NodeJS.ProcessEnv) {
  const result = spawnSync(executable, args, { env, encoding: 'utf8', timeout: PROCESS_LIMIT_MS });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    throw new Error(
      `${label} did not finish within ${PROCESS_LIMIT_MS} ms and was stopped (environment or performance, not an assertion)`,
    );
  }
  if (result.error) throw result.error;
  return { code: result.status, output: result.stdout + result.stderr };
}

function isolated(test: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'docket updater install '));
  const resolved = realpathSync(dir);
  if (!resolved.startsWith(realpathSync(tmpdir()) + sep)) throw new Error('unsafe test cleanup');
  try {
    test(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function config(path: string, url = 'http://127.0.0.1:7431') {
  writeFileSync(
    path,
    JSON.stringify({
      composeDir: '/tmp/docket proof',
      url,
      updaterCredential: 'test-secret-token',
    }),
  );
}

const jsonFile = (path: string) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));

function managedFiles(manage: string, name: 'AppFiles' | 'LibFiles') {
  const list = manage.match(new RegExp(`\\$script:${name} = @\\(([\\s\\S]*?)\\)`))?.[1];
  if (!list) throw new Error(`missing ${name} list in manage.ps1`);
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]).sort();
}

function powershell(action: string, env: Record<string, string>, expect = 'Installed') {
  const executable = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
  const args = [
    '-NoProfile',
    ...(process.platform === 'win32' ? ['-ExecutionPolicy', 'Bypass'] : []),
    '-File',
    psHarness,
  ];
  return run(`PowerShell ${action}`, executable, args, {
    ...process.env,
    ...env,
    MANAGE_SCRIPT: join(tool, 'manage.ps1'),
    TEST_NODE: process.execPath,
    TEST_ACTION: action,
    TEST_EXPECT: expect,
  });
}

function launch(configPath: string, log: string, fakeNode: string) {
  const executable = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
  return run('PowerShell launcher', executable, [
    '-NoProfile',
    ...(process.platform === 'win32' ? ['-ExecutionPolicy', 'Bypass'] : []),
    '-File',
    join(tool, 'launch.ps1'),
    '-Node',
    fakeNode,
    '-Config',
    configPath,
    '-Log',
    log,
  ]);
}

function shell(path: string, contents: string) {
  writeFileSync(path, contents, { mode: 0o755 });
}

function linux(action: string, env: Record<string, string>, args: string[]) {
  return run(
    `Linux ${action}`,
    'bash',
    ['-c', '. "$INSTALL_SCRIPT"; run_install "$@"', 'test', action, ...args],
    { ...process.env, ...env, INSTALL_SCRIPT: join(tool, 'linux', 'install.sh') },
  );
}

describe('updater installation with fake service commands', { timeout: TEST_LIMIT_MS }, () => {
  it('Windows installer copies every library module and direct app dependency', () => {
    const manage = readFileSync(join(tool, 'manage.ps1'), 'utf8');
    const appFiles = managedFiles(manage, 'AppFiles');
    const libFiles = managedFiles(manage, 'LibFiles');
    expect(libFiles).toEqual(
      readdirSync(join(tool, 'lib'))
        .filter((name) => name.endsWith('.mjs'))
        .sort(),
    );
    expect(appFiles).toEqual(
      expect.arrayContaining(['docket-deploy.mjs', 'launch.ps1', 'manage.ps1']),
    );

    const program = readFileSync(join(tool, 'docket-deploy.mjs'), 'utf8');
    const imports = [...program.matchAll(/(?:from\s+|import\()['"]\.\/([^'"]+)['"]/g)].map(
      (match) => match[1]!,
    );
    for (const imported of imports) {
      if (imported.startsWith('lib/')) expect(libFiles).toContain(imported.slice(4));
      else expect(appFiles).toContain(imported);
    }
    const launch = readFileSync(join(tool, 'launch.ps1'), 'utf8');
    const launchImports = [...launch.matchAll(/Join-Path\s+\$PSScriptRoot\s+'([^']+)'/g)].map(
      (match) => match[1],
    );
    expect(launchImports).toContain('docket-deploy.mjs');
    for (const imported of launchImports) expect(appFiles).toContain(imported);
  });

  it('Windows Verify flags a stale app file and Install refreshes it with identical settings', () =>
    isolated((dir) => {
      const source = join(dir, 'source config.json');
      const app = join(dir, 'install with spaces');
      const task = join(dir, 'fake-task.json');
      const calls = join(dir, 'calls.txt');
      config(source);
      writeFileSync(calls, '');
      const env = {
        INSTALL_ROOT: app,
        SOURCE_CONFIG: source,
        FAKE_TASK_STATE: task,
        FAKE_CALLS: calls,
      };

      expect(powershell('Install', env).code).toBe(0);
      const installed = join(app, 'app', 'docket-deploy.mjs');
      const sourceProgram = readFileSync(join(tool, 'docket-deploy.mjs'));
      writeFileSync(installed, 'older docket-deploy engine\n');

      const stale = powershell('Verify', env);
      expect(stale.code).toBe(1);
      expect(stale.output).toContain('app file mismatch');
      const refreshed = powershell('Install', env);
      expect(refreshed.code, refreshed.output).toBe(0);
      expect(refreshed.output).not.toContain('no changes');
      expect(readFileSync(installed)).toEqual(sourceProgram);
      expect(powershell('Verify', env).code).toBe(0);
    }));

  it('Windows restarts a running updater after refreshing stale app files', () =>
    isolated((dir) => {
      const source = join(dir, 'source config.json');
      const app = join(dir, 'install');
      const task = join(dir, 'fake-task.json');
      const calls = join(dir, 'calls.txt');
      config(source);
      writeFileSync(calls, '');
      const env = {
        INSTALL_ROOT: app,
        SOURCE_CONFIG: source,
        FAKE_TASK_STATE: task,
        FAKE_CALLS: calls,
        FAKE_UPDATER_LIVE: '1',
      };
      expect(powershell('Install', env).code).toBe(0);
      const oldTask = jsonFile(task);
      writeFileSync(task, JSON.stringify({ ...oldTask, state: 'Running' }));
      const state = join(app, 'state', 'keep.json');
      writeFileSync(state, '{}');
      const installed = join(app, 'app', 'lib', 'gates.mjs');
      writeFileSync(installed, 'old gates\n');

      const result = powershell('Install', env);
      expect(result.code, result.output).toBe(0);
      expect(readFileSync(installed)).toEqual(readFileSync(join(tool, 'lib', 'gates.mjs')));
      expect(jsonFile(task).state).toBe('Running');
      expect(readFileSync(state, 'utf8')).toBe('{}');
      expect(readFileSync(calls, 'utf8').trim().split(/\r?\n/)).toEqual([
        'register',
        'stop',
        'start',
      ]);
      expect(powershell('Verify', env, 'Running').code).toBe(0);
    }));

  it('Windows accepts a live updater whose lock write matches its start despite old creation time', () =>
    isolated((dir) => {
      const source = join(dir, 'source config.json');
      const app = join(dir, 'install');
      const task = join(dir, 'fake-task.json');
      const calls = join(dir, 'calls.txt');
      config(source);
      writeFileSync(calls, '');
      const env = {
        INSTALL_ROOT: app,
        SOURCE_CONFIG: source,
        FAKE_TASK_STATE: task,
        FAKE_CALLS: calls,
        FAKE_LOCK_PROCESS: '1',
        FAKE_LOCK_CREATED: '2026-11-30T16:23:09.000Z',
        FAKE_LOCK_WRITTEN: '2026-12-09T18:11:07.750Z',
        FAKE_PROCESS_STARTED: '2026-12-09T18:11:07.430Z',
      };
      expect(powershell('Install', env).code).toBe(0);
      const originalTask = jsonFile(task);
      writeFileSync(task, JSON.stringify({ ...originalTask, state: 'Running' }));
      writeFileSync(join(app, 'state', 'updater.lock'), '24192');

      const proof = powershell('Verify', env, 'Running');
      expect(proof.code, proof.output).toBe(0);
      const wrongProgram = powershell('Verify', { ...env, FAKE_BAD_PROGRAM: '1' }, 'Running');
      expect(wrongProgram.code).toBe(1);
      expect(wrongProgram.output).toContain('another process');
    }));

  it('Windows owns a copied config and state, updates changed settings, and retains only logs', () =>
    isolated((dir) => {
      const source = join(dir, 'source config.json');
      const app = join(dir, 'install with spaces');
      const task = join(dir, 'fake-task.json');
      const calls = join(dir, 'calls.txt');
      config(source);
      writeFileSync(calls, '');
      const env = {
        INSTALL_ROOT: app,
        SOURCE_CONFIG: source,
        FAKE_TASK_STATE: task,
        FAKE_CALLS: calls,
      };

      const first = powershell('Install', env);
      expect(first.code, first.output).toBe(0);
      expect(first.output).not.toContain('test-secret-token');
      const firstTask = jsonFile(task);
      if (process.platform === 'win32') {
        expect(firstTask.execute).toMatch(/conhost\.exe$/i);
        expect(firstTask.arguments).toMatch(/^--headless "[^"]*powershell\.exe" -NoProfile/);
      }
      const installed = jsonFile(join(app, 'config.json'));
      expect(installed.stateDir).toBe(join(app, 'state'));
      expect(readFileSync(source, 'utf8')).toContain('test-secret-token');
      expect(powershell('Install', env).output).toContain('no changes');
      expect(readFileSync(calls, 'utf8').match(/register/g)).toHaveLength(1);
      expect(powershell('Status', env)).toMatchObject({ code: 0 });

      if (process.platform === 'win32') {
        // A matching config must still repair a pre-fix action on reinstall.
        writeFileSync(
          task,
          JSON.stringify({
            ...firstTask,
            execute: join(
              process.env.WINDIR!,
              'System32',
              'WindowsPowerShell',
              'v1.0',
              'powershell.exe',
            ),
            arguments: firstTask.arguments.replace(/^--headless "[^"]*powershell\.exe" /, ''),
          }),
        );
        const repaired = powershell('Install', env);
        expect(repaired.code, repaired.output).toBe(0);
        expect(jsonFile(task).execute).toMatch(/conhost\.exe$/i);
        expect(readFileSync(calls, 'utf8').match(/register/g)).toHaveLength(2);
        const beforeFailedPreflight = readFileSync(task, 'utf8');
        const failed = powershell('Install', { ...env, WINDIR: join(dir, 'no-conhost') });
        expect(failed.code).toBe(1);
        expect(failed.output).toContain('safe scheduled-task action');
        expect(readFileSync(task, 'utf8')).toBe(beforeFailedPreflight);
        expect(readFileSync(calls, 'utf8').match(/register/g)).toHaveLength(2);
      }

      const inside = join(app, 'state', 'source config.json');
      config(inside);
      const insideInstall = powershell('Install', { ...env, SOURCE_CONFIG: inside });
      expect(insideInstall.code).toBe(1);
      expect(insideInstall.output).toContain('outside the owned install root');
      expect(existsSync(inside)).toBe(true);
      expect(readFileSync(calls, 'utf8').match(/register/g)).toHaveLength(
        process.platform === 'win32' ? 2 : 1,
      );

      writeFileSync(join(app, 'state', 'stale.json'), '{}');
      writeFileSync(join(app, 'updater.log'), 'safe log line\n');
      config(source, 'http://127.0.0.1:7439');
      const updated = powershell('Install', env);
      expect(updated.code).toBe(0);
      expect(updated.output).not.toContain('test-secret-token');
      expect(readFileSync(calls, 'utf8').match(/register/g)).toHaveLength(
        process.platform === 'win32' ? 3 : 2,
      );
      expect(jsonFile(join(app, 'config.json')).url).toBe('http://127.0.0.1:7439');
      expect(existsSync(join(app, 'state', 'stale.json'))).toBe(false);

      const failedStatus = powershell('Status', { ...env, FAKE_STATUS_FAIL: '1' });
      expect(failedStatus.code).toBe(1);
      expect(failedStatus.output).toContain('scheduler unavailable');
      expect(powershell('Disable', env).code).toBe(0);
      expect(powershell('Remove', env).code).toBe(0);
      expect(powershell('Verify', env, 'Removed').code).toBe(0);
      expect(existsSync(task)).toBe(false);
      expect(existsSync(join(app, 'config.json'))).toBe(false);
      expect(existsSync(join(app, 'state'))).toBe(false);
      expect(readFileSync(join(app, 'updater.log'), 'utf8')).toBe('safe log line\n');
      expect(readFileSync(source, 'utf8')).toContain('test-secret-token');
      expect(powershell('Remove', env).code).toBe(0);
    }));

  it('Windows launcher redacts a configured credential from a failing dependency', () =>
    isolated((dir) => {
      const source = join(dir, 'source config.json');
      const log = join(dir, 'updater.log');
      const fakeNode = join(dir, process.platform === 'win32' ? 'fake node.cmd' : 'fake node');
      config(source);
      shell(
        fakeNode,
        process.platform === 'win32'
          ? '@echo off\r\necho dependency failed: test-secret-token 1>&2\r\nexit /b 2\r\n'
          : '#!/bin/sh\necho "dependency failed: test-secret-token" >&2\nexit 2\n',
      );
      const result = launch(source, log, fakeNode);
      expect(result.code, result.output).toBe(2);
      expect(readFileSync(log, 'utf8')).toContain('dependency failed: <redacted>');
      expect(readFileSync(log, 'utf8')).not.toContain('test-secret-token');
    }));

  it('serve redacts a configured credential from the captured journal stream', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docket updater journal '));
    try {
      const journal = join(dir, 'journal.log');
      const cfg = {
        stateDir: join(dir, 'state'),
        url: 'http://127.0.0.1:7431',
        container: 'docket-proof',
        githubRepo: 'eps5000/docket',
        updaterCredential: 'test-secret-token',
      };
      const sys = {
        platform: 'linux',
        now: () => Date.now(),
        run: async () => ({ code: 1, stdout: '', stderr: 'fake failure: test-secret-token' }),
        http: async () => {
          throw new Error('fake HTTP failure: test-secret-token');
        },
        out: (line: string) => appendFileSync(journal, line + '\n'),
        sleep: async () => requestUpdaterStop(cfg),
      };
      expect(await serve(sys, cfg)).toBe(0);
      const captured = readFileSync(journal, 'utf8');
      expect(captured).toContain('fake HTTP failure: <redacted>');
      expect(captured).not.toContain('test-secret-token');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Windows refuses an unowned task or directory', () =>
    isolated((dir) => {
      const source = join(dir, 'source.json');
      const app = join(dir, 'foreign install');
      const task = join(dir, 'fake-task.json');
      const calls = join(dir, 'calls.txt');
      config(source);
      mkdirSync(app);
      writeFileSync(join(app, 'foreign.txt'), 'keep');
      writeFileSync(calls, '');
      const env = {
        INSTALL_ROOT: app,
        SOURCE_CONFIG: source,
        FAKE_TASK_STATE: task,
        FAKE_CALLS: calls,
      };
      expect(powershell('Install', env).code).toBe(1);
      expect(powershell('Remove', env).code).toBe(1);
      expect(readFileSync(join(app, 'foreign.txt'), 'utf8')).toBe('keep');
      expect(existsSync(task)).toBe(false);

      const otherRoot = join(dir, 'other install');
      writeFileSync(
        task,
        JSON.stringify({
          name: 'Docket Updater Test',
          state: 'Ready',
          arguments: '-File "foreign.ps1"',
        }),
      );
      const other = powershell('Install', { ...env, INSTALL_ROOT: otherRoot });
      expect(other.code).toBe(1);
      expect(other.output).toContain('another installation');
      expect(existsSync(otherRoot)).toBe(false);
    }));

  it('uses the host filesystem case rules for a case-distinct source sibling', () =>
    isolated((dir) => {
      const sourceDir = join(dir, 'docket');
      const app = join(dir, 'Docket');
      const source = join(sourceDir, 'source config.json');
      const task = join(dir, 'fake-task.json');
      const calls = join(dir, 'calls.txt');
      mkdirSync(sourceDir);
      config(source);
      writeFileSync(calls, '');
      const env = {
        INSTALL_ROOT: app,
        SOURCE_CONFIG: source,
        FAKE_TASK_STATE: task,
        FAKE_CALLS: calls,
      };
      const result = powershell('Install', env);
      if (process.platform === 'win32') {
        expect(result.code).toBe(1);
        expect(result.output).toContain('outside the owned install root');
        expect(existsSync(task)).toBe(false);
      } else {
        expect(result.code, result.output).toBe(0);
        expect(powershell('Remove', env).code).toBe(0);
        expect(existsSync(task)).toBe(false);
      }
      expect(readFileSync(source, 'utf8')).toContain('test-secret-token');
    }));

  it.skipIf(process.platform !== 'linux')(
    'Linux owns a copied config and state, updates changed settings, and retains journal logs',
    () =>
      isolated((dir) => {
        const bin = join(dir, 'fake bin');
        const source = join(dir, 'source config.json');
        const app = join(dir, 'install with spaces');
        const units = join(dir, 'units with spaces');
        const calls = join(dir, 'calls.txt');
        const serviceState = join(dir, 'service-state');
        const journal = join(dir, 'journal.log');
        mkdirSync(bin);
        mkdirSync(units);
        config(source);
        writeFileSync(calls, '');
        writeFileSync(journal, 'safe journal line\n');
        shell(
          join(bin, 'id'),
          '#!/bin/sh\ncase "$1" in -nG) echo docker;; -gn) echo "$FAKE_GROUP";; *) exit 0;; esac\n',
        );
        shell(join(bin, 'runuser'), '#!/bin/sh\nexit 0\n');
        shell(join(bin, 'chown'), '#!/bin/sh\nexit 0\n');
        shell(
          join(bin, 'install'),
          '#!/usr/bin/env bash\nargs=()\nwhile (($#)); do case "$1" in -o|-g) shift 2;; *) args+=("$1"); shift;; esac; done\nexec /usr/bin/install "${args[@]}"\n',
        );
        shell(join(bin, 'systemd-analyze'), '#!/bin/sh\nexit 0\n');
        shell(
          join(bin, 'systemctl'),
          `#!/bin/sh
echo "$*" >> "$FAKE_CALLS"
case "$1" in
  enable) echo running > "$FAKE_SYSTEMD_STATE"; echo enabled > "$FAKE_SYSTEMD_ENABLED" ;;
  start) echo running > "$FAKE_SYSTEMD_STATE" ;;
  stop) echo stopped > "$FAKE_SYSTEMD_STATE" ;;
  disable) echo disabled > "$FAKE_SYSTEMD_ENABLED" ;;
  is-active) test "$(cat "$FAKE_SYSTEMD_STATE" 2>/dev/null)" = running ;;
  is-enabled) cat "$FAKE_SYSTEMD_ENABLED" ;;
  status) if test "$FAKE_STATUS_FAIL" = 1; then echo 'service failed' >&2; exit 1; fi; echo 'active (running)' ;;
esac
`,
        );
        const user = spawnSync('/usr/bin/id', ['-un'], { encoding: 'utf8' }).stdout.trim();
        const group = spawnSync('/usr/bin/id', ['-gn'], { encoding: 'utf8' }).stdout.trim();
        const env = {
          PATH: `${bin}:${process.env.PATH}`,
          FAKE_GROUP: group,
          FAKE_CALLS: calls,
          FAKE_SYSTEMD_STATE: serviceState,
          FAKE_SYSTEMD_ENABLED: join(dir, 'enabled'),
          FAKE_STATUS_FAIL: '0',
        };
        const args = [
          '--user',
          user,
          '--config',
          source,
          '--app',
          app,
          '--name',
          'docket-updater-test',
          '--unit-dir',
          units,
        ];
        const first = linux('install', env, args);
        expect(first.code, first.output).toBe(0);
        expect(first.output).not.toContain('test-secret-token');
        expect(jsonFile(join(app, 'config.json')).stateDir).toBe(join(app, 'state'));
        expect(linux('install', env, args).output).toContain('no changes');
        expect(readFileSync(calls, 'utf8').match(/enable --now/g)).toHaveLength(1);
        expect(linux('status', env, args).code).toBe(0);

        const inside = join(app, 'state', 'source config.json');
        config(inside);
        const insideArgs = [...args];
        insideArgs[insideArgs.indexOf('--config') + 1] = inside;
        const insideInstall = linux('install', env, insideArgs);
        expect(insideInstall.code).toBe(2);
        expect(insideInstall.output).toContain('outside the owned install app');
        expect(existsSync(inside)).toBe(true);
        expect(readFileSync(calls, 'utf8').match(/enable --now/g)).toHaveLength(1);

        const unitPath = join(units, 'docket-updater-test.service');
        const unitText = readFileSync(unitPath, 'utf8');
        writeFileSync(
          unitPath,
          `# ${app}/docket-deploy.mjs\n[Unit]\nDescription=foreign service\n`,
        );
        const callsBeforeForeign = readFileSync(calls, 'utf8');
        const foreignRemove = linux('remove', env, args);
        expect(foreignRemove.code).toBe(1);
        expect(foreignRemove.output).toContain('unowned or changed unit');
        expect(existsSync(join(app, 'config.json'))).toBe(true);
        expect(readFileSync(calls, 'utf8')).toBe(callsBeforeForeign);
        config(source, 'http://127.0.0.1:7439');
        const foreignUpdate = linux('install', env, args);
        expect(foreignUpdate.code).toBe(1);
        expect(foreignUpdate.output).toContain('unowned or changed unit');
        expect(readFileSync(calls, 'utf8')).toBe(callsBeforeForeign);
        writeFileSync(unitPath, unitText);

        writeFileSync(join(app, 'state', 'stale.json'), '{}');
        const updated = linux('install', env, args);
        expect(updated.code).toBe(0);
        expect(updated.output).not.toContain('test-secret-token');
        expect(readFileSync(calls, 'utf8').match(/enable --now/g)).toHaveLength(2);
        expect(existsSync(join(app, 'state', 'stale.json'))).toBe(false);
        expect(jsonFile(join(app, 'config.json')).url).toBe('http://127.0.0.1:7439');
        const failedStatus = linux('status', { ...env, FAKE_STATUS_FAIL: '1' }, args);
        expect(failedStatus.code).toBe(1);
        expect(failedStatus.output).toContain('service failed');
        expect(linux('remove', env, args).code).toBe(0);
        expect(existsSync(app)).toBe(false);
        expect(existsSync(join(units, 'docket-updater-test.service'))).toBe(false);
        expect(readFileSync(source, 'utf8')).toContain('test-secret-token');
        expect(readFileSync(journal, 'utf8')).toBe('safe journal line\n');
        expect(linux('remove', env, args).code).toBe(0);
      }),
  );

  it.skipIf(process.platform !== 'linux')('Linux refuses an unowned app', () =>
    isolated((dir) => {
      const bin = join(dir, 'fake bin');
      const source = join(dir, 'source.json');
      const app = join(dir, 'foreign app');
      const units = join(dir, 'units');
      mkdirSync(bin);
      mkdirSync(app);
      mkdirSync(units);
      config(source);
      writeFileSync(join(app, 'foreign.txt'), 'keep');
      shell(
        join(bin, 'id'),
        '#!/bin/sh\ncase "$1" in -nG) echo docker;; -gn) echo root;; *) exit 0;; esac\n',
      );
      shell(join(bin, 'runuser'), '#!/bin/sh\nexit 0\n');
      const env = { PATH: `${bin}:${process.env.PATH}` };
      const result = linux('install', env, [
        '--user',
        'root',
        '--config',
        source,
        '--app',
        app,
        '--unit-dir',
        units,
      ]);
      expect(result.code).not.toBe(0);
      expect(result.output).toContain('unowned');
      expect(readFileSync(join(app, 'foreign.txt'), 'utf8')).toBe('keep');
    }),
  );

  it.skipIf(process.platform !== 'linux')('systemd parses the rendered unit', () =>
    isolated((dir) => {
      const unit = readFileSync(join(tool, 'linux', 'docket-updater.service'), 'utf8')
        .replaceAll('__USER__', 'root')
        .replaceAll('__APP__', '/opt/docket updater')
        .replaceAll('__NODE__', '/bin/true')
        .replaceAll('__CONFIG__', '/opt/docket updater/config.json');
      const path = join(dir, 'docket-updater-test.service');
      writeFileSync(path, unit);
      expect(spawnSync('bash', ['-n', join(tool, 'linux', 'install.sh')]).status).toBe(0);
      expect(spawnSync('systemd-analyze', ['verify', path]).status).toBe(0);
    }),
  );
});
