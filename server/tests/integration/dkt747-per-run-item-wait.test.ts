/** DKT-747: an item wait follows the answers its authenticated run can read. */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { afterEach, expect, it } from 'vitest';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { WAIT_EXIT, waitPs1, waitSh } from '../../src/domain/wait-scripts.js';
import { askForm, readVersion, tempDir } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { ORIGIN } from './harness.js';

let h: ContractHarness | undefined;
let http: ServerType | undefined;
let scratch: ReturnType<typeof tempDir> | undefined;
afterEach(async () => {
  if (http) await new Promise<void>((resolve) => http!.close(() => resolve()));
  http = undefined;
  scratch?.cleanup();
  scratch = undefined;
  await h?.close();
  h = undefined;
});

const sessionOf = (run: string) => {
  const row = h!.server.runtime.db.sqlite
    .prepare('SELECT session_id FROM runs WHERE id = ?')
    .get(run) as { session_id: string };
  return row.session_id;
};

async function wait(run: string | undefined, session: string | undefined, ref?: string) {
  const params = new URLSearchParams({ until_decision: 'RCP-17', timeout_s: '0', format: 'text' });
  if (run) params.set('run', run);
  if (ref) params.set('decision_ref', ref);
  const response = await h!.server.app.request(`${ORIGIN}/agent/changes/wait?${params}`, {
    headers: session ? { 'mcp-session-id': session } : {},
  });
  return { status: response.status, text: await response.text() };
}

it('wakes only run A for its ready answer while run B still needs the owner', async () => {
  h = await startHarness();
  const runA = String(
    expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'A' }, h.a)).structured.run_id,
  );
  const runB = String(
    expectOk(
      await h.call('start_run', { id: 'RCP-17', parent_run_id: runA, agent_label: 'B' }, h.b),
    ).structured.run_id,
  );
  const questionA = String(
    expectOk(
      await h.call('ask_owner', { id: 'RCP-17', run_id: runA, ...askForm('Choice A?') }, h.a),
    ).structured.question_id,
  );
  const questionB = String(
    expectOk(
      await h.call('ask_owner', { id: 'RCP-17', run_id: runB, ...askForm('Choice B?') }, h.b),
    ).structured.question_id,
  );
  const pending = await wait(runA, sessionOf(runA));
  expect(pending.status, pending.text).toBe(200);
  const ref = /^timeout decision_ref=(RCP-17_\d+)\n$/.exec(pending.text)?.[1];
  expect(ref, pending.text).toBeDefined();
  const wrongSession = await wait(runA, sessionOf(runB), ref);
  const unknownRun = await wait('run_unknown', sessionOf(runA), ref);
  expect(wrongSession.status).toBe(403);
  expect(unknownRun).toEqual(wrongSession);
  const foreignQuestion = await wait(runB, sessionOf(runB), questionA);
  expect(foreignQuestion.status).toBe(403);

  const answer = await h.server.app.request(`${ORIGIN}/api/items/RCP-17/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id: questionA,
      ...readVersion(h.server.runtime.db.sqlite, questionA),
      text: 'A answer',
    }),
  });
  expect(answer.status, await answer.clone().text()).toBe(200);
  h.server.clock.advance(120_000);

  expect(await wait(undefined, undefined, ref)).toEqual({
    status: 200,
    text: `timeout decision_ref=${ref}\n`,
  });
  expect(await wait(runB, sessionOf(runB), ref)).toEqual({
    status: 200,
    text: `timeout decision_ref=${ref}\n`,
  });
  expect(await wait(runA, sessionOf(runA), ref)).toEqual({
    status: 200,
    text: `changed decision_ref=${ref}\n`,
  });
  const readA = expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runA }, h.a)).structured
    .item as { questions?: { id: string; answer: string | null }[] };
  expect(readA.questions?.find((q) => q.id === questionA)?.answer).toBe('A answer');
  expect(
    h.server.runtime.db.sqlite
      .prepare('SELECT read_by_agent_at FROM questions WHERE id = ?')
      .get(questionA),
  ).toMatchObject({ read_by_agent_at: expect.any(String) });
  const firstReadAt = h.server.runtime.db.sqlite
    .prepare('SELECT read_by_agent_at FROM questions WHERE id = ?')
    .get(questionA);
  const nextA = expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runA }, h.a)).structured
    .item;
  expect(JSON.stringify(nextA)).not.toContain('A answer');
  expect(
    h.server.runtime.db.sqlite
      .prepare('SELECT read_by_agent_at FROM questions WHERE id = ?')
      .get(questionA),
  ).toEqual(firstReadAt);
  const readB = expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runB }, h.b)).structured
    .item as {
    questions?: { id: string; answer: string | null }[];
    open_question: { id: string; answer: string | null };
  };
  expect(readB.questions?.find((q) => q.id === questionA)).toBeUndefined();
  expect(readB.open_question).toMatchObject({ id: questionB, answer: null });

  const secondAnswer = await h.server.app.request(`${ORIGIN}/api/items/RCP-17/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id: questionB,
      ...readVersion(h.server.runtime.db.sqlite, questionB),
      text: 'B answer',
    }),
  });
  expect(secondAnswer.status, await secondAnswer.clone().text()).toBe(200);
  h.server.clock.advance(120_000);
  expect(await wait(undefined, undefined, ref)).toEqual({
    status: 200,
    text: `changed decision_ref=${ref}\n`,
  });
  const receiveB = async () =>
    expectOk(await h!.call('get_item', { id: 'RCP-17', run_id: runB }, h!.b)).structured.item;
  expect(await receiveB()).toMatchObject({ open_question: { id: questionB, answer: 'B answer' } });
  expect(JSON.stringify(await receiveB())).not.toContain('B answer');
});

