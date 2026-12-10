/** Host-only release promoter. Importing this module has no side effects. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promoteResultCategory } from './commands.mjs';

const commandResult = (ok, log_tail) => ({ ok, log_tail });

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    return true;
  }
};

async function waitGone(pid, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (pidAlive(pid) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  return !pidAlive(pid);
}

async function taskkillTree(pid) {
  let killer;
  try {
    killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } catch {
    return false;
  }
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      killer.kill('SIGKILL');
      resolve(null);
    }, 5000);
    killer.once('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    killer.once('exit', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  return code === 0 && (await waitGone(pid));
}

async function stopTree(child) {
  if (!child.pid) return false;
  if (process.platform === 'win32') return taskkillTree(child.pid);
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
  return (await waitGone(child.pid)) && (await waitGone(-child.pid));
}

/** Output is deliberately not captured: commands and logs may contain secrets. */
export async function runShell(command, signal, cwd = process.cwd(), env = {}, step = 'unknown') {
  return new Promise((resolve) => {
    let settled = false;
    let aborting = false;
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      stdio: 'ignore',
      detached: process.platform !== 'win32',
      env: { ...process.env, ...env },
    });
    const finish = (result) => {
      if (!settled) {
        settled = true;
        signal.removeEventListener('abort', abort);
        resolve(result);
      }
    };
    const abort = async () => {
      if (settled || aborting) return;
      aborting = true;
      const stopped = await stopTree(child);
      finish(
        commandResult(
          false,
          stopped
            ? step === 'promote'
              ? 'promote_timeout_inspect'
              : 'timeout'
            : step === 'promote'
              ? 'promote_termination_unconfirmed_inspect'
              : 'termination_unconfirmed',
        ),
      );
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.once('error', () => {
      if (!aborting) finish(commandResult(false, 'start_failed'));
    });
    child.once('exit', (code) => {
      if (!aborting)
        finish(
          commandResult(
            code === 0,
            code === 0
              ? 'exit_0'
              : step === 'promote'
                ? promoteResultCategory(code)
                : `exit_${Number.isInteger(code) ? code : 'signal'}`,
          ),
        );
    });
  });
}

/** One poll processes only exact owner-accept events; a durable ledger blocks replay. */
export function createPromoteRunner({
  baseUrl,
  capability,
  request = fetch,
  ledger,
  runCommand = runShell,
  commandTimeoutMs = 10 * 60_000,
}) {
  if (!baseUrl || !capability || !ledger || commandTimeoutMs < 1 || commandTimeoutMs > 60 * 60_000)
    throw new Error('Host runner configuration is incomplete.');
  const headers = { 'x-docket-host-capability': capability };
  const url = (path) => new URL(path, baseUrl).toString();
  const json = async (path, init = {}) => {
    const response = await request(url(path), {
      ...init,
      headers: { ...headers, ...(init.headers ?? {}) },
      signal: init.signal ?? AbortSignal.timeout(35_000),
    });
    if (!response.ok) throw new Error(`Docket host route returned ${response.status}.`);
    return response.json();
  };
  const report = (body) =>
    json('/agent/promote-result', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const execute = async (command, acceptedCommit, step, codeRelease = true) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), commandTimeoutMs);
    try {
      const result = await runCommand(
        command,
        controller.signal,
        undefined,
        {
          DOCKET_PROMOTE_ACCEPTED_SHA: acceptedCommit ?? '',
          DOCKET_PROMOTE_CODE_RELEASE: codeRelease ? 'true' : 'false',
        },
        step,
      );
      return {
        ok: result.ok === true,
        log_tail: String(result.log_tail ?? (result.ok ? 'exit_0' : 'exit_failed')).slice(0, 500),
      };
    } catch {
      return commandResult(
        false,
        controller.signal.aborted
          ? step === 'promote'
            ? 'promote_timeout_inspect'
            : 'timeout'
          : 'start_failed',
      );
    } finally {
      clearTimeout(timer);
    }
  };
  const promote = async (epic, eventCursor) => {
    const configPath = `/agent/promote-config?epic=${encodeURIComponent(epic)}&event_cursor=${encodeURIComponent(eventCursor)}`;
    const config = await json(configPath);
    if (!config.smoke_command || !['running', 'promoted'].includes(config.state)) return;
    if (config.state === 'running' && config.code_release !== false && !config.promote_command)
      return;
    const runStep = async (step) => {
      const current = await json(configPath);
      if (
        current.accept_decision_id !== config.accept_decision_id ||
        current.code_release !== config.code_release ||
        current.state !== (step === 'promote' ? 'running' : 'promoted')
      )
        return false;
      const command = step === 'promote' ? current.promote_command : current.smoke_command;
      if (!command && !(step === 'promote' && current.code_release === false)) return false;
      const key = `${config.epic}:${config.accept_decision_id}:${step}`;
      if (await ledger.has(key)) return false;
      if ((await ledger.mark(key)) === false) return false;
      const result =
        current.code_release === false
          ? step === 'promote'
            ? commandResult(true, 'no_code_release')
            : await execute(command, null, step, false)
          : /^[0-9a-f]{40}$/i.test(current.accepted_commit ?? '')
            ? await execute(command, current.accepted_commit.toLowerCase(), step)
            : commandResult(false, 'invalid_accepted_commit');
      await report({
        epic: config.epic,
        accept_decision_id: config.accept_decision_id,
        step,
        ...result,
      });
      return result.ok;
    };
    if (config.state === 'running' && !(await runStep('promote'))) return;
    if (config.state === 'promoted' || config.state === 'running') {
      await runStep('smoke');
    }
  };
  return {
    async poll(cursor) {
      const wait = await json(
        `/agent/changes/wait?cursor=${encodeURIComponent(cursor)}&types=epic.release_accepted&timeout_s=30&limit=20`,
      );
      for (const event of wait.events ?? [])
        if (event.type === 'epic.release_accepted' && event.item_id && event.cursor)
          await promote(event.item_id, event.cursor);
      return wait.next_cursor;
    },
  };
}

