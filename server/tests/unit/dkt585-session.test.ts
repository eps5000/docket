import { createHash } from 'node:crypto';
import {
  readFileSync,
  utimesSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  truncateSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { usageSyncBody } from '@docket/shared';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const load = (file: string) =>
  import(
    /* @vite-ignore */ new URL(
      '../../../tools/docket-sync/sources/' + file + '.mjs',
      import.meta.url,
    ).href
  );
const source = await load('usage');
const session = await load('usage-session');
const work = 'C:/fixture/work';
const at = '2026-12-18T12:00:00.000Z';
const now = Date.parse(at);
const run = { ok: true, interval_ms: 300000 };
const request = { client: 'codex' as const, session_id: 'synthetic-1' };
const unavailable = { ...request, checked_at: at, unavailable: true as const };
const secret = 'planted-secret';
const command = 'echo ' + secret + ' /private/synthetic.txt';
const calls = ['exec_command', 'exec_command', 'spawn_agent', 'exec_command'];
const outputs = ['fail', 'fail', 'ok', 'fail'];
const expected = {
  steps: 1,
  largest_context_tokens: 15,
  tools: [
    { name: 'exec_command', count: 3 },
    { name: 'spawn_agent', count: 1 },
  ],
  most_repeated_call_count: 2,
  largest_output_bytes: 4,
  errors: 2,
  helpers_started: 1,
};
let temp: string | undefined;
let domain: Domain | undefined;
afterEach(async () => {
  if (temp) rmSync(temp, { recursive: true, force: true });
  temp = undefined;
  await domain?.cleanup();
  domain = undefined;
});
function fixture(client = 'codex', cwd = work) {
  temp = mkdtempSync(join(tmpdir(), 'dkt585-'));
  const roots = { codex: join(temp, 'codex'), claude: join(temp, 'claude') };
  mkdirSync(roots.codex);
  mkdirSync(roots.claude);
  const path = join(client === 'codex' ? roots.codex : roots.claude, 'synthetic.jsonl');
  const rows: unknown[] =
    client === 'codex'
      ? [
          { type: 'session_meta', payload: { id: request.session_id, cwd } },
          {
            type: 'event_msg',
            timestamp: at,
            payload: {
              type: 'token_count',
              info: {
                last_token_usage: { input_tokens: 15, cached_input_tokens: 8, output_tokens: 1 },
              },
            },
          },
          { type: 'response_item', payload: { type: 'message', content: secret } },
        ]
      : [
          {
            type: 'assistant',
            sessionId: request.session_id,
            cwd,
            timestamp: at,
            message: {
              id: 'msg-1',
              usage: {
                input_tokens: 5,
                cache_read_input_tokens: 8,
                cache_creation_input_tokens: 2,
              },
              content: [{ type: 'text', text: secret }],
            },
          },
        ];
  calls.forEach((name, i) => {
    const input = { command: i === 3 ? 'different' : command };
    const is_error = i !== 2;
    if (client === 'codex')
      rows.push(
        {
          type: 'response_item',
          payload: { type: 'function_call', name, arguments: JSON.stringify(input) },
        },
        {
          type: 'response_item',
          payload: { type: 'function_call_output', output: outputs[i], is_error },
        },
      );
    else
      rows.push(
        {
          type: 'assistant',
          sessionId: request.session_id,
          message: { id: 'msg-1', content: [{ type: 'tool_use', id: String(i), name, input }] },
        },
        {
          type: 'user',
          sessionId: request.session_id,
          message: { content: [{ type: 'tool_result', content: outputs[i], is_error }] },
        },
      );
  });
  writeFileSync(path, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  const info = statSync(path);
  return {
    roots,
    path,
    job: {
      path,
      inode: String(info.ino),
      size: info.size,
      revision: session.sessionRevision(info),
      request: { ...request, client },
      now,
    },
  };
}
function pending(client = 'codex') {
  domain = startDomain({ seed: false });
  addProject(domain, 'OV');
  const id = domain.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'OV',
      type: 'Task',
      title: 'Synthetic',
      priority: 2,
      status: 'planning',
    }),
  ).id;
  domain.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  const db = domain.sql;
  db.prepare(
    "INSERT INTO notices(id,project_key,check_name,kind,subject,started_at,last_seen_at,created_at,updated_at) VALUES ('n','OV','usage','unexpected','fixture',?,?,?,?)",
  ).run(at, at, at, at);
  db.prepare(
    "INSERT INTO notice_sessions(id,notice_id,project_key,session_code,asked_at,created_at,updated_at) VALUES ('s','n','OV',?,?,?,?)",
  ).run(createHash('sha256').update(request.session_id).digest('hex'), at, at, at);
  db.prepare(
    "INSERT INTO usage_turns(key,project_key,item_id,link,client,session_id,at,workspace,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at) VALUES ('k','OV',?,'ticket',?,?,?,?,1,0,0,0,1,?)",
  ).run(id, client, request.session_id, at, work, at);
  return domain;
}
it.each(['codex', 'claude-code'])(
  'counts %s privately through a real low-priority child and ingest',
  async (client) => {
    const { job, roots } = fixture(client);
    const d = pending(client);
    const usage = d.services.usage;
    expect(usage.syncConfig(d.read()).settings.session_check).toEqual(job.request);
    const logs: unknown[] = [];
    const log = (...args: unknown[]) => logs.push(args);
    const settings = { enabled: true, workspaces: [work], session_check: job.request };
    const collectSession = session.createSessionCollector();
    const first = await source.collect({ settings, log }, { roots, now, collectSession });
    first.afterUsageSave?.();
    expect(first.session_check).toBeFalsy();
    await collectSession.idle();
    const second = await source.collect(
      { settings, state: first.state, log },
      { roots, now: now + 300000, collectSession },
    );
    expect(second.session_check).toEqual({ ...job.request, checked_at: at, ...expected });
    const upload = usageSyncBody.parse({ records: [], run, session_check: second.session_check });
    usage.ingest(d.read(), upload);
    expect(usage.syncConfig(d.read()).settings.session_check).toBeNull();
    const row = d.row<{ counts_json: string }>('SELECT counts_json FROM notice_sessions');
    expect(JSON.parse(row.counts_json)).toEqual(expected);
    for (const planted of [secret, 'echo ', 'synthetic.txt', '/private/']) {
      expect(JSON.stringify([upload, logs, second.state])).not.toContain(planted);
      expect(d.sql.serialize().includes(Buffer.from(planted))).toBe(false);
    }
  },
);
it('keeps old uploads valid and strictly bounds explicit unavailability', () => {
  const body = { records: [], run };
  expect(usageSyncBody.safeParse(body).success).toBe(true);
  expect(usageSyncBody.safeParse({ ...body, session_check: unavailable }).success).toBe(true);
  for (const extra of [
    { message: secret },
    { steps: 0 },
    { session_id: 'x'.repeat(129) },
    { unavailable: false },
  ])
    expect(
      usageSyncBody.safeParse({ ...body, session_check: { ...unavailable, ...extra } }).success,
    ).toBe(false);
});
it('never issues or accepts a check outside a ticket, and completes a missing result once', () => {
  const d = pending();
  const usage = d.services.usage;
  const ingest = () =>
    usage.ingest(d.read(), usageSyncBody.parse({ records: [], run, session_check: unavailable }));
  d.sql.exec("UPDATE usage_turns SET link='overhead'");
  expect(usage.syncConfig(d.read()).settings.session_check).toBeNull();
  ingest();
  expect(d.row('SELECT done_at FROM notice_sessions')).toEqual({ done_at: null });
  d.sql.exec("UPDATE usage_turns SET link='ticket'");
  ingest();
  ingest();
  expect(d.row('SELECT done_at,counts_json,version FROM notice_sessions')).toEqual({
    done_at: at,
    counts_json: '{"unavailable":true}',
    version: 2,
  });
});
it('returns before the job resolves, never repeats within an hour and ignores old servers', async () => {
  const { roots } = fixture();
  let release!: (result: typeof unavailable) => void;
  const promise = new Promise<typeof unavailable>((resolve) => {
    release = resolve;
  });
  const start = vi.fn(() => promise);
  const collectSession = session.createSessionCollector(start);
  const settings = { enabled: true, workspaces: [work] };
  const old = await source.collect({ settings }, { roots, now, collectSession });
  expect(old).not.toHaveProperty('session_check');
  expect(start).not.toHaveBeenCalled();
  const pass = (state: unknown, delta: number) =>
    source.collect(
      { settings: { ...settings, session_check: request }, state },
      { roots, now: now + delta, collectSession },
    );
  const first = await pass(old.state, 0);
  first.afterUsageSave?.();
  expect(first.session_check).toBeFalsy();
  expect(start).toHaveBeenCalledTimes(1);
  release(unavailable);
  await collectSession.idle();
  const next = await pass(first.state, 1);
  expect(next.session_check).toEqual(unavailable);
  await pass(next.state, 3599999);
  expect(start).toHaveBeenCalledTimes(1);
  (await pass(next.state, 3600000)).afterUsageSave?.();
  await collectSession.idle();
  expect(start).toHaveBeenCalledTimes(2);
});
it('does not open a log for an unplaced session check', async () => {
  const { roots } = fixture('codex', '/unknown');
  const start = vi.fn();
  const collectSession = session.createSessionCollector(start);
  const result = await source.collect(
    { settings: { enabled: true, workspaces: [work], session_check: request } },
    { roots, now, collectSession },
  );
  expect(start).not.toHaveBeenCalled();
  expect(result.session_check).toEqual(unavailable);
});
it.each(['missing', 'packed', 'oversize', 'changed', 'unknown format'])(
  'returns missing counts for %s',
  async (kind) => {
    const { path, job } = fixture();
    if (kind === 'missing') rmSync(path);
    if (kind === 'packed') job.path += '.gz';
    if (kind === 'oversize') {
      job.size = 128 * 1024 * 1024;
      truncateSync(path, job.size);
    }
    if (kind === 'changed') writeFileSync(path, '{}\n');
    if (kind === 'unknown format') {
      writeFileSync(path, '{"type":"other"}\n');
      job.size = statSync(path).size;
      job.revision = session.sessionRevision(statSync(path));
    }
    expect(await session.readSession(job)).toEqual(unavailable);
  },
);