it('Send these now and discussion wake the affected run without waking the other', async () => {
  h = await startHarness();
  const runA = String(
    expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'A' }, h.a)).structured.run_id,
  );
  const runB = String(
    expectOk(
      await h.call('start_run', { id: 'RCP-17', parent_run_id: runA, agent_label: 'B' }, h.b),
    ).structured.run_id,
  );
  const questionA = String(
    expectOk(await h.call('ask_owner', { id: 'RCP-17', run_id: runA, ...askForm('Send A?') }, h.a))
      .structured.question_id,
  );
  const questionB = String(
    expectOk(
      await h.call('ask_owner', { id: 'RCP-17', run_id: runB, ...askForm('Discuss B?') }, h.b),
    ).structured.question_id,
  );
  const pinned = await wait(runA, sessionOf(runA));
  const ref = /^timeout decision_ref=(RCP-17_\d+)\n$/.exec(pinned.text)?.[1];
  expect(ref, pinned.text).toBeDefined();
  const answer = await h.server.app.request(`${ORIGIN}/api/items/RCP-17/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id: questionA,
      ...readVersion(h.server.runtime.db.sqlite, questionA),
      text: 'A now',
    }),
  });
  expect(answer.status, await answer.clone().text()).toBe(200);
  expect((await wait(runA, sessionOf(runA), ref)).text).toBe(`timeout decision_ref=${ref}\n`);
  const sent = await h.server.app.request(`${ORIGIN}/api/items/RCP-1/questions/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(sent.status, await sent.clone().text()).toBe(200);
  expect((await wait(runA, sessionOf(runA), ref)).text).toBe(`changed decision_ref=${ref}\n`);
  expect((await wait(runB, sessionOf(runB), ref)).text).toBe(`timeout decision_ref=${ref}\n`);
  expect((await wait(undefined, undefined, ref)).text).toBe(`changed decision_ref=${ref}\n`);

  const discussed = await h.server.app.request(`${ORIGIN}/api/questions/discuss`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      request: { kind: 'question', id: questionB },
      ...readVersion(h.server.runtime.db.sqlite, questionB),
    }),
  });
  expect(discussed.status, await discussed.clone().text()).toBe(200);
  expect((await wait(runB, sessionOf(runB), ref)).text).toBe(`changed decision_ref=${ref}\n`);
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });

const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const powershell = process.platform === 'win32' ? 'powershell' : 'pwsh';
const shells = [
  { name: 'bash', exe: bash, file: 'docket-wait.sh' },
  { name: 'PowerShell', exe: powershell, file: 'docket-wait.ps1' },
];
const shellAvailable = ({ name, exe }: (typeof shells)[number]) => {
  if (name === 'bash' && spawnSync('curl', ['--version'], { stdio: 'ignore' }).status !== 0)
    return false;
  return process.platform === 'win32' && exe.includes('/')
    ? existsSync(exe)
    : spawnSync(
        exe,
        process.platform === 'win32'
          ? ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()']
          : ['--version'],
        { stdio: 'ignore' },
      ).status === 0;
};
const availableShells = shells.filter(shellAvailable);
for (const shell of shells.filter((candidate) => !shellAvailable(candidate)))
  it.skip(`${shell.name} helper integration: shell or curl unavailable`, () => {});

