/**
 * Everything the tool does to the outside world goes through one `sys` object:
 * commands, HTTP, files, time and output. Tests pass a fake one, so no test can
 * reach Docker, GitHub or a running Docket.
 */
import { spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

/** Run a command with no shell. Resolves `{ code, stdout, stderr }`; never throws. */
function runCommand(cmd, args, { cwd, timeout = 420_000, env } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: { ...process.env, MSYS_NO_PATHCONV: '1', ...env },
        windowsHide: true,
      });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err?.message ?? err) });
      return;
    }
    const timer = setTimeout(() => {
      stderr += `\n[timed out after ${timeout} ms]`;
      child.kill();
    }, timeout);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => (stderr += String(err?.message ?? err)));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

async function http(url, { method = 'GET', headers = {}, body, timeout = 15_000 } = {}) {
  const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout) });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

export function createSys({ out = (line) => process.stdout.write(line + '\n') } = {}) {
  return {
    platform: process.platform,
    env: process.env,
    run: runCommand,
    http,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    readFile: (p) => readFileSync(p),
    realpath: (p) => realpathSync(p),
    statFile: (p) => statSync(p),
    writeFile: (p, data) => writeFileSync(p, data),
    mkdirp: (p) => mkdirSync(p, { recursive: true }),
    mkdtemp: (dir, prefix) => {
      mkdirSync(dir, { recursive: true });
      return mkdtempSync(join(dir, prefix));
    },
    rm: (p) => rmSync(p, { recursive: true, force: true }),
    out,
  };
}

/** A command that must succeed; throws with a short tail of its output otherwise. */
export async function must(sys, cmd, args, opts) {
  const r = await sys.run(cmd, args, opts);
  if (r.code !== 0) {
    const tail = (r.stdout + r.stderr).trim().slice(-300);
    throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} exited ${r.code}: ${tail}`);
  }
  return r.stdout;
}

export const shortSha = (sha) => sha.slice(0, 7);

/** GET a Docket path and parse JSON. */
export async function getJson(sys, base, path) {
  const res = await sys.http(base + path);
  return { status: res.status, body: JSON.parse(res.text) };
}

/** Docket's `/readyz`: ready only when every check is ok. Throws if unreachable. */
export async function readyz(sys, base) {
  const { body } = await getJson(sys, base, '/readyz');
  return body.status === 'ready' && Object.values(body.checks ?? {}).every((v) => v === 'ok');
}

/** Poll `/readyz` until ready or the timeout passes. */
export async function waitReady(sys, base, timeoutMs) {
  const deadline = sys.now() + timeoutMs;
  while (sys.now() < deadline) {
    try {
      if (await readyz(sys, base)) return true;
    } catch {
      // Not up yet.
    }
    await sys.sleep(2000);
  }
  return false;
}

const sseJson = (text) => {
  const data = text
    .split(/\r?\n/)
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5));
  return JSON.parse(data.length ? data[data.length - 1] : text);
};

/** The MCP tool names a Docket serves, read the way an agent client would. */
export async function mcpTools(sys, base) {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const post = (headers, body) =>
    sys.http(base + '/mcp', { method: 'POST', headers, body: JSON.stringify(body) });
  const init = await post(h, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'docket-deploy', version: '1' },
    },
  });
  const sid = init.headers.get('mcp-session-id');
  if (!sid) throw new Error(`MCP initialize gave no session (HTTP ${init.status})`);
  const h2 = { ...h, 'mcp-session-id': sid };
  await post(h2, { jsonrpc: '2.0', method: 'notifications/initialized' });
  const list = await post(h2, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  return sseJson(list.text).result.tools.map((t) => t.name);
}

/** Read-only counts and the run census from a Docket container's database. */
export async function dbQuery(sys, container, js, args = []) {
  const out = await must(
    sys,
    'docker',
    ['exec', '-w', '/app/server', container, 'node', '-e', js, ...args.map(String)],
    { timeout: 30_000 },
  );
  return JSON.parse(out);
}
