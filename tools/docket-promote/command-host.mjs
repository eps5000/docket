/** Host adapters for the two fixed Workflow commands. Deploy output stays in a private file. */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isSha } from './commands.mjs';

const exec = promisify(execFile);
const home = () => {
  if (!process.env.LOCALAPPDATA) throw new Error('LOCALAPPDATA is unavailable');
  return join(process.env.LOCALAPPDATA, 'docket-promote');
};

async function cli(file, args) {
  const { stdout } = await exec(file, args, {
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return stdout.trim();
}

export async function hostSettings() {
  const root = home();
  const config = join(root, 'deploy-live.json');
  const parsed = JSON.parse(await readFile(config, 'utf8'));
  if (parsed.runsRule !== 'live') throw new Error('promote deploy config is not live');
  const repo = parsed.githubRepo ?? 'eps5000/docket';
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))
    throw new Error('promote GitHub repository is invalid');
  const url = parsed.url ?? 'http://127.0.0.1:7420';
  const origin = new URL(url);
  if (origin.protocol !== 'https:' && origin.hostname !== '127.0.0.1')
    throw new Error('remote Docket URL must use HTTPS');
  return { root, config, repo, url: origin.href };
}

export async function githubAdapters(repo) {
  return {
    resolveCommit: async (short) => {
      if (!/^[0-9a-f]{7,40}$/i.test(short)) throw new Error('invalid live commit');
      const sha = await cli('gh', ['api', `repos/${repo}/commits/${short}`, '--jq', '.sha']);
      if (!isSha(sha) || !sha.toLowerCase().startsWith(short.toLowerCase()))
        throw new Error('unresolved live commit');
      return sha.toLowerCase();
    },
    compare: async (accepted, live) => {
      if (!isSha(accepted) || !isSha(live)) throw new Error('invalid comparison');
      const status = await cli('gh', [
        'api',
        `repos/${repo}/compare/${accepted}...${live}`,
        '--jq',
        '.status',
      ]);
      if (!['ahead', 'behind', 'identical', 'diverged'].includes(status))
        throw new Error('unreadable comparison');
      return status;
    },
  };
}

export async function liveCommit(request, resolveCommit, url) {
  const response = await request(new URL('/api/bootstrap', url), {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('bootstrap unavailable');
  const version = (await response.json()).server_version;
  const short = /^.+\+g([0-9a-f]{7,40})$/i.exec(version)?.[1];
  if (!short) throw new Error('live version has no commit');
  return resolveCommit(short);
}

export async function updaterState() {
  if (!process.env.LOCALAPPDATA) throw new Error('LOCALAPPDATA is unavailable');
  const configPath = join(process.env.LOCALAPPDATA, 'docket-updater', 'config.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  if (typeof config.stateDir !== 'string' || !/^[A-Za-z]:[\\/]/.test(config.stateDir))
    throw new Error('updater state directory is unreadable');
  try {
    return JSON.parse(await readFile(join(config.stateDir, 'updater-state.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null; // Installed but no update attempted.
    throw error;
  }
}

/** Exclude the long-lived 'serve' process; only a manual deploy is a writer. */
export async function deployProcesses() {
  const output = await cli('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    'Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress',
  ]);
  if (!output) return [];
  const parsed = JSON.parse(output);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return deployProcessRows(rows);
}

export function deployProcessRows(rows) {
  if (!Array.isArray(rows)) throw new Error('process inventory is invalid');
  return rows
    .filter((row) => {
      const line = String(row.CommandLine ?? '');
      if (!line && row.ProcessId)
        throw Object.assign(new Error('node process command is unreadable'), {
          code: 'DEPLOY_PROCESS_UNREADABLE',
        });
      return /docket-deploy\.mjs[\s"']+deploy(?:\s|$)/i.test(line);
    })
    .map((row) => ({ pid: row.ProcessId }));
}

export async function deploy(sha, config, root) {
  if (!isSha(sha)) throw new Error('accepted commit is invalid');
  const program = join(root, 'app', 'deploy', 'docket-deploy.mjs');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const log = await open(
    join(root, `deploy-attempt-${Date.now()}-${randomUUID()}.log`),
    'wx',
    0o600,
  );
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [program, 'deploy', '--sha', sha, '--config', config], {
        windowsHide: true,
        stdio: ['ignore', log.fd, log.fd],
      });
      child.once('error', reject);
      child.once('exit', (code) => resolve(code));
    });
  } finally {
    await log.close();
  }
}