it('drops a finished child result if placement was lost before the next pass', async () => {
  const { roots } = fixture();
  const start = vi.fn(async () => ({ ...request, checked_at: at, ...expected }));
  const collectSession = session.createSessionCollector(start);
  const settings = { enabled: true, workspaces: [work], session_check: request };
  const first = await source.collect({ settings }, { roots, now, collectSession });
  first.afterUsageSave?.();
  await collectSession.idle();
  const next = await source.collect(
    { state: first.state, settings: { ...settings, workspaces: ['C:/elsewhere'] } },
    { roots, now: now + 1, collectSession },
  );
  expect(next.session_check).toEqual({
    ...unavailable,
    checked_at: new Date(now + 1).toISOString(),
  });
  expect(start).toHaveBeenCalledTimes(1);
});

it('rejects mixed-format logs instead of counting only the lines it still understands', async () => {
  const { path, job } = fixture();
  writeFileSync(
    path,
    JSON.stringify({
      type: 'event_msg',
      payload: { type: 'token_count', info: { changed_usage: { input_tokens: 20 } } },
    }) + '\n',
    { flag: 'a' },
  );
  job.size = statSync(path).size;
  job.revision = session.sessionRevision(statSync(path));
  expect(await session.readSession(job)).toEqual(unavailable);
});

