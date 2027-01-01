import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

// Load the same TS sources as the server integration suite without requiring a build.
export async function docket(t, config) {
  const { createServer } = await import(createRequire(resolve('web/package.json')).resolve('vite'));
  const vite = await createServer({
    root: resolve('server'),
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    resolve: { alias: { '@docket/shared': resolve('shared/src/index.ts') } },
  });
  t.after(() => vite.close());
  const { createTestServer } = await vite.ssrLoadModule('/tests/integration/harness.ts');
  const { insertItem, insertProject } = await vite.ssrLoadModule('/tests/helpers.ts');
  const { runDispatcherPass } = await vite.ssrLoadModule('/src/domain/dispatcher.ts');
  const { cloudMoney } = await vite.ssrLoadModule('/src/domain/worker-cost.ts');
  const { OWNER_ACTOR } = await vite.ssrLoadModule('/src/domain/write.ts');
  const hostCapability = 'test_host_capability_1234567890123456';
  const server = createTestServer({
    dispatcher: false,
    log: () => {},
    env: { DOCKET_HOST_RECEIPT_KEY: hostCapability, DOCKET_ENGINE_WRITES: 'build' },
  });
  t.after(() => server.cleanup());
  const { db, write } = server.runtime;
  const sql = (q) => db.sqlite.prepare(q);
  const now = server.clock.now().toISOString();
  for (const project of ['DKT', 'GF', 'ALT']) {
    insertProject(db, project);
    sql(
      "INSERT INTO project_git(project_key,github_repo,branch_rule,created_at,updated_at) VALUES (?, 'eps5000/docket','warn','','')",
    ).run(project);
    const epic = project + '-1';
    insertItem(db, { id: epic, status: 'progress' });
    sql("UPDATE items SET type='Epic',producer='producer' WHERE id=?").run(epic);
    sql(
      "INSERT INTO runs(id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES (?,?,'codex','producer',1,'open',?,'session',?,?)",
    ).run('run_' + project, epic, now, now, now);
  }
  sql(
    `UPDATE worker_settings SET started_by='docket',role_agents_json='{"implementer":"fake"}'`,
  ).run();
  sql(
    `INSERT INTO worker_machines(id,name,kind,config_json,slots,sort,state,hourly_price_usd,weekly_cap_usd) VALUES ('wm_box','Daytona','box',?,1,0,'ready',0.25,100),('wm_pc','PC','local','{}',1,1,'not_working',NULL,NULL)`,
  ).run(JSON.stringify(config));
  return {
    advance: () => server.clock.advance(60000),
    cancel: (id) =>
      write.run({ actor: OWNER_ACTOR, operation: 'items.setStatus', args: { id } }, (w) =>
        server.runtime.services.items.setStatus(w, {
          id,
          status: 'canceled',
          reason: 'Fixture checkout complete',
        }),
      ),
    options: {
      hostCapability,
      baseUrl: 'http://127.0.0.1:7420',
      fetchImpl: (url, init) => server.app.request(url, init),
      clock: { now: () => server.clock.now().getTime() },
    },
    settings(project, value) {
      sql(
        "INSERT INTO box_project_settings VALUES (?,'wm_box',?,?,1) ON CONFLICT(id) DO UPDATE SET settings_json=excluded.settings_json, version=version+1",
      ).run('wm_box_' + project, project, JSON.stringify(value));
    },
    place(id) {
      insertItem(db, { id });
      sql('UPDATE items SET epic_id=? WHERE id=?').run(id.split('-')[0] + '-1', id);
      const result = runDispatcherPass(write, server.runtime.config);
      assert.equal(
        cloudMoney(db, server.clock.now().toISOString()).machines.find((m) => m.id === 'wm_box')
          .expected,
        1,
      );
      return result.waits;
    },
    row: (id) =>
      sql('SELECT id,machine_id,state,reason,end_reason FROM dispatches WHERE item_id=?').get(id),
  };
}