/** A marker is written before a command; after a crash the command is never run twice. */
export function fileLedger(stateDir) {
  const path = (key) => join(stateDir, `started-${createHash('sha256').update(key).digest('hex')}`);
  return {
    async has(key) {
      try {
        await readFile(path(key));
        return true;
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    },
    async mark(key) {
      let marker;
      try {
        marker = await open(path(key), 'wx', 0o600);
        await marker.sync();
        return true;
      } catch (error) {
        if (error.code === 'EEXIST') return false;
        throw error;
      } finally {
        await marker?.close();
      }
    },
  };
}

async function main(args) {
  if (args[0] !== 'serve')
    throw new Error(
      'Usage: docket-promote serve --url <Docket URL> --capability-file <private file> --state-dir <private dir> --cwd <command cwd>',
    );
  const option = (flag) => {
    const index = args.indexOf(flag);
    return index < 0 ? null : args[index + 1];
  };
  const baseUrl = option('--url');
  const capabilityFile = option('--capability-file');
  const stateDir = option('--state-dir');
  const cwd = option('--cwd');
  if (!baseUrl || !capabilityFile || !stateDir || !cwd)
    throw new Error('All host runner options are required.');
  const origin = new URL(baseUrl);
  if (origin.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(origin.hostname))
    throw new Error('A remote Docket URL must use HTTPS.');
  const capability = (await readFile(capabilityFile, 'utf8')).trim();
  if (capability.length < 32) throw new Error('The host capability is unavailable.');
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const runner = createPromoteRunner({
    baseUrl,
    capability,
    ledger: fileLedger(stateDir),
    runCommand: (command, signal, _unused, env, step) => runShell(command, signal, cwd, env, step),
    commandTimeoutMs: 60 * 60_000,
  });
  const cursorFile = join(stateDir, 'cursor');
  const stopFile = join(stateDir, 'stop.requested');
  let cursor;
  try {
    cursor = (await readFile(cursorFile, 'utf8')).trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    cursor = '0';
  }
  if (!/^\d+$/.test(cursor)) throw new Error('The saved change cursor is invalid.');
  while (!existsSync(stopFile)) {
    cursor = await runner.poll(cursor);
    await writeFile(`${cursorFile}.tmp`, cursor, { mode: 0o600 });
    await (await import('node:fs/promises')).rename(`${cursorFile}.tmp`, cursorFile);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`docket-promote stopped: ${error.message}`);
    process.exitCode = 1;
  });
}