it('requires every workspace at delivery, including the first Claude workspace', async () => {
  const { roots, path, job } = fixture('claude-code');
  const other = 'C:/fixture/second';
  writeFileSync(
    path,
    JSON.stringify({
      type: 'assistant',
      sessionId: request.session_id,
      cwd: other,
      timestamp: at,
      message: { id: 'msg-2', usage: { input_tokens: 2 } },
    }) + '\n',
    { flag: 'a' },
  );
  const start = vi.fn(session.readSession);
  const collectSession = session.createSessionCollector(start);
  const settings = { enabled: true, workspaces: [work, other], session_check: job.request };
  const first = await source.collect({ settings }, { roots, now, collectSession });
  first.afterUsageSave?.();
  await collectSession.idle();
  expect(start).toHaveBeenCalledTimes(1);
  const next = await source.collect(
    { state: first.state, settings: { ...settings, workspaces: [other] } },
    { roots, now: now + 1, collectSession },
  );
  expect(next.session_check).toEqual({
    ...job.request,
    checked_at: new Date(now + 1).toISOString(),
    unavailable: true,
  });
});

it('never schedules a file when the byte high-water exceeds classified lines', async () => {
  const { roots } = fixture();
  const start = vi.fn();
  const collectSession = session.createSessionCollector(start);
  const result = await source.collect(
    { settings: { enabled: true, workspaces: [work], session_check: request } },
    { roots, now, limits: { maxRecords: 1 }, collectSession },
  );
  result.afterUsageSave?.();
  await collectSession.idle();
  expect(start).not.toHaveBeenCalled();
  expect(result.session_check).toEqual(unavailable);
});

it('refuses partial Claude counts when a distinct assistant ID lacks usage', async () => {
  const { job, path } = fixture('claude-code');
  writeFileSync(
    path,
    JSON.stringify({
      type: 'assistant',
      sessionId: request.session_id,
      cwd: work,
      timestamp: at,
      message: { id: 'msg-2', content: [] },
    }) + '\n',
    { flag: 'a' },
  );
  job.size = statSync(path).size;
  job.revision = session.sessionRevision(statSync(path));
  expect(await session.readSession(job)).toEqual({
    ...job.request,
    checked_at: at,
    unavailable: true,
  });
});

