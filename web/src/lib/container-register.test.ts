import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { startDisposable } from '../../e2e/container-register';

it('mints a new request for a local setup retry in the same Docket run', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'dkt358-rerun-'));
  const source = await import(
    fileURLToPath(
      new URL('../../../tools/docket-sync/sources/resource-register.mjs', import.meta.url),
    )
  );
  const keys: string[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  const id = 'a'.repeat(64);
  let createdKey: string | null = null;
  let builds = 0;
  const observation = (key: string) => ({
    Id: id,
    Name: '/docket-e2e',
    Created: '2026-12-09T18:00:00Z',
    Config: {
      Image: 'docket:e2e',
      Env: ['DOCKET_SEED=sample'],
      Labels: {
        [source.E2E_REQUEST_LABEL]: key,
        'com.docker.compose.project': 'docket-e2e',
        'com.docker.compose.service': 'docket',
      },
    },
    Mounts: [{ Name: 'docket-e2e-data', Destination: '/data' }],
    State: { Status: 'created' },
  });
  const host = {
    hostId: 'local',
    containerName: 'docket-e2e',
    project: 'docket-e2e',
    imageName: 'docket:e2e',
    volumeName: 'docket-e2e-data',
    protectedContainer: () => false,
    isAuthorized: async () => true,
    engine: async () => 'eng_12345678',
    inspectContainer: async (key: string) => (createdKey === key ? observation(key) : null),
    async createContainer(key: string) {
      builds++;
      if (builds === 1)
        throw Object.assign(new Error('docker_unavailable'), {
          diagnostic: 'build_failed',
          outputTail: 'failed to solve: missing build input',
        });
      createdKey = key;
    },
    startContainer: async () => {},
  };
  const docket = {
    async intent(intent: { request_key: string }) {
      keys.push(intent.request_key);
      const row = {
        id: `rrg_12345678_${keys.length}`,
        request_key: intent.request_key,
        item_id: 'DKT-358',
        run_id: 'run_12345678',
        kind: 'container',
        host_id: 'local',
        state: 'pending',
        custody: 'declared',
      };
      rows.set(intent.request_key, row);
      return { resource: row, created: true };
    },
    async hostOutcome(_id: string, body: { request_key: string; outcome: string }) {
      const row = rows.get(body.request_key);
      if (row) row.state = body.outcome;
      return row;
    },
    async hostReceipt(_id: string, body: { request_key: string; identity: unknown }) {
      const row = rows.get(body.request_key);
      if (row) Object.assign(row, { state: 'active', custody: 'exact', identity: body.identity });
      return row;
    },
  };
  const names = [
    'DOCKET_E2E_ITEM_ID',
    'DOCKET_E2E_RUN_ID',
    'DOCKET_E2E_REGISTER_HOME',
    'DOCKET_E2E_REGISTER_REQUEST',
    'DOCKET_E2E_REGISTER_CONTAINER_ID',
    'DOCKET_E2E_REGISTER_RESOURCE_ID',
    'DOCKET_E2E_REGISTER_EXACT',
  ] as const;
  const previous = names.map((name) => process.env[name]);
  try {
    process.env.DOCKET_E2E_ITEM_ID = 'DKT-358';
    process.env.DOCKET_E2E_RUN_ID = 'run_12345678';
    process.env.DOCKET_E2E_REGISTER_HOME = folder;
    const provided = { source, host, docket } as unknown as NonNullable<
      Parameters<typeof startDisposable>[0]
    >;
    await expect(startDisposable(provided)).rejects.toMatchObject({ diagnostic: 'build_failed' });
    expect(keys).toHaveLength(1);
    const firstKey = keys[0];
    if (!firstKey) throw new Error('missing first request key');
    expect((await new source.RequestLedger(folder).read(firstKey))?.phase).toBe('no_container');
    expect(rows.get(firstKey)?.state).toBe('failed');

    await startDisposable(provided);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(firstKey);
    expect(process.env.DOCKET_E2E_REGISTER_REQUEST).toBe(keys[1]);
    expect(process.env.DOCKET_E2E_REGISTER_EXACT).toBe('1');
    expect(builds).toBe(2);
  } finally {
    names.forEach((name, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
    rmSync(folder, { recursive: true, force: true });
  }
});
