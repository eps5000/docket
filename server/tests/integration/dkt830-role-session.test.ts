import { createHash } from 'node:crypto';
import { setEpicProducer, sessionFingerprint } from '../../src/domain/epic-producer.js';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { chatTurnsService, queueTurn } from '../../src/domain/chat-turns.js';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain } from '../us1-helpers.js';
import { scheduleBugs } from '../../src/domain/notices/bugs.js';
import { runNotices } from '../../src/domain/notices/service.js';
import { rule } from '../../src/domain/notices/rule.js';
import { sessionRequest, ingestSession } from '../../src/domain/usage-ingest/session.js';
import { rebuildChatSession, rebuildQuarter, slotWriter } from '../../src/domain/usage-slots.js';

it.each(['producer', 'reviewer', 'orchestrator', 'coordinator', 'outside'])(
  'checks only placed standouts without tickets: %s',
  async (role) => {
    const d = startDomain();
    try {
      const r = d.read();
      const iso = (i: number) => new Date(d.clock.now().getTime() - i * rule.quarter).toISOString();
      const now = iso(0),
        at = iso(2);
      const setting = (key: string, value: unknown) =>
        d.sql
          .prepare(
            'INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)',
          )
          .run(key, JSON.stringify(value), now, now);
      setting('usage_source', {
        enabled: true,
        coordinator_folders: [{ project: 'RCP', path: '/work/control' }],
      });
      setting('usage_helper_seen_at', now);
      setting('usage_helper_pass', {
        state: 'complete',
        at: now,
        coverage_start_at: iso(224),
        backlog_files: 0,
        provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines: 1 }],
      });
      const base = d.sql.prepare(
        "INSERT INTO usage_slots(id,project_key,item_id,link,role,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES(?,'RCP','RCP-17','ticket','coordinator',?,?,'codex',10,100,?,?)",
      );
      for (let i = 224; i > 0; i--) base.run('base' + i, 'base' + i, iso(i), now, now);
      if (role === 'coordinator' || role === 'outside') {
        d.sql
          .prepare(
            "INSERT INTO usage_turns(key,project_key,link,client,session_id,at,workspace,received_at,fresh_input) VALUES ('turn','RCP',?,'codex','sun',?,?,?,1000000)",
          )
          .run(
            role === 'outside' ? 'unlinked' : 'overhead',
            at,
            role === 'outside' ? '/work/unknown' : '/work/control',
            now,
          );
        rebuildQuarter(r.db, at, slotWriter(r.db, now), new Set(['sun']));
      } else {
        seedChat(d, at, role);
      }
      expect(d.rows("SELECT item_id,role FROM usage_slots WHERE session_id='sun'")).toEqual([
        { item_id: null, role },
      ]);
      runNotices(r);
      const reason = () => d.rows('SELECT reason_code FROM notices');
      expect(reason()).toEqual([{ reason_code: 'not_clear' }]);
      const filed = async () => {
        scheduleBugs(r, d.services);
        await new Promise<void>((resolve) => setImmediate(resolve));
        return d.rows('SELECT bug_item_id FROM notices');
      };
      if (role === 'outside') {
        expect(sessionRequest(r.db)).toBeNull();
        expect(d.rows('SELECT id FROM notice_sessions')).toEqual([]);
        expect(await filed()).toEqual([{ bug_item_id: null }]);
        return;
      }
      const request = { client: 'codex' as const, session_id: 'sun' };
      expect(sessionRequest(r.db)).toEqual(request);
      expect(d.services.usage.syncConfig(r).settings.session_check).toEqual(request);
      if (role === 'producer') {
        // A fallback MCP alias must never become a log identity.
        d.sql.exec("UPDATE chat_turns SET agent_session_id=NULL,mcp_session_id='sun'");
        expect(sessionRequest(r.db)).toBeNull();
        d.sql.exec("UPDATE chat_turns SET agent_session_id='sun',mcp_session_id='alias'");
      }
      // BUILD_SPEC §5.34.1 held-out peak, 13 December 07:30 UTC.
      const check = {
        ...request,
        checked_at: now,
        steps: 90,
        largest_context_tokens: role === 'coordinator' ? 964912 : 100,
        most_repeated_call_count: 42,
        largest_output_bytes: 123,
        errors: 1,
        helpers_started: 2,
        tools: [],
      };
      ingestSession(r.db, check);
      runNotices(r);
      expect(sessionRequest(r.db)).toBeNull();
      expect(reason()).toEqual([
        { reason_code: role === 'coordinator' ? 'very_long_conversation' : 'same_call_repeated' },
      ]);
      expect(await filed()).toEqual([{ bug_item_id: expect.any(String) }]);
    } finally {
      await d.cleanup();
    }
  },
);