it('persists the hour before launch across failed POST and reader restarts', async () => {
  const { roots } = fixture();
  const { createRunner } = await load('../lib/runner');
  const { openStore } = await load('../lib/store');
  const home = join(temp!, 'reader');
  const durable: unknown[] = [];
  const start = vi.fn(async () => {
    durable.push(openStore(home).source('usage').state.session?.at);
    return unavailable;
  });
  async function restart(fail: boolean) {
    const collectSession = session.createSessionCollector(start);
    const usage = {
      ...source,
      collect: (ctx: unknown) => source.collect(ctx, { roots, now, collectSession }),
    };
    const docket = {
      readSource: async () => ({
        settings: { enabled: true, workspaces: [work], session_check: request },
      }),
      syncCapabilities: async () => ({ usageRunMetadata: true }),
      reader: () => ({}),
      post: async () => {
        if (fail) throw Error('fixture failure');
      },
    };
    const runner = createRunner({
      sources: [usage],
      docket,
      store: openStore(home),
      now: () => now,
      log: () => {},
    });
    expect(await runner.once()).toEqual({ usage: fail ? 'failed' : 'ran' });
    await collectSession.idle();
  }
  await restart(true);
  await restart(false);
  await restart(false);
  expect(start).toHaveBeenCalledTimes(1);
  expect(durable).toEqual([now]);
});

it('does not launch a session check when atomic state save fails', async () => {
  const { roots } = fixture();
  const { createRunner } = await load('../lib/runner');
  const { openStore } = await load('../lib/store');
  const store = openStore(join(temp!, 'reader'));
  const start = vi.fn();
  const collectSession = session.createSessionCollector(start);
  const usage = {
    ...source,
    collect: (ctx: unknown) => source.collect(ctx, { roots, now, collectSession }),
  };
  const docket = {
    readSource: async () => ({
      settings: { enabled: true, workspaces: [work], session_check: request },
    }),
    syncCapabilities: async () => ({ usageRunMetadata: true }),
    reader: () => ({}),
    post: async () => {},
  };
  const runner = createRunner({ sources: [usage], docket, store, now: () => now, log: () => {} });
  vi.spyOn(store, 'save').mockImplementationOnce(() => {
    throw Error('fixture save failure');
  });
  expect(await runner.once()).toEqual({ usage: 'failed' });
  await collectSession.idle();
  expect(start).not.toHaveBeenCalled();
});

it.each(['selection', 'open', 'delivery'])(
  'rejects same-inode, same-size workspace rewrites at %s',
  async (boundary) => {
    const { roots, job, path } = fixture('claude-code');
    const rewrite = () => {
      const before = statSync(path);
      const text = readFileSync(path, 'utf8')
        .replaceAll(work, 'C:/fixture/away')
        .replaceAll('exec_command', 'PrivateToolX');
      writeFileSync(path, text);
      utimesSync(path, before.atime, new Date(before.mtimeMs + 5000));
      const after = statSync(path);
      expect([after.ino, after.size]).toEqual([before.ino, before.size]);
      expect(after.mtimeMs).toBeGreaterThan(before.mtimeMs);
    };
    const start = vi.fn(async (task: unknown) => session.readSession(task));
    const collectSession = session.createSessionCollector(start);
    const settings = { enabled: true, workspaces: [work], session_check: job.request };
    const index = await source.collect(
      { settings: { ...settings, session_check: null } },
      { roots, now, collectSession },
    );
    if (boundary === 'selection') rewrite();
    const first = await source.collect(
      { settings, state: index.state },
      { roots, now, collectSession },
    );
    if (boundary === 'selection') {
      first.afterUsageSave?.();
      await collectSession.idle();
      expect(start).not.toHaveBeenCalled();
      expect(first.session_check).toEqual({ ...job.request, checked_at: at, unavailable: true });
      return;
    }
    if (boundary === 'open') rewrite();
    first.afterUsageSave();
    await collectSession.idle();
    expect(start).toHaveBeenCalledTimes(1);
    const read = await start.mock.results[0]!.value;
    if (boundary === 'open')
      expect(read).toEqual({ ...job.request, checked_at: at, unavailable: true });
    else {
      expect(read).toMatchObject(expected);
      rewrite();
    }
    const result = await source.collect(
      { settings, state: first.state },
      { roots, now: now + 1, collectSession },
    );
    expect(result.session_check).toMatchObject({ ...job.request, unavailable: true });
  },
);
