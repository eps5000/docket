import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BOX_INSTANCE, boxName } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SecretStore, loadConfig } from '../../src/config.js';
import { readContext } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { restoreBackup } from '../../src/jobs/backup.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

// DKT-750: two Docket instances made from one copied database (docket-dev restored from
// production's backup) never act on each other's boxes. Fake provider only.
const capability = 'host_test_capability_1234567890123456';
const env = { DOCKET_HOST_RECEIPT_KEY: capability };
let tmp: ReturnType<typeof tempDir>;
let servers: TestServer[] = [];
let sequence = 0;

beforeEach(() => {
  tmp = tempDir('dkt750-');
  servers = [];
});
afterEach(async () => {
  for (const one of servers) await one.cleanup();
  tmp.cleanup();
});

function start(name: string) {
  const dataDir = join(tmp.dir, name);
  mkdirSync(dataDir, { recursive: true });
  const server = createTestServer({ env, dataDir });
  server.clock.current = new Date('2026-12-15T11:00:00.000Z');
  servers.push(server);
  return server;
}
async function stop(server: TestServer) {
  servers = servers.filter((one) => one !== server);
  await server.cleanup();
}
async function call(server: TestServer, path: string, body?: Record<string, unknown>) {
  const response = await server.request(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'x-docket-host-capability': capability,
      'x-docket-runner-boxes': 'yes',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify({ idempotency_key: `k-${++sequence}`, ...body }) } : {}),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
const instanceOf = async (server: TestServer) =>
  (await call(server, '/agent/boxes/machines')).body.instance as string;
const sql = (server: TestServer) => server.runtime.db.sqlite;
function queued(server: TestServer, id: string, item: string) {
  insertItem(server.runtime.db, { id: item, status: 'ready' });
  sql(server)
    .prepare(
      "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES (?,'RCP',?,'implementer','wm_box','codex','queued','Ready','docket',?)",
    )
    .run(id, item, server.clock.now().toISOString());
}
const boxRow = (server: TestServer, id: string) =>
  sql(server)
    .prepare('SELECT box_name, box_state, box_finding FROM dispatches WHERE id = ?')
    .get(id) as { box_name: string; box_state: string; box_finding: string | null };

/** Production with a box of an ended dispatch, then its backup. */
async function production() {
  const prod = start('production');
  insertProject(prod.runtime.db, 'RCP');
  sql(prod).prepare("UPDATE worker_settings SET started_by = 'docket'").run();
  sql(prod)
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,hourly_price_usd,weekly_cap_usd) VALUES ('wm_box','Box','box',?,3,0,0.24,20)",
    )
    .run(
      JSON.stringify({
        provider: 'fake',
        create: ['fake'],
        reach: ['fake'],
        list: ['fake'],
        delete: ['fake'],
      }),
    );
  queued(prod, 'dp_box', 'RCP-1');
  expect((await call(prod, '/agent/dispatches/dp_box/claim', { runner_id: 'runner' })).status).toBe(
    200,
  );
  sql(prod)
    .prepare("UPDATE dispatches SET state = 'ended', box_state = 'created' WHERE id = 'dp_box'")
    .run();
  const archive = (
    await prod.runtime.services.backup.runNow(
      readContext(prod.runtime.db, OWNER_ACTOR, prod.clock.now()),
    )
  ).archive_path;
  return { prod, archive, instance: await instanceOf(prod) };
}
/** docket-dev: production's backup restored into a volume of its own. */
async function devFrom(archive: string) {
  await restoreBackup({ config: loadConfig({}, { dataDir: join(tmp.dir, 'dev') }), file: archive });
  return start('dev');
}

describe('two Docket instances from one copied database (DKT-750)', () => {
  it('each has its own instance id, and a box name carries it from the claim on', async () => {
    const { prod, archive, instance } = await production();
    const dev = await devFrom(archive);
    const devInstance = await instanceOf(dev);
    expect(BOX_INSTANCE.test(instance)).toBe(true);
    expect(BOX_INSTANCE.test(devInstance)).toBe(true);
    expect(devInstance).not.toBe(instance);
    expect(boxRow(prod, 'dp_box').box_name).toBe(boxName('dp_box', instance));
    // The copy keeps production's row as it was, with production's name.
    expect(boxRow(dev, 'dp_box').box_name).toBe(boxName('dp_box', instance));
    queued(dev, 'dp_dev', 'RCP-2');
    expect((await call(dev, '/agent/dispatches/dp_dev/claim', { runner_id: 'dev' })).status).toBe(
      200,
    );
    expect(boxRow(dev, 'dp_dev').box_name).toBe(boxName('dp_dev', devInstance));
  });

  it("never tells, deletes or records a finding for the other instance's box", async () => {
    const { prod, archive, instance } = await production();
    const dev = await devFrom(archive);
    const theirs = boxName('dp_box', instance);
    const ours = boxName('dp_box', await instanceOf(dev));
    const look = async (server: TestServer, name: string) =>
      (
        (await call(server, '/agent/boxes/lookup', { runner_id: 'runner', names: [name] })).body
          .boxes as { known: boolean }[]
      )[0];
    expect(await look(prod, theirs)).toMatchObject({ known: true });
    expect(await look(dev, theirs)).toMatchObject({ known: false });
    expect(await look(prod, ours)).toMatchObject({ known: false });
    const report = { dispatch_id: 'dp_box', box_name: theirs, provider: 'fake' };
    expect((await call(dev, '/agent/boxes/deleted', report)).status).toBe(403);
    expect(
      (await call(dev, '/agent/boxes/findings', { ...report, finding: 'work_unreadable' })).status,
    ).toBe(403);
    expect(boxRow(dev, 'dp_box')).toMatchObject({ box_state: 'created', box_finding: null });
    // An older name, without an instance, is nobody's.
    expect(await look(prod, 'docket-dp--box')).toMatchObject({ known: false });
    expect(
      (await call(prod, '/agent/boxes/deleted', { ...report, box_name: 'docket-dp--box' })).status,
    ).toBe(403);
    expect(boxRow(prod, 'dp_box')).toMatchObject({ box_state: 'created' });
    // The provider's 63 characters hold for every name the routes take.
    const long = { runner_id: 'runner', names: [`docket-${'a'.repeat(57)}`] };
    expect((await call(prod, '/agent/boxes/lookup', long)).status).toBe(400);
  });

  it('keeps its id when it restores its own backup, so it still owns its boxes', async () => {
    const { prod, archive, instance } = await production();
    await stop(prod);
    const config = loadConfig({}, { dataDir: join(tmp.dir, 'production') });
    await restoreBackup({ config, file: archive });
    expect(new SecretStore(config).instanceId()).toBe(instance);
    const again = start('production');
    expect(await instanceOf(again)).toBe(instance);
    const name = boxName('dp_box', instance);
    expect(
      (
        (await call(again, '/agent/boxes/lookup', { runner_id: 'runner', names: [name] })).body
          .boxes as unknown[]
      )[0],
    ).toMatchObject({ known: true, ended: true });
  });
});
