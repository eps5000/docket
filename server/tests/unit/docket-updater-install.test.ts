import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const tool = join(fileURLToPath(new URL('../../../tools/docket-deploy/', import.meta.url)));
const file = (name: string) => readFileSync(join(tool, name), 'utf8');

describe('updater host installation', () => {
  it('installs a limited per-user logon task with restart and a cooperative stop', () => {
    const manage = file('manage.ps1');
    expect(manage).toMatch(/New-ScheduledTaskTrigger\s+-AtLogOn/);
    expect(manage).toMatch(/-LogonType Interactive\s+-RunLevel Limited/);
    expect(manage).toMatch(/-RestartCount\s+5/);
    expect(manage).toMatch(/['"]Start['"].*Start-ScheduledTask/s);
    expect(manage).toMatch(/['"]Stop['"].*stop/s);
    expect(manage).toMatch(/['"]Disable['"].*Disable-ScheduledTask/s);
    expect(manage).toMatch(/['"]Remove['"].*Unregister-ScheduledTask/s);
    expect(manage).not.toMatch(
      /Stop-Process|Stop-ScheduledTask|taskkill|\.Kill\(|Remove-Item[^\n]*-Recurse/i,
    );
    expect(file('launch.ps1')).toMatch(/serve --config/);
  });

  it('installs a systemd service as a docker-group user and stops without killing', () => {
    const unit = file('linux/docket-updater.service');
    const install = file('linux/install.sh');
    const stop = file('linux/stop.sh');
    expect(unit).toMatch(/User=__USER__/);
    expect(unit).toMatch(/ExecStart=.*serve --config/);
    expect(unit).toMatch(/ExecStop=.*stop\.sh/);
    expect(unit).toMatch(/KillMode=process/);
    expect(unit).toMatch(/SendSIGKILL=no/);
    expect(unit).toMatch(/Restart=on-failure/);
    expect(install).toMatch(/docker/);
    expect(install).toMatch(/systemctl enable/);
    // A library-copy loop once reused the service name and tried to enable watch.mjs.service.
    expect(install).not.toMatch(/\bname=\$\(basename/);
    expect(stop).toMatch(/ stop --config/);
    expect(stop).not.toMatch(/kill\s+-[1-9]|pkill|killall/);
  });

  it.skipIf(process.platform !== 'linux')(
    'parses the rendered systemd unit and shell scripts',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'docket-updater-unit-'));
      try {
        const unit = file('linux/docket-updater.service')
          .replaceAll('__USER__', 'root')
          .replaceAll('__APP__', '/opt/docket-updater')
          .replaceAll('__NODE__', '/bin/true')
          .replaceAll('__CONFIG__', '/etc/docket-updater/config.json');
        const path = join(dir, 'docket-updater-test.service');
        writeFileSync(path, unit);
        execFileSync('bash', ['-n', join(tool, 'linux/install.sh'), join(tool, 'linux/stop.sh')]);
        execFileSync('systemd-analyze', ['verify', path]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('ships only host-side installation files', () => {
    expect(existsSync(join(tool, 'manage.ps1'))).toBe(true);
    expect(existsSync(join(tool, 'linux/install.sh'))).toBe(true);
    expect(file('README.md')).toMatch(/docket-updater/);
  });
});
