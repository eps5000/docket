import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import { settledOf, type StoredExit } from '../../src/domain/exit-reports.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import * as pageStates from '../../src/domain/workflow/page-states.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;

interface EventRead {
  query: string;
  args: unknown[];
  boundArgs?: unknown[];
  method: 'all' | 'get' | 'iterate' | 'run' | 'columns';
}

const EXEC_METHODS = new Set(['all', 'get', 'iterate', 'run', 'columns']);
const CHAIN_METHODS = new Set(['bind', 'pluck', 'expand', 'raw', 'safeIntegers']);
const STATEMENT_PROPERTIES = new Set(['busy', 'reader', 'readonly', 'source']);
const BLOCKED_STATEMENT_PROPERTIES = new Set(['database']);

function capturePreparedReads(sql: typeof h.server.runtime.db.sqlite): {
  reads: EventRead[];
  proxy: typeof sql;
} {
  const reads: EventRead[] = [];
  const original = sql.prepare.bind(sql);
  const proxy = new Proxy(sql, {
    get(target, property) {
      if (property !== 'prepare') return Reflect.get(target, property);
      return (query: string) => {
        const statement = original(query);
        let boundArgs: unknown[] | undefined;
        const statementProxy = new Proxy(statement, {
          getOwnPropertyDescriptor(inner, property) {
            if (property === 'database')
              throw new Error(`Statement.database descriptor bypasses read-cost capture: ${query}`);
            return Reflect.getOwnPropertyDescriptor(inner, property);
          },
          get(inner, method) {
            if (typeof method === 'string' && EXEC_METHODS.has(method))
              return (...args: unknown[]) => {
                reads.push({
                  query,
                  args,
                  ...(boundArgs ? { boundArgs } : {}),
                  method: method as EventRead['method'],
                });
                return Reflect.apply(Reflect.get(inner, method), inner, args);
              };
            if (typeof method === 'string' && CHAIN_METHODS.has(method))
              return (...args: unknown[]) => {
                const result = Reflect.apply(Reflect.get(inner, method), inner, args);
                if (result !== inner)
                  throw new Error(`Statement.${method} did not return its statement: ${query}`);
                if (method === 'bind') boundArgs = args;
                return statementProxy;
              };
            if (typeof method === 'string' && BLOCKED_STATEMENT_PROPERTIES.has(method))
              throw new Error(`Statement.database bypasses read-cost capture: ${query}`);
            if (typeof method === 'string' && STATEMENT_PROPERTIES.has(method))
              return Reflect.get(inner, method);
            throw new Error(
              `Unclassified Statement method or property ${String(method)}: ${query}`,
            );
          },
        });
        return statementProxy;
      };
    },
  });
  return { reads, proxy };
}

