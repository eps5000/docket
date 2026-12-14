import { afterEach, expect, it } from 'vitest';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { epicHeadlines, listHeadline } from '../../src/domain/epic-headline-read.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { createTestServer, type TestServer } from './harness.js';

let server: TestServer | undefined;
afterEach(async () => {
  await server?.cleanup();
  server = undefined;
});

function start() {
  server = createTestServer();
  loadSampleSeed(server.runtime.db, {
    now: server.clock.now(),
    docsDir: server.runtime.config.paths.docs,
  });
  const { sqlite } = server.runtime.db;
  return {
    sqlite,
    read: { db: server.runtime.db, actor: OWNER_ACTOR, now: server.clock.now().toISOString() },
  };
}

const board = (scope: string) =>
  ({
    scope,
    layout: 'board',
    level: 'epics',
    filter_target: 'epics',
    quick: 'active',
  }) as const;

/** DKT-670: the epic headlines used to read every ticket on the page in full again. */
it.each(['all', 'RCP'])('Work reads each ticket in full once, in scope %s', (scope) => {
  const { sqlite, read } = start();
  const seen = new Map<string, number>();
  const prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = ((query: string) => {
    const statement = prepare(query);
    if (!/^\s*SELECT (i\.)?\*\s+FROM items\b/.test(query)) return statement;
    const all = statement.all.bind(statement);
    statement.all = (...args: unknown[]) => {
      const rows = all(...args);
      for (const { id, epic_id } of rows as { id: string; epic_id?: string | null }[])
        if (epic_id) seen.set(id, (seen.get(id) ?? 0) + 1);
      return rows;
    };
    return statement;
  }) as typeof sqlite.prepare;
  const work = server!.runtime.services.views.work(read, board(scope));
  sqlite.prepare = prepare;

  expect(work.epics.filter((epic) => epic.headline).length).toBeGreaterThan(1);
  // Epics outside the page that hold one on it still bring their own tickets.
  const onPage = new Set(work.epics.map((epic) => epic.id));
  const epicOf = new Map(
    (
      sqlite.prepare('SELECT id, epic_id FROM items').all() as {
        id: string;
        epic_id: string | null;
      }[]
    ).map((row) => [row.id, row.epic_id]),
  );
  const tickets = [...seen].filter(([id]) => onPage.has(epicOf.get(id) ?? ''));
  expect(tickets.length).toBeGreaterThan(10);
  expect(tickets.filter(([, reads]) => reads > 1)).toEqual([]);
});

it.each(['all', 'RCP'])('gives Work the same headlines as the epic page, in scope %s', (scope) => {
  const { sqlite, read } = start();
  const epic = sqlite
    .prepare(
      `SELECT epic_id AS id FROM items WHERE epic_id IS NOT NULL AND project_key = 'RCP'
       AND status NOT IN ('done', 'canceled') GROUP BY epic_id ORDER BY count(*) DESC LIMIT 1`,
    )
    .get() as { id: string };
  const children = sqlite
    .prepare("SELECT id FROM items WHERE epic_id = ? AND type <> 'Release' ORDER BY id")
    .all(epic.id) as { id: string }[];
  expect(children.length).toBeGreaterThan(2);
  // What Work's own child list leaves out, and what its Release counts skip.
  sqlite.prepare("UPDATE items SET status = 'canceled' WHERE id = ?").run(children[0]!.id);
  sqlite
    .prepare("UPDATE items SET archived_at = ?, status = 'ready' WHERE id = ?")
    .run(read.now, children[1]!.id);
  sqlite.prepare("UPDATE items SET type = 'Bug' WHERE id = ?").run(children[2]!.id);

  const work = server!.runtime.services.views.work(read, board(scope));
  const ids = work.epics.map((row) => row.id);
  const page = epicHeadlines(read, ids, { config: server!.runtime.config });
  expect(ids).toContain(epic.id);
  expect(new Map(work.epics.map((row) => [row.id, row.headline]))).toEqual(
    new Map(ids.map((id) => [id, listHeadline(page.get(id)!)])),
  );
});