function scriptWait(
  shell: (typeof shells)[number],
  dir: string,
  args: string[],
  env: Record<string, string>,
) {
  const script = join(dir, shell.file);
  const argv =
    shell.name === 'bash'
      ? [script.replace(/\\/g, '/'), ...args]
      : ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args];
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(shell.exe, argv, { env: { ...process.env, ...env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (data: Buffer) => (out += data.toString()));
    child.stderr.on('data', (data: Buffer) => (err += data.toString()));
    const timer = setTimeout(() => child.kill(), 20_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.replace(/\r\n/g, '\n'), err });
    });
  });
}

it.each(availableShells)(
  '$name forwards --run and DOCKET_RUN_ID without exposing the run credential',
  async (shell) => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const logs: string[] = [];
    h = await startHarness({
      env: { DOCKET_ALLOWED_HOSTS: `127.0.0.1:7420,127.0.0.1:${port}` },
      log: (line) => logs.push(line),
    });
    http = await new Promise<ServerType>((resolve) => {
      const listening = serve({ fetch: h!.server.app.fetch, hostname: '127.0.0.1', port }, () =>
        resolve(listening),
      );
    });
    scratch = tempDir('dkt747-wait-');
    const dir = join(scratch.dir, '.claude');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'docket-wait.sh'), waitSh());
    writeFileSync(join(dir, 'docket-wait.ps1'), waitPs1());
    writeFileSync(join(dir, 'docket-mcp.cjs'), mcpClientScript());

    const runA = String(
      expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'A' }, h.a)).structured
        .run_id,
    );
    const runB = String(
      expectOk(
        await h.call('start_run', { id: 'RCP-17', parent_run_id: runA, agent_label: 'B' }, h.b),
      ).structured.run_id,
    );
    const questionA = String(
      expectOk(
        await h.call('ask_owner', { id: 'RCP-17', run_id: runA, ...askForm('A for script?') }, h.a),
      ).structured.question_id,
    );
    expectOk(
      await h.call('ask_owner', { id: 'RCP-17', run_id: runB, ...askForm('B for script?') }, h.b),
    );
    const answer = await h.server.app.request(`${ORIGIN}/api/items/RCP-17/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question_id: questionA,
        ...readVersion(h.server.runtime.db.sqlite, questionA),
        text: 'A answer',
      }),
    });
    expect(answer.status, await answer.clone().text()).toBe(200);
    h.server.clock.advance(120_000);

    const resumeRoot = join(scratch.dir, 'resume');
    const store = join(resumeRoot, createHash('sha256').update(url).digest('hex').slice(0, 24));
    mkdirSync(store, { recursive: true });
    const fakePrivateToken = 'x'.repeat(43);
    for (const [run, client] of [
      [runA, 'claude'],
      [runB, 'codex'],
    ] as const) {
      writeFileSync(
        join(store, `${run}.json`),
        JSON.stringify({
          url,
          run_id: run,
          item_id: 'RCP-17',
          token: fakePrivateToken,
          tokens: [fakePrivateToken],
          session_id: sessionOf(run),
          agent_label: client === 'claude' ? 'A' : 'B',
          client,
        }),
      );
    }
    const env = {
      DOCKET_RESUME_DIR: resumeRoot,
      DOCKET_URL: url,
      DOCKET_TOKEN: '',
      DOCKET_RUN_ID: '',
    };
    const args = ['--decision', 'RCP-17', '--timeout', '0', '--url', url];
    const a = await scriptWait(shell, dir, [...args, '--run', runA], env);
    expect(a.code, a.err).toBe(WAIT_EXIT.changed);
    expect(a.out).toMatch(/^changed decision_ref=RCP-17_\d+\n$/);
    expect(`${a.out}${a.err}`).not.toContain(fakePrivateToken);
    const b = await scriptWait(shell, dir, args, { ...env, DOCKET_RUN_ID: runB });
    expect(b.code, b.err).toBe(WAIT_EXIT.timeout);
    expect(b.out).toMatch(/^timeout decision_ref=RCP-17_\d+\n$/);
    expect(`${b.out}${b.err}`).not.toContain(fakePrivateToken);
    const legacy = await scriptWait(shell, dir, args, env);
    expect(legacy.code, legacy.err).toBe(WAIT_EXIT.timeout);
    expect(logs.join('\n')).not.toContain(fakePrivateToken);
  },
);

// Exercise the installed bridge and both real helper processes across a restart.
// The first wait pins its position; only the next MCP session check fails.
for (const mode of ['decision', 'cursor', 'denied', 'expired'] as const) {
  it.each(availableShells)(
    '$name keeps the wait position across MCP recovery: ' + mode,
    async (shell) => {
      const port = await freePort();
      const url = `http://127.0.0.1:${port}`;
      const run = 'run_restart';
      const ref = 'RCP-17_42';
      const requests: URLSearchParams[] = [];
      let probes = 0;
      http = await new Promise<ServerType>((resolve) => {
        const listening = serve(
          {
            hostname: '127.0.0.1',
            port,
            fetch(request) {
              const target = new URL(request.url);
              if (target.pathname === '/mcp') {
                probes++;
                if (mode === 'denied') return new Response('Forbidden', { status: 403 });
                if (mode === 'expired' || probes === 2)
                  return new Response('<html>Restarting</html>', { status: 503 });
                return Response.json({ jsonrpc: '2.0', id: 1, result: { isError: false } });
              }
              if (
                target.pathname !== '/agent/changes/wait' ||
                request.headers.get('mcp-session-id') !== 'test-session'
              )
                return new Response('Forbidden', { status: 403 });
              requests.push(target.searchParams);
              const status = requests.length === 1 ? 'timeout' : 'changed';
              const position = mode === 'cursor' ? 'cursor=42 events=0' : 'decision_ref=' + ref;
              return new Response(`${status} ${position}\n`);
            },
          },
          () => resolve(listening),
        );
      });
      scratch = tempDir('dkt747-restart-');
      const dir = scratch.dir;
      writeFileSync(join(dir, shell.file), shell.name === 'bash' ? waitSh() : waitPs1());
      writeFileSync(join(dir, 'docket-mcp.cjs'), mcpClientScript());
      const store = join(dir, createHash('sha256').update(url).digest('hex').slice(0, 24));
      mkdirSync(store);
      const token = 'x'.repeat(43);
      writeFileSync(
        join(store, run + '.json'),
        JSON.stringify({ url, run_id: run, token, session_id: 'test-session' }),
      );
      const args = mode === 'cursor' ? ['--item', 'RCP-17'] : ['--decision', 'RCP-17'];
      const result = await scriptWait(
        shell,
        dir,
        [...args, '--run', run, '--timeout', mode === 'expired' ? '0' : '10', '--url', url],
        {
          DOCKET_RESUME_DIR: dir,
          DOCKET_TOKEN: '',
          DOCKET_RUN_ID: '',
        },
      );
      expect(result.out + result.err).not.toContain(token);
      if (mode === 'denied' || mode === 'expired') {
        expect(result.code).toBe(WAIT_EXIT.error);
        expect(probes).toBe(1);
        expect(requests).toHaveLength(0);
        return;
      }
      expect(result.code, result.err).toBe(WAIT_EXIT.changed);
      expect(probes).toBe(3);
      expect(requests).toHaveLength(2);
      const key = mode === 'cursor' ? 'cursor' : 'decision_ref';
      expect(requests[0]!.has(key)).toBe(false);
      expect(requests[1]!.get(key)).toBe(mode === 'cursor' ? '42' : ref);
      expect(Number(requests[1]!.get('timeout_s'))).toBeLessThan(10);
    },
  );
}

it.each([503, 403])(
  'installed bridge distinguishes HTTP %i before parsing the MCP body',
  async (status) => {
    const port = await freePort();
    const url = 'http://127.0.0.1:' + port;
    http = await new Promise<ServerType>((resolve) => {
      const listening = serve(
        {
          hostname: '127.0.0.1',
          port,
          fetch: () => new Response('<html>Unavailable</html>', { status }),
        },
        () => resolve(listening),
      );
    });
    scratch = tempDir('dkt747-bridge-');
    const store = scratch.dir;
    const file = join(store, 'docket-mcp.cjs');
    writeFileSync(file, mcpClientScript());
    const run = 'run_http';
    const record = join(store, run + '.json');
    writeFileSync(
      record,
      JSON.stringify({ url, run_id: run, token: 'x'.repeat(43), session_id: 'saved' }),
    );
    const client = createRequire(import.meta.url)(file)({ url, store });
    await expect(client.rebind(run)).rejects.toMatchObject({
      code: status === 503 ? 'transport' : 'forbidden',
    });
    expect(existsSync(record)).toBe(true);
  },
);
