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
function prefixHash(path: string) {
  let hash = '';
  const bytes = readFileSync(path);
  let from = 0;
  for (let i = 0; i < bytes.length; i++)
    if (bytes[i] === 10) {
      hash = createHash('sha256')
        .update(hash)
        .update(bytes.subarray(from, i + 1))
        .digest('hex');
      from = i + 1;
    }
  return hash;
}

function readFixture(job: ReturnType<typeof fixture>['job']) {
  const placed = [createHash('sha256').update(work.toLowerCase()).digest('hex').slice(0, 16)];
  return session.readSession({ ...job, proof: session.sealPlacement({ ...job, placed }) });
}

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
      anchor: prefixHash(path),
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
  // DKT-830 binds the request to the provider captured by the finding.
  const session_code = createHash('sha256').update(request.session_id).digest('hex');
  const findings = [
    {
      session_checks: [{ session_code, asked_at: at, done_at: null }],
      quarters: [
        { slots: [{ session_code, project: 'OV', provider: client, role: 'implementer' }] },
      ],
    },
  ];
  db.prepare(
    "INSERT INTO notices(id,project_key,check_name,kind,subject,started_at,last_seen_at,created_at,updated_at,findings_json) VALUES ('n','OV','usage','unexpected','fixture',?,?,?,?,?)",
  ).run(at, at, at, at, JSON.stringify(findings));
  db.prepare(
    "INSERT INTO notice_sessions(id,notice_id,project_key,session_code,asked_at,created_at,updated_at) VALUES ('s','n','OV',?,?,?,?)",
  ).run(session_code, at, at, at);
  // DKT-830 requires a current placed slot even for a ticket turn.
  db.prepare(
    `INSERT INTO runs(id,item_id,client,label,is_lead,state,workspace,last_signal_at,last_signal_kind,created_at,updated_at)
    VALUES ('fixture',?,?,'implementer',1,'open',?,?,'session',?,?)`,
  ).run(id, client, JSON.stringify({ path: work }), at, at, at);
  domain.services.usage.ingest(
    domain.read(),
    usageSyncBody.parse({
      records: [
        {
          key: 'k',
          client,
          session_id: request.session_id,
          at,
          workspace: work,
          model: 'fixture',
          fresh_input: 1,
          cached_input: 0,
          cache_write: 0,
          cache_write_1h: 0,
          output: 1,
        },
      ],
      run,
    }),
  );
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
      job.anchor = prefixHash(path);
    }
    expect(await readFixture(job)).toEqual(unavailable);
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
  job.anchor = prefixHash(path);
  expect(await readFixture(job)).toEqual(unavailable);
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
  job.anchor = prefixHash(path);
  expect(await readFixture(job)).toEqual({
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
    const start = vi.fn(session.readSession);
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

it.each([
  'rewrite and append',
  'benign append',
  'truncate',
  'same length',
  'post-read rewrite and append',
])('verifies the classified prefix for %s', async (kind) => {
  const { roots, path, job } = fixture('claude-code');
  const original = readFileSync(path, 'utf8');
  const changed = original
    .replaceAll('exec_command', 'PrivateToolX')
    .replaceAll(work, 'C:/fixture/away');
  const suffix =
    JSON.stringify({
      type: 'assistant',
      timestamp: at,
      cwd: work,
      sessionId: job.request.session_id,
      message: {
        id: 'msg-new',
        usage: { input_tokens: 123 },
        content: [{ type: 'tool_use', id: 'new', name: 'SuffixTool', input: {} }],
      },
    }) + '\n';
  const start = vi.fn(session.readSession);
  const collectSession = session.createSessionCollector(start);
  const settings = { enabled: true, workspaces: [work], session_check: job.request };
  const pass = async (state: unknown, delta: number, check = true) => {
    const result = await source.collect(
      { settings: { ...settings, session_check: check ? job.request : null }, state },
      { roots, now: now + delta, collectSession },
    );
    result.afterUsageSave?.();
    await collectSession.idle();
    return result;
  };
  const index = await pass(undefined, 0, false);
  if (kind === 'benign append') writeFileSync(path, suffix, { flag: 'a' });
  if (kind === 'rewrite and append') writeFileSync(path, changed + suffix);
  if (kind === 'truncate') writeFileSync(path, original.split('\n')[0] + '\n');
  if (kind === 'same length') writeFileSync(path, changed);
  const first = await pass(index.state, 1);
  if (kind === 'post-read rewrite and append') writeFileSync(path, changed + suffix);
  const second = await pass(first.state, 2);
  if (kind === 'benign append' || kind === 'post-read rewrite and append') {
    expect(second.session_check).toEqual({
      ...job.request,
      ...expected,
      checked_at: new Date(now + 1).toISOString(),
    });
  } else {
    expect(second.session_check).toMatchObject({ ...job.request, unavailable: true });
  }
  expect(JSON.stringify(second.session_check)).not.toContain('PrivateToolX');
  if (kind === 'post-read rewrite and append' || kind === 'rewrite and append') {
    const next = await pass(second.state, 3600002);
    const delivery = await pass(next.state, 3600003);
    expect(delivery.session_check).toMatchObject({ unavailable: true });
    const attempts = start.mock.calls.length;
    writeFileSync(path, suffix, { flag: 'a' });
    const blocked = await pass(delivery.state, 7200004);
    expect(blocked.session_check).toMatchObject({ unavailable: true });
    expect(start).toHaveBeenCalledTimes(attempts);
    writeFileSync(path, original);
    const recovered = await pass(undefined, 10800005);
    expect((await pass(recovered.state, 10800006)).session_check).toMatchObject(expected);
  }
});

it('rejects a same-length rewrite even if all supplied stat metadata matches', async () => {
  const { job, path } = fixture('claude-code');
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, original.replaceAll('exec_command', 'PrivateToolX'));
  const info = statSync(path);
  expect([String(info.ino), info.size]).toEqual([job.inode, job.size]);
  job.revision = session.sessionRevision(info);
  expect(await readFixture(job)).toEqual({
    ...job.request,
    checked_at: at,
    unavailable: true,
  });
});

it.each(['workspace replaced', 'workspace retained'])(
  'rejects a reset back to the pinned length before delivery (%s)',
  async (kind) => {
    const { roots, path, job } = fixture('claude-code');
    const original = readFileSync(path, 'utf8');
    const other = 'C:/fixture/away';
    const settings = { enabled: true, workspaces: [work, other], session_check: job.request };
    const start = vi.fn(session.readSession);
    const collectSession = session.createSessionCollector(start);
    const index = await source.collect(
      { settings: { ...settings, session_check: null } },
      { roots, now, collectSession },
    );
    writeFileSync(path, '{"type":"progress"}\n', { flag: 'a' });
    const first = await source.collect(
      { settings, state: index.state },
      { roots, now: now + 1, collectSession },
    );
    first.afterUsageSave();
    await collectSession.idle();
    expect(await start.mock.results[0]!.value).toMatchObject(expected);
    expect(statSync(path).size).toBe(job.size + 20);
    const replaced = kind === 'workspace replaced';
    writeFileSync(
      path,
      replaced
        ? original.replaceAll(work, other).replaceAll('exec_command', 'PrivateToolX')
        : original,
    );
    const info = statSync(path);
    expect([String(info.ino), info.size]).toEqual([job.inode, job.size]);
    const result = await source.collect(
      {
        settings: { ...settings, workspaces: replaced ? [other] : [work, other] },
        state: structuredClone(first.state),
      },
      { roots, now: now + 2, collectSession },
    );
    expect(result.session_check).toEqual({
      ...job.request,
      checked_at: new Date(now + 2).toISOString(),
      unavailable: true,
    });
  },
);

it.each(['selection', 'child open', 'delivery'])(
  'rejects a substituted known workspace in the sealed proof at %s',
  async (boundary) => {
    const { roots, job } = fixture('claude-code');
    const other = 'C:/fixture/away';
    const settings = { enabled: true, workspaces: [work, other], session_check: job.request };
    const substitute = (record: Record<string, unknown>) => {
      const proof = (record.proof ?? record) as Record<string, unknown>;
      proof.placed = [createHash('sha256').update(other.toLowerCase()).digest('hex').slice(0, 16)];
    };
    const start = vi.fn(async (task: Record<string, unknown>) => {
      const copy = structuredClone(task);
      if (boundary === 'child open') substitute(copy);
      return session.readSession(copy);
    });
    const collectSession = session.createSessionCollector(start);
    const index = await source.collect(
      { settings: { ...settings, session_check: null } },
      { roots, now, collectSession },
    );
    const state = structuredClone(index.state);
    if (boundary === 'selection')
      substitute(Object.values(state.files)[0] as Record<string, unknown>);
    const first = await source.collect(
      { state, settings },
      { roots, now: now + 1, collectSession },
    );
    first.afterUsageSave?.();
    await collectSession.idle();
    if (boundary === 'selection') {
      expect(start).not.toHaveBeenCalled();
      expect(first.session_check).toMatchObject({ unavailable: true });
      return;
    }
    expect(start).toHaveBeenCalledTimes(1);
    const saved = structuredClone(first.state);
    if (boundary === 'delivery') {
      expect(await start.mock.results[0]!.value).toMatchObject(expected);
      substitute((Object.values(saved.files)[0] as { pin: Record<string, unknown> }).pin);
    }
    const next = await source.collect(
      { state: saved, settings },
      { roots, now: now + 2, collectSession },
    );
    expect(next.session_check).toMatchObject({ unavailable: true });
  },
);