function seedChat(d: ReturnType<typeof startDomain>, at: string, role: string) {
  const r = d.read();
  d.sql
    .prepare(
      "INSERT INTO chats(id,project_key,scope,role,created_at,updated_at) VALUES ('chat','RCP','advisor','advisor',?,?)",
    )
    .run(at, at);
  d.sql
    .prepare(
      "INSERT INTO chat_turns(id,chat_id,state,agent,agent_session_id,mcp_session_id,trigger_json,usage_json,cost_usd,ended_at) VALUES ('turn','chat','done','codex','sun','alias',?,?,0.01,?)",
    )
    .run(
      JSON.stringify([{ chat_role: role }]),
      JSON.stringify({ input_tokens: 1000000, output_tokens: 7 }),
      at,
    );
  rebuildChatSession(r.db, r.now, 'turn');
}

// DKT-830: every slot here, including the baseline, comes from a real upload.
it.each([
  'F1 older ticket',
  'F2 combined packet',
  'F2 delayed apply',
  'provider pending',
  'provider rival outside',
  'provider delayed',
  'provider original gone',
  'provider gone delayed',
  'worker foreign pending',
  'worker foreign delayed',
  'worker foreign MCP',
  'run foreign pending',
  'run foreign delayed',
  'chat foreign pending',
  'chat foreign delayed',
  'unknown foreign pending',
  'unknown foreign delayed',
  'lease foreign pending',
  'lease foreign delayed',
  'lease foreign MCP',
  'worker pending',
  'worker delayed',
  'worker MCP',
  'worker dispatch',
  'run pending',
  'run delayed',
  'lease pending',
  'lease delayed',
  'archive pending',
  'archive delayed',
  'archive alias',
  'archive alone',
])('%s loses placement', async (scenario) => {
  const d = startDomain();
  try {
    const r = d.read(),
      usage = d.services.usage;
    const iso = (i: number) => new Date(d.clock.now().getTime() - i * rule.quarter).toISOString();
    const now = iso(0);
    // A registered workspace, but the responses predate its run.
    d.sql
      .prepare(
        `INSERT INTO runs (id,item_id,client,label,is_lead,state,workspace,last_signal_at,last_signal_kind,created_at,updated_at)
 VALUES ('later','RCP-1','codex','worker',0,'open',?,?,'session',?,?)`,
      )
      .run(JSON.stringify({ path: '/work/other' }), now, now, now);
    const setting = (key: string, value: unknown) =>
      d.sql
        .prepare('INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)')
        .run(key, JSON.stringify(value), now, now);
    setting('usage_source', {
      enabled: true,
      coordinator_folders: [{ project: 'RCP', path: '/work/control' }],
    });
    const record = (
      session_id: string,
      at: string,
      workspace = '/work/control',
      fresh_input = 100,
    ) => ({
      key: session_id + at,
      client: 'codex' as const,
      session_id,
      at,
      workspace,
      model: 'gpt-6.2-sol',
      fresh_input,
      cached_input: 0,
      cache_write: 0,
      cache_write_1h: 0,
      output: 0,
    });
    const archive = scenario.startsWith('archive');
    const run = { ok: true, interval_ms: 300000 };
    usage.ingest(r, {
      records: [
        ...Array.from({ length: 224 }, (_, i) => record('base' + i, iso(i + 1))),
        ...(archive ? [] : [record('sun', iso(2), '/work/control', 1000000)]),
      ],
      run,
    });
    if (archive) seedChat(d, iso(2), 'producer');
    setting('usage_helper_pass', {
      state: 'complete',
      at: now,
      coverage_start_at: iso(224),
      backlog_files: 0,
      provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines: 1 }],
    });
    runNotices(r);
    const request = { client: 'codex' as const, session_id: 'sun' };
    const settings = () => usage.syncConfig(r).settings.session_check;
    expect(settings()).toEqual(request);
    const session_check = {
      ...request,
      checked_at: now,
      steps: 90,
      largest_context_tokens: 964912,
      most_repeated_call_count: 42,
      largest_output_bytes: 123,
      errors: 1,
      helpers_started: 2,
      tools: [],
    };
    const reply = () => usage.ingest(r, { records: [], run, session_check });
    const completed = () => d.rows('SELECT done_at FROM notice_sessions');
    const delayed = scenario === 'F2 delayed apply' || scenario.endsWith('delayed');
    if (delayed) {
      reply();
      expect(completed()).toEqual([{ done_at: now }]);
    }
    const foreign = scenario.includes('foreign');
    const project = foreign ? 'ALT' : 'RCP';
    if (foreign) addProject(d, project);
    const item = foreign
      ? d.write(OWNER_ACTOR, (w, s) =>
          s.items.create(w, {
            project,
            type: 'Task',
            title: 'Unrelated work',
            priority: 2,
            status: 'planning',
          }),
        ).id
      : 'RCP-17';
    const mcp = scenario.endsWith('MCP');
    if (scenario.startsWith('worker') || scenario.startsWith('run')) {
      // Register on an unrelated item after the coordinator standout was captured.
      if (scenario.startsWith('worker')) {
        const dispatched = scenario === 'worker dispatch';
        d.sql
          .prepare(
            `INSERT INTO dispatches(id,project_key,item_id,role,state,agent,reason,requested_by,created_at,updated_at)
        VALUES ('other',?,?,'verifier',?,?,'test','owner',?,?)`,
          )
          .run(project, item, delayed ? 'ended' : 'working', mcp ? null : 'claude', now, now);
        d.sql
          .prepare(
            `INSERT INTO worker_sessions(id,dispatch_id,agent,acp_session_id,mcp_session_id,started_at,ended_at)
        VALUES ('rival','other',?,?,?,?,?)`,
          )
          .run(
            dispatched ? 'codex' : 'claude',
            mcp ? 'other' : 'sun',
            mcp ? 'sun' : 'alias',
            now,
            delayed ? now : null,
          );
      } else {
        d.sql
          .prepare(
            `INSERT INTO runs(id,item_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
          VALUES ('rival',?,'claude-code','sun',0,?,?,'session',?,?)`,
          )
          .run(item, delayed ? 'finished' : 'open', now, now, now);
      }
      expect(d.rows("SELECT provider,role FROM usage_slots WHERE session_id='sun'")).toEqual([
        { provider: 'codex', role: 'coordinator' },
      ]);
      if (!delayed) {
        expect.soft(settings()).toBeNull();
        reply();
      }
    } else if (scenario.startsWith('chat')) {
      // The configured agent agrees with the original. Only session_agent conflicts.
      d.sql
        .prepare(
          "INSERT INTO chats(id,project_key,scope,role,agent,agent_session_id,session_agent,created_at,updated_at) VALUES ('ch_a_ALT',?,'advisor','advisor','codex','sun','claude',?,?)",
        )
        .run(project, now, now);
      expect(d.rows("SELECT id FROM chat_turns WHERE chat_id='ch_a_ALT'")).toEqual([]);
      if (!delayed) {
        expect.soft(settings()).toBeNull();
        reply();
      }
    } else if (scenario.startsWith('unknown')) {
      d.sql
        .prepare(
          "INSERT INTO chats(id,project_key,scope,role,created_at,updated_at) VALUES ('ch_a_ALT',?,'advisor','advisor',?,?)",
        )
        .run(project, now, now);
      d.sql
        .prepare(
          "INSERT INTO chat_turns(id,chat_id,state,agent_session_id,trigger_json,ended_at) VALUES ('unknown','ch_a_ALT','done','sun','[]',?)",
        )
        .run(now);
      expect(
        d.rows(
          "SELECT t.agent, t.reply_agent, c.agent AS fallback FROM chat_turns t JOIN chats c ON c.id=t.chat_id WHERE t.id='unknown'",
        ),
      ).toEqual([{ agent: null, reply_agent: null, fallback: null }]);
      if (!delayed) {
        expect.soft(settings()).toBeNull();
        reply();
      }
    } else if (scenario.startsWith('lease')) {
      const chatId = 'ch_a_' + project;
      d.sql
        .prepare(
          "INSERT INTO chats(id,project_key,scope,role,created_at,updated_at) VALUES (?,?,'advisor','advisor',?,?)",
        )
        .run(chatId, project, now, now);
      const turn = d.write(SYSTEM_ACTOR, (w) =>
        queueTurn(w, chatId, { type: 'owner_message' }, { agent: 'claude' }),
      );
      const lease = d.write(SYSTEM_ACTOR, (w) => chatTurnsService.claim(w, turn.id));
      d.write(SYSTEM_ACTOR, (w) =>
        chatTurnsService.session(
          w,
          turn.id,
          {
            agent: 'claude',
            agent_session_id: mcp ? 'other' : 'sun',
            mcp_session_id: mcp ? 'sun' : 'alias',
          },
          lease.lease_token,
        ),
      );
      expect(
        d.rows(
          'SELECT state,reply_agent,agent_session_id,ended_at FROM chat_turns WHERE id=?',
          turn.id,
        ),
      ).toEqual([
        {
          state: 'running',
          reply_agent: 'claude',
          agent_session_id: mcp ? 'other' : 'sun',
          ended_at: null,
        },
      ]);
      if (!delayed) {
        expect.soft(settings()).toBeNull();
        reply();
      }
    } else if (archive) {
      const alone = scenario === 'archive alone';
      const alias = scenario === 'archive alias';
      const client = alone ? 'codex' : 'claude-code';
      const session_id = alias ? 'alias' : 'sun';
      usage.ingest(r, { run, records: [{ ...record(session_id, iso(2.01)), client }] });
      expect(d.rows('SELECT project_key,client,session_id FROM usage_chat_logs')).toEqual([
        { project_key: 'RCP', client, session_id },
      ]);
      if (!alias && !alone)
        expect(
          d.rows("SELECT provider,role FROM usage_slots WHERE session_id='sun' ORDER BY provider"),
        ).toEqual([
          { provider: 'claude-code', role: 'producer' },
          { provider: 'codex', role: 'producer' },
        ]);
      if (alone) {
        // Retire the only authorizing turn, keeping its slot and same-provider archive.
        d.sql.exec("DELETE FROM chat_turns WHERE id='turn'");
        expect(d.rows("SELECT DISTINCT provider FROM usage_slots WHERE session_id='sun'")).toEqual([
          { provider: 'codex' },
        ]);
      }
      if (!delayed) {
        expect.soft(settings()).toBeNull();
        reply();
      }
    } else {
      const collision = scenario.startsWith('provider');
      const gone = scenario.includes('gone');
      // Simulate expired source history. Rebuild the same quarter via ingest.
      if (gone) d.sql.exec("DELETE FROM usage_turns WHERE session_id='sun'");
      const rivalOutside = scenario === 'provider rival outside';
      const records = gone || rivalOutside ? [] : [record('sun', iso(1.5), '/work/other')];
      if (scenario === 'F1 older ticket') records.push(record('sun', iso(1.75), '/work/rcp-1'));
      usage.ingest(r, {
        records: collision
          ? [
              ...records,
              {
                ...record(
                  'sun',
                  iso(gone ? 1.5 : 0.5),
                  rivalOutside ? '/work/other' : '/work/control',
                ),
                client: 'claude-code',
              },
            ]
          : records,
        run,
        ...(scenario === 'F2 combined packet' ? { session_check } : {}),
      });
      if (collision) {
        expect(
          d.rows("SELECT provider,role FROM usage_slots WHERE session_id='sun' ORDER BY provider"),
        ).toEqual([
          { provider: 'claude-code', role: rivalOutside ? 'outside' : 'coordinator' },
          ...(gone ? [] : [{ provider: 'codex', role: rivalOutside ? 'coordinator' : 'outside' }]),
        ]);
        if (!delayed) {
          expect.soft(settings()).toBeNull();
          usage.ingest(r, {
            records: [],
            run,
            session_check: rivalOutside
              ? session_check
              : { ...session_check, client: 'claude-code' },
          });
        }
      } else {
        expect(d.rows("SELECT role,item_id FROM usage_slots WHERE session_id='sun'")).toEqual([
          { role: 'outside', item_id: null },
        ]);
      }
      if (scenario === 'F1 older ticket') {
        expect(
          d.rows("SELECT item_id FROM usage_turns WHERE session_id='sun' AND link='ticket'"),
        ).toEqual([{ item_id: 'RCP-1' }]);
        expect.soft(settings()).toBeNull();
        reply();
      }
    }
    if (!delayed) expect.soft(completed()).toEqual([{ done_at: null }]);
    runNotices(r);
    scheduleBugs(r, d.services);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(d.rows('SELECT reason_code,bug_item_id FROM notices')).toEqual([
      { reason_code: 'not_clear', bug_item_id: null },
    ]);
  } finally {
    await d.cleanup();
  }
});

