/**
 * The installed `docket-wait` script (owner decision 40), both versions,
 * against a real HTTP server: exit codes, the compact output, the address from
 * the connection file, the token in protected mode, and a Docket restart.
 *
 * A shell that isn't on this machine is skipped. Scripts run with an async
 * `spawn`, because the server lives in this process.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WAIT_EXIT, waitPs1, waitSh } from '../../src/domain/wait-scripts.js';
import { tempDir, type TempDir } from '../helpers.js';
import { createTestServer, PROTECTED_MODE, type TestServer } from './harness.js';

function findBash(): string | null {
  const candidates =
    process.platform === 'win32'
      ? ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe']
      : ['bash'];
  for (const c of candidates) {
    if (process.platform === 'win32' && !existsSync(c)) continue;
    if (spawnSync(c, ['-c', 'command -v curl'], { stdio: 'ignore' }).status === 0) return c;
  }
  return null;
}

function findPowerShell(): string | null {
  for (const c of process.platform === 'win32' ? ['powershell', 'pwsh'] : ['pwsh']) {
    const ok = spawnSync(c, ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' });
    if (ok.status === 0) return c;
  }
  return null;
}

const SHELLS = { bash: findBash(), powershell: findPowerShell() };
type Shell = keyof typeof SHELLS;
// The no-network contract image has no git; this fixture needs it to build a commit graph.
const hasGit = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;
const available = (Object.keys(SHELLS) as Shell[]).filter((k) => SHELLS[k] && hasGit);

const freePort = () =>
  new Promise<number>((resolve) => {
    const srv = createServer().listen(0, '127.0.0.1', () => {
      const p = (srv.address() as AddressInfo).port;
      srv.close(() => resolve(p));
    });
  });

const listen = (s: TestServer, port: number) =>
  new Promise<ServerType>((resolve) => {
    const http: ServerType = serve({ fetch: s.app.fetch, hostname: '127.0.0.1', port }, () =>
      resolve(http),
    );
  });

const stop = (http: ServerType) =>
  new Promise<void>((resolve) => {
    (http as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    http.close(() => resolve());
  });

let tmp: TempDir;
let dir: string;
let baseCommit: string;
let ancestorCommit: string;
let descendantCommit: string;

function git(...args: string[]): string {
  const r = spawnSync('git', ['-C', join(tmp.dir, 'repo'), ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`fixture git failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** Run the installed script; resolves with its exit code and output. */
function runWait(shell: Shell, args: string[], env: Record<string, string | undefined> = {}) {
  const exe = SHELLS[shell]!;
  const argv =
    shell === 'bash'
      ? [join(dir, 'docket-wait.sh').replace(/\\/g, '/'), ...args]
      : [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(dir, 'docket-wait.ps1'),
          ...args,
        ];
  const base = { ...process.env };
  delete base.DOCKET_TOKEN;
  delete base.DOCKET_URL;
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(exe, argv, { env: { ...base, ...env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    const timer = setTimeout(() => child.kill(), 40_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.replace(/\r\n/g, '\n'), err });
    });
  });
}

const latest = (s: TestServer) =>
  (
    s.runtime.db.sqlite.prepare('SELECT coalesce(max(seq), 0) AS m FROM events').get() as {
      m: number;
    }
  ).m;

/** Commit one event, through the write path, so the waiters wake. */
function commit(s: TestServer): void {
  s.runtime.write.run(
    {
      actor: { kind: 'system', client: null, label: null },
      operation: 'test.event',
      args: {},
    },
    (w) => w.event({ type: 'project.created', summary: 'A test change', project_key: null }),
  );
}

const until = async (check: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
};