/** SQLite bytecode finds event reads even through aliases, CTEs and views. */
function visitedEventRows(reads: EventRead[]): number {
  const sql = h.server.runtime.db.sqlite;
  const eventRoots = new Set(
    (
      sql
        .prepare("SELECT rootpage FROM sqlite_master WHERE tbl_name = 'events' AND rootpage > 0")
        .all() as { rootpage: number }[]
    ).map((row) => row.rootpage),
  );
  let visited = 0;
  sql.function('__dkt272_visit_event', (_rowid: number) => {
    visited++;
    return 1;
  });
  for (const { query, args, boundArgs, method } of reads) {
    const explained = sql.prepare(`EXPLAIN ${query}`);
    if (boundArgs) explained.bind(...boundArgs);
    const bytecode = explained.all(...args) as {
      opcode: string;
      p2: number;
      p3: number;
    }[];
    if (
      !bytecode.some(
        (op) =>
          (op.opcode === 'OpenRead' || op.opcode === 'ReopenIdx' || op.opcode === 'OpenWrite') &&
          op.p3 === 0 &&
          eventRoots.has(op.p2),
      )
    )
      continue;
    if (!/^\s*(SELECT|WITH)\b/i.test(query))
      throw new Error(`Event-reading statement is not a SELECT: ${query}`);
    const tableReference =
      /\b(?:FROM|JOIN)\s+(?:(?:main|temp)\s*\.\s*)?(?:events|"events"|\[events\]|`events`)(?=\s|,|\)|$)/gi;
    const references = [...query.matchAll(tableReference)].length;
    let instrumentedReferences = 0;
    let instrumented = query.replace(
      /\b(FROM|JOIN)\s+(?:(?:main|temp)\s*\.\s*)?(?:events|"events"|\[events\]|`events`)(?:\s+(?:AS\s+)?((?!WHERE\b|ON\b|INDEXED\b|ORDER\b|GROUP\b|LIMIT\b)[a-z_][a-z_0-9]*))?(?:\s+INDEXED\s+BY\s+(?:[a-z_0-9]+|"[^"]+"|\[[^\]]+\]|`[^`]+`))?\s+(WHERE|ON)\s+/gi,
      (match, _source: string, alias: string | undefined, _clause: string) => {
        instrumentedReferences++;
        const rowid = `${alias ?? 'events'}.rowid`;
        return `${match}__dkt272_visit_event(${rowid}) AND `;
      },
    );
    if (instrumentedReferences < references) {
      instrumented = instrumented.replace(
        /\bFROM\s+events\s+(?:AS\s+)?([a-z_][a-z_0-9]*)\s+(?:(?:LEFT|INNER|CROSS|RIGHT|FULL)\s+)?JOIN\b[\s\S]*?\bWHERE\s+/gi,
        (match, alias: string) => {
          instrumentedReferences++;
          return `${match}__dkt272_visit_event(${alias}.rowid) AND `;
        },
      );
    }
    if (instrumentedReferences < references) {
      instrumented = instrumented.replace(/\bFROM\s+events\s*;?$/i, (match) => {
        instrumentedReferences++;
        return `${match.replace(/;$/, '')} WHERE __dkt272_visit_event(events.rowid)`;
      });
    }
    if (references === 0 || instrumentedReferences !== references)
      throw new Error(`Could not instrument event-reading statement: ${query}`);
    let statement;
    try {
      statement = sql.prepare(instrumented);
    } catch (error) {
      throw new Error(`Could not prepare instrumented event query: ${instrumented}`, {
        cause: error,
      });
    }
    if (boundArgs) statement.bind(...boundArgs);
    if (method === 'get') statement.get(...args);
    else if (method === 'all') statement.all(...args);
    else if (method === 'iterate') for (const _row of statement.iterate(...args)) void _row;
    else if (method === 'columns') statement.columns();
    else throw new Error(`Event-reading Statement.run is forbidden in a read path: ${query}`);
  }
  return visited;
}