const source = (file: string) =>
  readFileSync(new URL('../../src/domain/' + file, import.meta.url), 'utf8');
const builder = source('usage-slots.ts');
const resolver = source('usage-ingest/session.ts');
type TestDb = ReturnType<typeof startDomain>['sql'];
// DKT-830: red may mean a slot source is missing from provider evidence.
// Trace every source before changing this guard. Do not loosen it. The only
// interpolation allowed is usage-slots.ts:51's history upsert, fully checked
// both ways. Do not add a new interpolation to it.
function statements(db: TestDb, text: string, builderFile: boolean) {
  const file = ts.createSourceFile('input.ts', text, ts.ScriptTarget.Latest, true);
  const statements: string[] = [];
  let historySeen = false;
  function add(sql: string) {
    db.prepare(sql); // Resolve identifiers against the migrated schema without executing.
    statements.push(sql);
  }
  function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const call = node.parent;
      const method = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression)
          ? node.argumentExpression.text
          : null;
      // Indirect calls could hide SQL from this inventory.
      if (method === null && ts.isCallExpression(call) && call.expression === node)
        throw Error('Dynamic SQL method');
      if (method === 'prepare' || method === 'exec') {
        if (!ts.isCallExpression(call) || call.expression !== node)
          throw Error('Dynamic SQL method');
        const arg = call.arguments[0];
        if (arg && ts.isStringLiteralLike(arg)) add(arg.text);
        else if (
          builderFile &&
          !historySeen &&
          arg &&
          ts.isTemplateExpression(arg) &&
          arg.head.text.startsWith('INSERT INTO usage_slots(') &&
          arg.head.text.endsWith(' DO ') &&
          arg.templateSpans.length === 1
        ) {
          const span = arg.templateSpans[0]!;
          const expr = span.expression;
          if (
            !ts.isConditionalExpression(expr) ||
            !ts.isIdentifier(expr.condition) ||
            expr.condition.text !== 'history' ||
            !ts.isStringLiteralLike(expr.whenTrue) ||
            expr.whenTrue.text !== 'NOTHING' ||
            !ts.isStringLiteralLike(expr.whenFalse) ||
            !expr.whenFalse.text.startsWith('UPDATE SET ') ||
            span.literal.text !== ''
          )
            throw Error('Dynamic SQL in history upsert');
          historySeen = true;
          for (const branch of [expr.whenTrue, expr.whenFalse]) add(arg.head.text + branch.text);
        } else throw Error('Dynamic SQL: ' + node.getText(file));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!statements.length) throw Error('Missing SQL');
  return statements;
}