beforeAll(() => {
  if (available.length === 0) return;
  tmp = tempDir('docket-wait-');
  dir = join(tmp.dir, 'repo', '.claude');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'docket-wait.sh'), waitSh());
  writeFileSync(join(dir, 'docket-wait.ps1'), waitPs1());
  git('init', '-q');
  writeFileSync(join(tmp.dir, 'repo', 'first.txt'), 'first');
  git('add', 'first.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'first');
  baseCommit = git('rev-parse', 'HEAD');
  writeFileSync(join(tmp.dir, 'repo', 'second.txt'), 'second');
  git('add', 'second.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'second');
  ancestorCommit = git('rev-parse', 'HEAD');
  writeFileSync(join(tmp.dir, 'repo', 'third.txt'), 'third');
  git('add', 'third.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'third');
  descendantCommit = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', join(tmp.dir, 'repo'));
});
afterAll(() => {
  if (available.length > 0) tmp.cleanup();
});

// Keep a test in the file when the no-network image lacks git or a supported shell.
it.skipIf(available.length > 0)('needs git and bash with curl, or git and PowerShell', () => {});

describe.each(available)('docket-wait (%s)', (shell) => {
  let s: TestServer;
  let http: ServerType;
  let port: number;
  let url: string;

  beforeAll(async () => {
    port = await freePort();
    url = `http://127.0.0.1:${port}`;
    s = createTestServer({ env: { DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}` }, log: () => {} });
    const now = new Date().toISOString();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO projects (id,key,name,short_name,color,created_at,updated_at) VALUES ('prj_wait','RCP','Wait','Wait','#123456',?,?)",
      )
      .run(now, now);
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO items (id,project_key,type,title,status,created_at,updated_at) VALUES ('RCP-14','RCP','Implementation','Wait','progress',?,?)",
      )
      .run(now, now);
    http = await listen(s, port);
  });
  afterAll(async () => {
    await stop(http);
    await s.cleanup();
  });

  it('blocks until a change, prints the cursor and one line per event, exits 0', async () => {
    const cursor = latest(s);
    const run = runWait(shell, ['--cursor', String(cursor), '--timeout', '25', '--url', url]);
    await until(() => s.runtime.changes.size === 1);
    commit(s);
    const r = await run;
    expect(r.code, r.err).toBe(WAIT_EXIT.changed);
    const lines = r.out.trimEnd().split('\n');
    expect(lines[0]).toBe(`changed cursor=${latest(s)} events=1`);
    expect(lines[1]).toBe(`${latest(s)} - project.created A test change`);
  }, 45_000);

  it('recognizes an exact running production commit', async () => {
    const sha = 'a'.repeat(40);
    s.runtime.appCommit = sha;
    const r = await runWait(shell, ['--production', sha, '--timeout', '5', '--url', url]);
    expect(r.code, r.err).toBe(WAIT_EXIT.changed);
    expect(r.out.trim()).toBe(`changed server_commit=${sha} contains=${sha} via=exact`);
  }, 45_000);

  it('proves ancestor inclusion with local git and rejects a newer target', async () => {
    s.runtime.appCommit = descendantCommit;
    const included = await runWait(shell, [
      '--production',
      ancestorCommit,
      '--timeout',
      '5',
      '--url',
      url,
    ]);
    expect(included.code, included.err).toBe(WAIT_EXIT.changed);
    expect(included.out).toContain('via=git');
    s.runtime.appCommit = ancestorCommit;
    const later = await runWait(shell, [
      '--production',
      descendantCommit,
      '--timeout',
      '1',
      '--url',
      url,
    ]);
    expect(later.code, later.err).toBe(WAIT_EXIT.timeout);
    expect(later.out).not.toContain('via=git');
  }, 45_000);

  it('survives a server restart before the target commit runs', async () => {
    s.runtime.appCommit = baseCommit;
    const run = runWait(shell, ['--production', ancestorCommit, '--timeout', '30', '--url', url]);
    await until(() => s.runtime.changes.size === 1);
    await stop(http);
    await until(() => s.runtime.changes.size === 0);
    s.runtime.appCommit = descendantCommit;
    http = await listen(s, port);
    const result = await run;
    expect(result.code, result.err).toBe(WAIT_EXIT.changed);
    expect(result.out).toContain(`contains=${ancestorCommit} via=git`);
  }, 45_000);

  it('waits for the pinned packet decision and resumes with its reference', async () => {
    const now = new Date().toISOString();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_wait390', 'RCP-14', 1, 'hash', 'test', 'open', ?, ?)",
      )
      .run(now, now);
    const run = runWait(shell, ['--decision', 'RCP-14', '--timeout', '10', '--url', url]);
    await until(() => s.runtime.changes.size === 1);
    s.runtime.db.sqlite
      .prepare("UPDATE packets SET state = 'decided' WHERE id = 'pkt_wait390'")
      .run();
    s.runtime.write.run(
      {
        actor: { kind: 'system', client: null, label: null },
        operation: 'test.decision',
        args: {},
      },
      (w) =>
        w.event({
          type: 'review.decided',
          summary: 'Packet decided',
          item_id: 'RCP-14',
          project_key: 'RCP',
        }),
    );
    const r = await run;
    expect(r.code, r.err).toBe(WAIT_EXIT.changed);
    expect(r.out.trim()).toBe('changed decision_ref=pkt_wait390');
    const resumed = await runWait(shell, [
      '--decision',
      'RCP-14',
      '--decision-ref',
      'pkt_wait390',
      '--timeout',
      '1',
      '--url',
      url,
    ]);
    expect(resumed.code, resumed.err).toBe(WAIT_EXIT.changed);
  }, 45_000);

  // DKT-650: the item wait the script got before this change pinned the open question;
  // now it waits for the item, and the script resumes with the reference it printed.
  it('waits for the item while an answer is unread and a question open, and resumes', async () => {
    const now = new Date().toISOString();
    const sql = s.runtime.db.sqlite;
    sql
      .prepare(
        "INSERT INTO items (id,project_key,type,title,status,created_at,updated_at) VALUES ('RCP-15','RCP','Implementation','Answers','progress',?,?)",
      )
      .run(now, now);
    sql
      .prepare(
        `INSERT INTO questions (id,item_id,text,asked_by,answer,answered_at,answer_ready_at,created_at,updated_at)
         VALUES ('q_wait650a','RCP-15','First choice?','test','Yes',?,?,?,?)`,
      )
      .run(now, now, now, now);
    sql
      .prepare(
        `INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at)
         VALUES ('q_wait650b','RCP-15','Second choice?','test',?,?)`,
      )
      .run(now, now);
    const run = runWait(shell, ['--decision', 'RCP-15', '--timeout', '10', '--url', url]);
    await until(() => s.runtime.changes.size === 1);
    s.runtime.write.run(
      { actor: { kind: 'owner', client: null, label: null }, operation: 'test.answer', args: {} },
      (w) => {
        sql
          .prepare(
            "UPDATE questions SET answer = 'No', answered_at = ?, answer_ready_at = ? WHERE id = 'q_wait650b'",
          )
          .run(now, now);
        w.event({
          type: 'question.answered',
          summary: 'Answered',
          item_id: 'RCP-15',
          project_key: 'RCP',
        });
      },
    );
    const r = await run;
    expect(r.code, r.err).toBe(WAIT_EXIT.changed);
    const ref = /^changed decision_ref=(RCP-15_\d+)$/.exec(r.out.trim())?.[1];
    expect(ref, r.out).toBeDefined();
    const resumed = await runWait(shell, [
      '--decision',
      'RCP-15',
      '--decision-ref',
      ref!,
      '--timeout',
      '1',
      '--url',
      url,
    ]);
    expect(resumed.code, resumed.err).toBe(WAIT_EXIT.changed);
    expect(resumed.out.trim()).toBe(`changed decision_ref=${ref}`);
  }, 45_000);

  it('keeps a pinned decision through a server restart', async () => {
    const now = new Date().toISOString();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_restart390', 'RCP-14', 2, 'hash', 'test', 'open', ?, ?)",
      )
      .run(now, now);
    const run = runWait(shell, ['--decision', 'RCP-14', '--timeout', '30', '--url', url]);
    await until(() => s.runtime.changes.size === 1);
    await stop(http);
    await until(() => s.runtime.changes.size === 0);
    s.runtime.db.sqlite
      .prepare("UPDATE packets SET state = 'decided' WHERE id = 'pkt_restart390'")
      .run();
    http = await listen(s, port);
    const result = await run;
    expect(result.code, result.err).toBe(WAIT_EXIT.changed);
    expect(result.out.trim()).toBe('changed decision_ref=pkt_restart390');
  }, 45_000);

  it('at --timeout prints the same cursor and exits 2', async () => {
    const cursor = latest(s);
    const r = await runWait(shell, ['--cursor', String(cursor), '--timeout', '1', '--url', url]);
    expect(r.code, r.err).toBe(WAIT_EXIT.timeout);
    expect(r.out.trim()).toBe(`timeout cursor=${cursor} events=0`);
  }, 45_000);

  it('without --cursor it starts from now', async () => {
    const r = await runWait(shell, ['--timeout', '1', '--url', url]);
    expect(r.code, r.err).toBe(WAIT_EXIT.timeout);
    expect(r.out.trim()).toBe(`timeout cursor=${latest(s)} events=0`);
  }, 45_000);

  it('finds the address in the connection file', async () => {
    const mcp = join(tmp.dir, 'repo', '.mcp.json');
    writeFileSync(
      mcp,
      `{\n  "mcpServers": {\n    "docket": {\n      "type": "http",\n      "url": "${url}/mcp"\n    }\n  }\n}\n`,
    );
    const r = await runWait(shell, ['--cursor', String(latest(s)), '--timeout', '1']);
    expect(r.code, r.err).toBe(WAIT_EXIT.timeout);
  }, 45_000);

  it('a bad flag or a refused wait exits 1, with the reason on stderr', async () => {
    const flag = await runWait(shell, ['--nope', '1', '--url', url]);
    expect(flag.code).toBe(WAIT_EXIT.error);
    expect(flag.err).toContain('unknown option');
    const types = await runWait(shell, ['--types', 'not.real', '--timeout', '1', '--url', url]);
    expect(types.code).toBe(WAIT_EXIT.error);
    expect(types.err).toContain('400');
  }, 45_000);

  it('survives a Docket restart and still sees the change', async () => {
    const cursor = latest(s);
    const run = runWait(shell, ['--cursor', String(cursor), '--timeout', '30', '--url', url]);
    await until(() => s.runtime.changes.size === 1);
    await stop(http);
    // A real socket going away releases the waiter.
    await until(() => s.runtime.changes.size === 0);
    await new Promise((r) => setTimeout(r, 1_200));
    // The change lands while the server is down for the script.
    commit(s);
    http = await listen(s, port);
    const r = await run;
    expect(r.code, r.err).toBe(WAIT_EXIT.changed);
    expect(r.out).toContain(`changed cursor=${latest(s)} events=1`);
  }, 45_000);

  it('protected mode: DOCKET_TOKEN gets through, and no token exits 1', async () => {
    const p = await freePort();
    const secured = createTestServer({
      env: { ...PROTECTED_MODE, DOCKET_ALLOWED_HOSTS: `127.0.0.1:${p}` },
      log: () => {},
    });
    const server = await listen(secured, p);
    try {
      const base = ['--timeout', '1', '--url', `http://127.0.0.1:${p}`];
      const none = await runWait(shell, base);
      expect(none.code).toBe(WAIT_EXIT.error);
      expect(none.err).toContain('401');
      const ok = await runWait(shell, base, { DOCKET_TOKEN: secured.runtime.secrets.agentToken() });
      expect(ok.code, ok.err).toBe(WAIT_EXIT.timeout);
    } finally {
      await stop(server);
      await secured.cleanup();
    }
  }, 45_000);
});