beforeAll(async () => {
  h = await startHarness({ stress: true });
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.runtime.clock().toISOString();
  const current = (
    sql
      .prepare(
        "SELECT count(*) AS n FROM items WHERE project_key = 'STR' AND type NOT IN ('Epic', 'Release') AND status <> 'canceled'",
      )
      .get() as { n: number }
  ).n;
  const insertItem = sql.prepare(
    `INSERT INTO items (id, project_key, type, title, description_md, outcome_md,
      status, priority, imported, version, created_at, updated_at)
     VALUES (?, 'STR', 'Bug', 'Read-cost fixture', '', 'Bounded workflow projection',
      'ready', 2, 0, 1, ?, ?)`,
  );
  sql.transaction(() => {
    for (let n = current; n < 500; n++) insertItem.run(`STR-${1000 + n}`, now, now);
  })();
  const tickets = sql
    .prepare(
      "SELECT id FROM items WHERE project_key = 'STR' AND type NOT IN ('Epic', 'Release') AND status <> 'canceled' ORDER BY id",
    )
    .all() as { id: string }[];
  const insertEpic = sql.prepare(
    `INSERT INTO items (id, project_key, type, title, description_md, outcome_md,
      status, priority, imported, version, created_at, updated_at)
     VALUES (?, 'STR', 'Epic', 'Read-cost parent', '', 'Plan the work',
      'planning', 2, 0, 1, ?, ?)`,
  );
  const shape = sql.prepare(
    "UPDATE items SET status = 'planning', epic_id = ?, outcome_md = 'Bounded workflow projection', shared_none_at = ? WHERE id = ?",
  );
  const acceptance = sql.prepare(
    "INSERT INTO acceptance_criteria (id, item_id, position, text, created_at, updated_at) VALUES (?, ?, 0, 'Prove the work', ?, ?)",
  );
  const insertClosedEpic = sql.prepare(
    `INSERT INTO items (id, project_key, type, title, description_md, outcome_md,
      status, priority, imported, version, created_at, updated_at)
     VALUES (?, 'STR', 'Epic', 'Closed read-cost parent', '', 'Released',
      'done', 2, 0, 1, ?, ?)`,
  );
  const insertCanceledChild = sql.prepare(
    `INSERT INTO items (id, project_key, type, title, description_md, outcome_md,
      status, priority, imported, version, epic_id, created_at, updated_at)
     VALUES (?, 'STR', 'Bug', 'Canceled release child', '', 'Closed with epic',
      'canceled', 2, 0, 1, ?, ?, ?)`,
  );
  sql.transaction(() => {
    for (let n = 0; n < 60; n++) insertEpic.run(`STR-${2000 + n}`, now, now);
    for (let n = 0; n < 50; n++) {
      insertClosedEpic.run(`STR-${3000 + n}`, now, now);
      insertCanceledChild.run(`STR-${4000 + n}`, `STR-${3000 + n}`, now, now);
    }
    sql
      .prepare(
        "UPDATE items SET priority = 1, updated_at = '2000-01-01T00:00:00.000Z' WHERE id IN ('STR-2000', 'STR-2001')",
      )
      .run();
    for (let n = 0; n < 30; n++) {
      sql
        .prepare(
          "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES (?, ?, 'test', 1, 'finished', ?, 'report', ?, ?)",
        )
        .run(`dkt272_epic_run_${n}`, `STR-${2000 + n}`, now, now, now);
      if (n % 6 === 0)
        sql
          .prepare(
            "INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, 'Owner decision?', 'test', ?, ?)",
          )
          .run(`dkt272_epic_question_${n}`, `STR-${2000 + n}`, now, now);
    }
    for (const [n, ticket] of tickets.entries()) {
      shape.run(`STR-${2000 + (n % 60)}`, now, ticket.id);
      acceptance.run(`dkt272_accept_${n}`, ticket.id, now, now);
    }
    for (let n = 0; n < tickets.length; n += 10) {
      const id = tickets[n]!.id;
      sql
        .prepare(
          "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES (?, ?, 'test', 1, 'finished', ?, 'report', ?, ?)",
        )
        .run(`dkt272_run_${n}`, id, now, now, now);
      sql
        .prepare(
          "INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, 'Decision?', 'test', ?, ?)",
        )
        .run(`dkt272_question_${n}`, id, now, now);
      const blocker = tickets[n + 1];
      if (blocker)
        sql
          .prepare(
            "INSERT INTO links (id, from_id, to_id, type, created_by, created_at, updated_at) VALUES (?, ?, ?, 'blocks', 'test', ?, ?)",
          )
          .run(`dkt272_block_${n}`, blocker.id, id, now, now);
      const prId = `dkt272/repo#${n + 1}`;
      sql
        .prepare(
          "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'dkt272/repo', ?, 'Fixture', 'fixture', 'open', 'pending', ?, ?, ?, ?)",
        )
        .run(prId, n + 1, now, now, now, now);
      sql
        .prepare(
          "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'primary', ?, ?)",
        )
        .run(`dkt272_pr_${n}`, prId, id, now, now);
      const reported = tickets[n + 2];
      if (reported) {
        const runId = `dkt273_reported_run_${n}`;
        sql
          .prepare(
            "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES (?, ?, 'test', 1, 'finished', ?, 'report', ?, ?)",
          )
          .run(runId, reported.id, now, now, now);
        sql
          .prepare(
            "INSERT INTO artifacts (id, item_id, kind, label, state, provenance, run_id, created_at, updated_at) VALUES (?, ?, 'pr', 'Reported PR', 'merged', 'agent', ?, ?, ?)",
          )
          .run(`dkt273_artifact_${n}`, reported.id, runId, now, now);
      }
    }
  })();
  const events = (sql.prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n;
  const insertEvent = sql.prepare(
    `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id)
     VALUES (?, 'agent', 'STR', 'STR-3', 'item.updated', 'Unrelated history',
      '{"changed":{"effort":{"new":2}}}', ?)`,
  );
  sql.transaction(() => {
    for (let n = events; n < 90_000; n++) insertEvent.run(now, `dkt272_history_${n}`);
  })();
});
afterAll(() => h.close());

describe('DKT-272 Work projection budget', () => {
  it('evaluates an incomplete Epic checklist without repeating the release gates', () => {
    const db = h.server.runtime.db;
    const sql = db.sqlite;
    sql.exec('SAVEPOINT dkt272_review_cost');
    try {
      const now = h.server.runtime.clock().toISOString();
      sql
        .prepare(
          "INSERT INTO agent_checks (id, item_id, position, text, state, added_by, created_at, updated_at) VALUES ('dkt272_review_check', 'STR-2000', 0, 'Review proof', 'todo', 'test', ?, ?)",
        )
        .run(now, now);
      const prepare = sql.prepare.bind(sql);
      let ticketReads = 0;
      const proxy = new Proxy(sql, {
        get(target, property) {
          if (property !== 'prepare') return Reflect.get(target, property);
          return (query: string) => {
            if (/SELECT id, title, status, type, epic_id FROM items\s+WHERE epic_id IN/.test(query))
              ticketReads++;
            return prepare(query);
          };
        },
      });
      const facts = computeFacts({ ...db, sqlite: proxy }, 'STR-2000', now, {
        config: h.server.runtime.config,
      });
      expect(facts.release_checklist_complete).toBe(false);
      expect(facts.release_review_checklist_complete).toBe(false);
      expect(ticketReads).toBe(2);
    } finally {
      sql.exec('ROLLBACK TO dkt272_review_cost; RELEASE dkt272_review_cost');
    }
  });
  it('projects a capped set when Work returns 500 tickets', () => {
    const work = h.server.runtime.services.views.work(
      readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
      { scope: 'STR', layout: 'list' },
    );
    expect(work.items).toHaveLength(500);
    expect(work.items.filter((item) => item.workflow_state)).toHaveLength(60);
    expect(work.items[0]?.workflow_state?.next_owner).toBeDefined();
    const now = h.server.runtime.clock().toISOString();
    for (const row of work.items.slice(0, 60)) {
      const expected = evaluate(h.server.runtime.db, row.id, now, {
        config: h.server.runtime.config,
      });
      expect(row.workflow_state?.substatus).toBe(expected.substatus);
      expect(row.workflow_state?.next_owner).toBe(expected.next_owner);
      expect(row.workflow_state?.next_action).toBe(expected.next_action);
    }
  });

  it('uses a fixed statement budget for the projected Work page', () => {
    let statements = 0;
    const workflowPages: { ids: number; statements: number }[] = [];
    const plans: string[] = [];
    const explained = new Set<string>();
    const originalPage = pageStates.pageWorkflowStates;
    const spy = vi
      .spyOn(pageStates, 'pageWorkflowStates')
      .mockImplementation((db, ids, now, config) => {
        const sql = db.sqlite;
        const original = sql.prepare.bind(sql);
        const proxy = new Proxy(sql, {
          get(target, property) {
            if (property !== 'prepare') return Reflect.get(target, property);
            return (query: string) => {
              const statement = original(query);
              return new Proxy(statement, {
                get(inner, method) {
                  if (method === 'get' || method === 'all')
                    return (...args: unknown[]) => {
                      statements++;
                      if (/^\s*(SELECT|WITH)\b/i.test(query) && !explained.has(query)) {
                        explained.add(query);
                        plans.push(
                          ...(
                            original(`EXPLAIN QUERY PLAN ${query}`).all(...args) as {
                              detail: string;
                            }[]
                          ).map((row) => row.detail),
                        );
                      }
                      return Reflect.apply(inner[method], inner, args);
                    };
                  const value = Reflect.get(inner, method);
                  return typeof value === 'function' ? value.bind(inner) : value;
                },
              });
            };
          },
        });
        const before = statements;
        const result = originalPage({ ...db, sqlite: proxy }, ids, now, config);
        workflowPages.push({ ids: ids.length, statements: statements - before });
        return result;
      });
    try {
      const work = h.server.runtime.services.views.work(
        readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
        { scope: 'STR', layout: 'list' },
      );
      expect(work.items).toHaveLength(500);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      // DKT-350: fixed 230 = original 30 for 60 ticket states + at most five
      // active release-boundary Epics at 40 statements each. Fifty closed
      // Epics with canceled children exercise the same cheap fact gate, but
      // must not make Work's read cost grow with historical completed work.
      expect(work.epics.filter((epic) => epic.status === 'done').length).toBeGreaterThanOrEqual(50);
      expect(spy.mock.calls[0]![1].length).toBeLessThanOrEqual(65);
      // DKT-528's true headlines add 2 progress epics (90 executed statements)
      // and 11 planning epics that hold others with no live run or owner ask
      // (519 statements for stalled-chain evaluation). Closed epics add none.
      // The old projected page uses 223 of its 230-statement allowance.
      // Work now asks for the stalled set before building its ticket page.
      // A prior read can warm that set, so the 11-epic page is optional here.
      expect(workflowPages.filter((page) => page.ids !== 11).map((page) => page.ids)).toEqual([
        65, 2,
      ]);
      expect(workflowPages.filter((page) => page.ids === 11)).toHaveLength(
        workflowPages.length - 2,
      );
      expect(workflowPages.length).toBeLessThanOrEqual(3);
      expect(workflowPages.find((page) => page.ids === 65)?.statements).toBeLessThanOrEqual(230);
      expect(workflowPages.find((page) => page.ids === 2)?.statements).toBeLessThanOrEqual(90);
      if (workflowPages.some((page) => page.ids === 11))
        expect(workflowPages.find((page) => page.ids === 11)?.statements).toBeLessThanOrEqual(519);
      expect(statements).toBeLessThanOrEqual(230 + 90 + 519);
      expect(plans.filter((detail) => /\bSCAN (?:items|events)\b/i.test(detail))).toEqual([]);
      expect(plans.some((detail) => detail.includes('artifacts_reported_pr'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('batches reported PR facts on a realistic 500-ticket page', () => {
    const db = h.server.runtime.db;
    const ids = (
      db.sqlite
        .prepare(
          "SELECT id FROM items WHERE project_key = 'STR' AND type NOT IN ('Epic', 'Release') AND status <> 'canceled' ORDER BY id",
        )
        .all() as { id: string }[]
    ).map((row) => row.id);
    const reported = (
      db.sqlite.prepare("SELECT item_id FROM artifacts WHERE id = 'dkt273_artifact_0'").get() as {
        item_id: string;
      }
    ).item_id;
    const original = db.sqlite.prepare.bind(db.sqlite);
    let statements = 0;
    const spy = vi.spyOn(db.sqlite, 'prepare').mockImplementation((query: string) => {
      const statement = original(query);
      return new Proxy(statement, {
        get(inner, method) {
          if (method === 'get' || method === 'all')
            return (...args: unknown[]) => {
              statements++;
              return Reflect.apply(inner[method], inner, args);
            };
          const value = Reflect.get(inner, method);
          return typeof value === 'function' ? value.bind(inner) : value;
        },
      }) as typeof statement;
    });
    try {
      pageTicketFacts(db, [reported]);
      const one = statements;
      statements = 0;
      const facts = pageTicketFacts(db, ids);
      expect(facts.size).toBe(500);
      expect(facts.get(reported)?.facts).toMatchObject({ pr_open: false, pr_merged: true });
      expect(statements).toBeLessThanOrEqual(one + 10);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps get_item, context, search and digest reads pure', async () => {
    const changes = () =>
      (h.server.runtime.db.sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();
    await h.call('get_item', { id: 'STR-1000', view: 'summary' });
    await h.call('get_context', { id: 'STR-1000', budget: 'small' });
    await h.call('search_items', { project: 'STR', limit: 50 });
    await h.call('get_digest', { project: 'STR' });
    expect(changes()).toBe(before);
  });

  it('uses the same bounded fact page for search_items workflow states', () => {
    let statements = 0;
    const db = h.server.runtime.db;
    const original = db.sqlite.prepare.bind(db.sqlite);
    const proxy = new Proxy(db.sqlite, {
      get(target, property) {
        if (property !== 'prepare') return Reflect.get(target, property);
        return (query: string) => {
          const statement = original(query);
          return new Proxy(statement, {
            get(inner, method) {
              if (method === 'get' || method === 'all')
                return (...args: unknown[]) => {
                  statements++;
                  return Reflect.apply(inner[method], inner, args);
                };
              const value = Reflect.get(inner, method);
              return typeof value === 'function' ? value.bind(inner) : value;
            },
          });
        };
      },
    });
    const spy = vi.spyOn(pageStates, 'primeParentOwnerPage');
    try {
      const results = h.server.runtime.services.search.searchItems(
        readContext({ ...db, sqlite: proxy }, OWNER_ACTOR, h.server.runtime.clock()),
        { project: 'STR', limit: 50, include_archived: false },
      );
      expect(results.items).toHaveLength(50);
      expect(spy).toHaveBeenCalledOnce();
      expect(statements).toBeLessThanOrEqual(160);
      const epicIds = new Set(
        results.items.filter((item) => item.type === 'Epic').map((item) => item.id),
      );
      expect(epicIds.size).toBeGreaterThanOrEqual(2);
      expect(
        results.items.some(
          (item) =>
            item.workflow_state?.substatus === 'shaped' && item.epic && epicIds.has(item.epic),
        ),
      ).toBe(true);
      for (const item of results.items) {
        const expected = evaluate(db, item.id, h.server.runtime.clock().toISOString(), {
          config: h.server.runtime.config,
        });
        expect(item.workflow_state?.next_owner).toBe(expected.next_owner);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('settles a partial exit without visiting its unrelated event history', () => {
    const sql = h.server.runtime.db.sqlite;
    const { reads: eventReads, proxy } = capturePreparedReads(sql);
    const db = { ...h.server.runtime.db, sqlite: proxy };
    const exit: StoredExit = {
      outcome: 'partial',
      left: [],
      via: 'finish',
      at: h.server.runtime.clock().toISOString(),
      seq: 0,
      ready_lines: true,
    };
    expect(settledOf(db, { id: 'dkt272_old_run', item_id: 'STR-3' }, exit)).toBeNull();
    const beforeVisited = visitedEventRows(eventReads);
    expect(beforeVisited).toBeLessThan(10_000);
    const plans = eventReads.flatMap(
      ({ query, args }) =>
        sql.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...args) as { detail: string }[],
    );
    expect(plans.filter((row) => /\bSCAN (?:items|events)\b/i.test(row.detail))).toEqual([]);
    expect(plans.some((row) => row.detail.includes('events_settle_accept'))).toBe(true);
    const addHistory = sql.prepare(
      `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id)
       VALUES (?, 'agent', 'STR', 'STR-3', 'item.updated', 'Unrelated history',
       '{"changed":{"effort":{"new":2}}}', ?)`,
    );
    sql.transaction(() => {
      for (let n = 0; n < 10_000; n++) addHistory.run(exit.at, `dkt272_more_${n}`);
    })();
    eventReads.length = 0;
    expect(settledOf(db, { id: 'dkt272_old_run', item_id: 'STR-3' }, exit)).toBeNull();
    const afterVisited = visitedEventRows(eventReads);
    if (process.env.DOCKET_READ_COST === '1')
      console.info(
        `DKT-272 exit settlement visited event rows: 90k ${beforeVisited}; 100k ${afterVisited}`,
      );
    expect(afterVisited).toBeLessThan(10_000);
    expect(afterVisited).toBeLessThanOrEqual(beforeVisited + 100);
    const insert = sql.prepare(
      `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id)
       VALUES (?, 'agent', 'STR', 'STR-3', 'item.updated', 'Acceptance changed',
       '{"changed":{"acceptance":{"new":"checked"}}}', ?)`,
    );
    insert.run(exit.at, 'dkt272_settles_acceptance');
    expect(settledOf(db, { id: 'dkt272_old_run', item_id: 'STR-3' }, exit)?.how).toBe('moved');
    const acceptanceSeq = (
      sql
        .prepare("SELECT seq FROM events WHERE mutation_id = 'dkt272_settles_acceptance'")
        .get() as { seq: number }
    ).seq;
    sql
      .prepare(
        `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id)
      VALUES (?, 'agent', 'STR', 'STR-3', 'link.added', 'Blocked by another ticket',
      '{"from":"STR-4"}', 'dkt272_settles_inbound_link')`,
      )
      .run(exit.at);
    expect(
      settledOf(db, { id: 'dkt272_old_run', item_id: 'STR-3' }, { ...exit, seq: acceptanceSeq })
        ?.how,
    ).toBe('linked');
  });

  it('fails closed if an event-reading view cannot be instrumented', () => {
    const sql = h.server.runtime.db.sqlite;
    sql.exec('CREATE TEMP VIEW dkt272_history_view AS SELECT * FROM main.events');
    const query = 'SELECT count(*) FROM dkt272_history_view WHERE item_id = ?';
    try {
      expect(() => visitedEventRows([{ query, args: ['STR-3'], method: 'get' }])).toThrow(
        `Could not instrument event-reading statement: ${query}`,
      );
    } finally {
      sql.exec('DROP VIEW dkt272_history_view');
    }
  });

  it('classifies every better-sqlite3 Statement method and property', () => {
    const statement = h.server.runtime.db.sqlite.prepare('SELECT 1');
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(statement)).sort()).toEqual(
      [...EXEC_METHODS, ...CHAIN_METHODS, 'constructor'].sort(),
    );
    expect(Object.keys(statement).sort()).toEqual(
      [...STATEMENT_PROPERTIES, ...BLOCKED_STATEMENT_PROPERTIES].sort(),
    );
  });

  it('keeps Statement.database inside the prepared-statement capture', () => {
    const { reads, proxy } = capturePreparedReads(h.server.runtime.db.sqlite);
    expect(() =>
      proxy
        .prepare('SELECT 1')
        .database.prepare('SELECT count(*) FROM events WHERE item_id = ?')
        .get('STR-3'),
    ).toThrow('Statement.database bypasses read-cost capture: SELECT 1');
    expect(() => Object.getOwnPropertyDescriptor(proxy.prepare('SELECT 1'), 'database')).toThrow(
      'Statement.database descriptor bypasses read-cost capture: SELECT 1',
    );
    expect(reads).toEqual([]);
  });

  it('rejects an event write introduced into a read path', () => {
    const query = 'UPDATE events SET summary = summary WHERE item_id = ?';
    expect(() => visitedEventRows([{ query, args: ['STR-3'], method: 'run' }])).toThrow(
      `Event-reading statement is not a SELECT: ${query}`,
    );
  });

  it('captures every prepared statement on Work, digest, search and context reads', () => {
    const { reads, proxy } = capturePreparedReads(h.server.runtime.db.sqlite);
    const r = readContext(
      { ...h.server.runtime.db, sqlite: proxy },
      OWNER_ACTOR,
      h.server.runtime.clock(),
    );
    h.server.runtime.services.views.work(r, { scope: 'STR', layout: 'list' });
    h.server.runtime.services.digest.get(r, { project: 'STR' });
    h.server.runtime.services.search.searchItems(r, {
      project: 'STR',
      limit: 50,
      include_archived: false,
    });
    h.server.runtime.services.context.getContext(r, { id: 'STR-3', budget: 'small' });
    expect(reads.length).toBeGreaterThan(0);
    expect(visitedEventRows(reads)).toBeGreaterThan(0);
  });
});