function guard(db: TestDb, slots: string, session: string) {
  const queries = statements(db, slots, true);
  const evidence = statements(db, session, false).filter((sql) =>
    sql.includes('WITH wanted_projects AS'),
  );
  if (evidence.length !== 1) throw Error('Missing provider evidence query');
  // Authorization alone cannot prove that a source participates in the veto.
  const [inputs, join] = evidence[0]!.toLowerCase().split('), identities as (');
  if (!inputs || !join) throw Error('Cannot isolate provider evidence inputs');
  const exempt = new Set([
    'settings', // Historical rebuild cursor invalidation only.
  ]);
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').pluck();
  for (const table of exempt) {
    const names = columns.all(table) as string[];
    if (!names.length || names.some((name) => name.toLowerCase().includes('session')))
      throw Error('Cannot exempt session-bearing or unknown table: ' + table);
  }
  // Only the fingerprint column is outside the raw ID namespace. Every
  // additional session column must be classified before the guard passes.
  const itemColumns = columns.all('items') as string[];
  expect(itemColumns.filter((name) => name.toLowerCase().includes('session'))).toEqual([
    'producer_session',
  ]);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .pluck()
    .all() as string[];
  for (const table of tables) {
    const name = table.toLowerCase();
    if (exempt.has(name) || !queries.some((q) => q.toLowerCase().includes(name))) continue;
    if (inputs.includes(name)) continue;
    // Account for the one role-only read by its actual item columns.
    // A second lookup or any use of the fingerprint must be reviewed.
    if (name === 'items') {
      const reads = queries.filter((q) => q.toLowerCase().includes(name));
      expect(reads).toHaveLength(1);
      expect(reads[0]!.trim()).toBe(`SELECT r.label,r.is_lead,i.type,d.role,r.workspace,r.session_id
 FROM runs r JOIN items i ON i.id=r.item_id LEFT JOIN dispatches d ON d.run_id=r.id
 WHERE r.session_id=@session OR (r.item_id=@item AND r.created_at<=@at)
 ORDER BY (r.session_id IS @session) DESC,r.created_at DESC`);
    } else throw Error('Missing provider evidence: ' + name);
  }
}

