import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tool = join(root, 'tools', 'docket-deploy');
const psHarness = join(root, 'server', 'tests', 'fixtures', 'docket-updater-manage-harness.ps1');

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

function powershell(action: string, env: Record<string, string>, expect = 'Installed') {
  const executable = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
  const args = [
    '-NoProfile',
    ...(process.platform === 'win32' ? ['-ExecutionPolicy', 'Bypass'] : []),
    '-File',
    psHarness,
  ];
  const result = spawnSync(executable, args, {
    env: {
      ...process.env,
      ...env,
      MANAGE_SCRIPT: join(tool, 'manage.ps1'),
      TEST_NODE: process.execPath,
      TEST_ACTION: action,
      TEST_EXPECT: expect,
    },
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { code: result.status, output: result.stdout + result.stderr };
}

function shell(path: string, contents: string) {
  writeFileSync(path, contents, { mode: 0o755 });
}

function linux(action: string, env: Record<string, string>, args: string[]) {
  const result = spawnSync(
    'bash',
    ['-c', '. "$INSTALL_SCRIPT"; run_install "$@"', 'test', action, ...args],
    {
      env: { ...process.env, ...env, INSTALL_SCRIPT: join(tool, 'linux', 'install.sh') },
      encoding: 'utf8',
    },
  );
  if (result.error) throw result.error;
  return { code: result.status, output: result.stdout + result.stderr };
}

describe('updater installation with fake service commands', () => {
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
      const installed = jsonFile(join(app, 'config.json'));
      expect(installed.stateDir).toBe(join(app, 'state'));
      expect(readFileSync(source, 'utf8')).toContain('test-secret-token');
      expect(powershell('Install', env).output).toContain('no changes');
      expect(readFileSync(calls, 'utf8').match(/register/g)).toHaveLength(1);
      expect(powershell('Status', env)).toMatchObject({ code: 0 });

      writeFileSync(join(app, 'state', 'stale.json'), '{}');
      writeFileSync(join(app, 'updater.log'), 'safe log line\n');
      config(source, 'http://127.0.0.1:7439');
      const updated = powershell('Install', env);
      expect(updated.code).toBe(0);
      expect(updated.output).not.toContain('test-secret-token');
      expect(readFileSync(calls, 'utf8').match(/register/g)).toHaveLength(2);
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

        writeFileSync(join(app, 'state', 'stale.json'), '{}');
        config(source, 'http://127.0.0.1:7439');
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