it('stores only the producer fingerprint for a real assignment', async () => {
  const d = startDomain();
  try {
    const raw = 'dkt830-producer-known-id';
    d.write(d.agent('codex', { session_id: raw }), (w) =>
      setEpicProducer(w, { id: 'RCP-1', producer: 'rcp-producer' }),
    );
    const stored = d.row<{ producer_session: string }>(
      "SELECT producer_session FROM items WHERE id='RCP-1'",
    ).producer_session;
    const expected = createHash('sha256')
      .update('docket-producer-session:' + raw)
      .digest('hex')
      .slice(0, 24);
    expect(stored).toBe(expected);
    expect(stored).toBe(sessionFingerprint(raw));
    expect(stored).not.toBe(raw);
    expect(stored).not.toContain(raw);
    expect(
      d.rows("SELECT name FROM pragma_table_info('items') WHERE lower(name) LIKE '%session%'"),
    ).toEqual([{ name: 'producer_session' }]);
  } finally {
    await d.cleanup();
  }
});

it('guards slot source coverage in provider evidence', async () => {
  const d = startDomain();
  try {
    guard(d.sql, builder, resolver);
  } finally {
    await d.cleanup();
  }
});

it('rejects unaccounted slot sources in SQLite joins, new statements and dynamic SQL', async () => {
  const d = startDomain();
  try {
    d.sql.exec('CREATE TABLE additional_provider_source(sid TEXT,alt_client TEXT)');
    const name = 'additional_provider_source';
    for (const join of [
      ', ' + name,
      " JOIN '" + name + "'",
      ' JOIN [' + name + ']',
      ' JOIN "' + name + '"',
      ' JOIN \\`' + name + '\\`',
    ]) {
      const changed = builder
        .replace('link,client provider,workspace,at,', 'link,a.alt_client provider,workspace,at,')
        .replace(
          'FROM usage_turns\n WHERE (session_id',
          'FROM usage_turns' + join + ' a\n WHERE a.sid=session_id AND (session_id',
        );
      expect
        .soft(() => guard(d.sql, changed, resolver), join)
        .toThrow('Missing provider evidence: ' + name);
    }
    expect
      .soft(() =>
        guard(
          d.sql,
          builder + "\nsql.prepare('SELECT alt_client FROM additional_provider_source')",
          resolver,
        ),
      )
      .toThrow('Missing provider evidence: ' + name);
    expect
      .soft(() => guard(d.sql, builder + '\nsql.prepare(`SELECT * FROM ${table}`)', resolver))
      .toThrow('Dynamic SQL');
    expect
      .soft(() =>
        guard(d.sql, builder + "\nsql.prepare('SELECT * FROM nonexistent_source')", resolver),
      )
      .toThrow('no such table');
    const third = builder.replace("? 'NOTHING'", "? history ? 'NOTHING' : 'NOTHING'");
    expect.soft(() => guard(d.sql, third, resolver)).toThrow('Dynamic SQL');
    const missing = resolver.replace('FROM usage_chat_logs', 'FROM usage_turns');
    expect
      .soft(() => guard(d.sql, builder, missing))
      .toThrow('Missing provider evidence: usage_chat_logs');
  } finally {
    await d.cleanup();
  }
});

// DKT-830: these IDs shape placement globally. Their veto inputs must not
// depend on a parent row, project key, item, lease state or completion.
it('reads registrations directly without a project filter or filtering join', async () => {
  const d = startDomain();
  try {
    for (const table of ['worker_sessions', 'runs', 'chat_turns']) {
      const columns = d.rows<{ name: string }>('SELECT name FROM pragma_table_info(?)', table);
      expect(columns.length).toBeGreaterThan(0);
      expect(columns.map((c) => c.name)).not.toContain('project_key');
    }
    const sql = statements(d.sql, resolver, false).find((q) =>
      q.includes('WITH wanted_projects AS'),
    )!;
    const veto = sql.split('), raw_registrations AS (')[1]?.split('), identities AS (')[0];
    expect(veto).toBeDefined();
    expect(veto?.toLowerCase()).not.toContain('project');
    // Pin the direct reads, ID-only metadata projections and LEFT semantics.
    const registration = veto?.split('), evidence(client, session_id) AS (')[0];
    expect(
      registration
        ?.trim()
        .split('\n')
        .map((line) => line.trim()),
    ).toMatchInlineSnapshot(`
      [
        "SELECT agent, acp_session_id AS session_id, dispatch_id, NULL AS run_id, NULL AS chat_id FROM worker_sessions",
        "UNION ALL SELECT agent, mcp_session_id, dispatch_id, NULL, NULL FROM worker_sessions",
        "UNION ALL SELECT client, session_id, NULL, id, NULL FROM runs",
        "UNION ALL SELECT coalesce(reply_agent,agent), agent_session_id, NULL, NULL, chat_id FROM chat_turns",
        "UNION ALL SELECT coalesce(reply_agent,agent), mcp_session_id, NULL, NULL, chat_id FROM chat_turns",
        "), chat_sessions AS (",
        "SELECT id, agent_session_id FROM chats",
        "), chat_aliases AS (",
        "SELECT agent_session_id, mcp_session_id FROM chat_turns",
        "), dispatch_agents AS (",
        "SELECT id, agent FROM dispatches",
        "), run_agents AS (",
        "SELECT run_id AS id, agent FROM dispatches",
        "), chat_agents AS (",
        "SELECT id, agent FROM chats",
        "), session_agents AS (",
        "SELECT id, session_agent AS agent FROM chats",
        "), registrations(agent, session_id) AS (",
        "SELECT coalesce(r.agent,c.agent,'unknown'), r.session_id",
        "FROM raw_registrations r LEFT JOIN chat_agents c ON c.id=r.chat_id",
        "UNION ALL",
        "SELECT coalesce(a.agent,'unknown'), c.agent_session_id",
        "FROM chat_sessions c LEFT JOIN session_agents a ON a.id=c.id",
        "UNION ALL",
        "SELECT d.agent, r.session_id FROM raw_registrations r LEFT JOIN dispatch_agents d ON d.id=r.dispatch_id",
        "UNION ALL",
        "SELECT d.agent, r.session_id FROM raw_registrations r LEFT JOIN run_agents d ON d.id=r.run_id",
      ]
    `);
  } finally {
    await d.cleanup();
  }
});
