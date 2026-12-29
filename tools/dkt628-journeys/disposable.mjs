// No external target option. The live driver owns a new container for each attempt.
import { createInterface } from 'node:readline';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
export function recipe(port) {
  assert(
    Number.isInteger(port) &&
      port >= 1024 &&
      port <= 65535 &&
      ![7420, 7421, 7431, 7433, 7434, 7436].includes(port),
    'Need a newly allocated, unreserved port',
  );
  const name = 'docket-proof628-' + randomUUID();
  // Docker allocates a new anonymous volume. --rm removes it with this container.
  return {
    name,
    args: [
      'run',
      '--detach',
      '--rm',
      '--name',
      name,
      '--volume',
      '/data',
      '--publish',
      `127.0.0.1:${port}:${port}`,
      '--env',
      `DOCKET_PORT=${port}`,
      '--env',
      `DOCKET_ALLOWED_HOSTS=127.0.0.1:${port},localhost:${port}`,
      '--env',
      'DOCKET_PROTECTED_MODE=off',
      '--env',
      'DOCKET_ENGINE_WRITES=planning,build,release',
      '--health-interval=2s',
      '--health-retries=30',
      name,
    ],
  };
}

export async function withSeededInstance(port, drive, record) {
  const { name, args } = recipe(port);
  const start = Date.now();
  const recordAt = record;
  record = (event) => recordAt({ at: new Date().toISOString(), ...event });
  const endpoint = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
  assert(
    !process.env.DOCKER_HOST && /^(unix|npipe):/.test(endpoint),
    'Require local Docker on the provisioned host',
  );
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  record({ name, port, sha, start: new Date(start).toISOString() });
  docker('tag', process.env.JOURNEY_IMAGE ?? 'j628r2-267ace1', name);
  try {
    const id = docker(...args);
    assert.match(id, /^[a-f0-9]{64}$/);
    try {
      const inspect = () => JSON.parse(docker('inspect', id))[0];
      const initial = inspect();
      assert.equal(initial.Name, '/' + name);
      assert.equal(initial.Mounts.length, 1);
      const [mount] = initial.Mounts;
      assert.equal(mount.Type, 'volume');
      assert.equal(mount.Destination, '/data');
      assert.deepEqual(initial.NetworkSettings.Ports[port + '/tcp'], [
        { HostIp: '127.0.0.1', HostPort: String(port) },
      ]);
      record({ id, volume: mount.Name });
      if (initial.State.Health.Status === 'starting') {
        // Wait for a Docker event, never probe a candidate port.
        const events = spawn(
          'docker',
          [
            'events',
            '--since',
            initial.Created,
            '--filter',
            'container=' + id,
            '--filter',
            'event=health_status: healthy',
            '--until',
            new Date(Date.now() + 90000).toISOString(),
          ],
          { timeout: 95000, stdio: ['ignore', 'pipe', 'inherit'] },
        );
        try {
          for await (const line of createInterface({ input: events.stdout })) {
            if (line.includes('health_status: healthy')) break;
          }
        } finally {
          events.kill();
        }
      }
      assert.equal(inspect().State.Health.Status, 'healthy');
      record({ healthyMs: Date.now() - start });
      const token = docker('exec', id, 'docket', 'agent-token');
      assert(token);
      const approvals = (epic) => {
        assert.match(epic, /^JNY-\d+$/);
        const rows = JSON.parse(
          docker(
            'exec',
            id,
            'node',
            '--disable-warning=ExperimentalWarning',
            '-e',
            `
          const db=new (require('node:sqlite').DatabaseSync)('/data/docket.db',{readOnly:true});
          const rows=db.prepare('SELECT id,kind,approved_at,invalidated_at,decision_id FROM planning_approvals WHERE epic_id=? ORDER BY id').all(process.argv[1]);
          console.log(JSON.stringify(rows));db.close();`,
            epic,
          ),
        );
        record({ step: 'approval rows', epic, rows });
        return rows;
      };
      const sql = (query, ...params) =>
        JSON.parse(
          docker(
            'exec',
            id,
            'node',
            '-e',
            `const db=new(require('node:sqlite').DatabaseSync)('/data/docket.db'); console.log(JSON.stringify(db.prepare(process.argv[1]).all(...process.argv.slice(2))));db.close()`,
            query,
            ...params,
          ),
        );
      await seed(
        'http://127.0.0.1:' + port,
        token,
        (io) => drive({ ...io, approvals, sql }),
        record,
      );
    } finally {
      docker('stop', id);
    }
  } catch (error) {
    record({ failure: error.message });
    throw error;
  } finally {
    docker('image', 'rm', name);
  }
}

async function seed(url, token, drive, record) {
  const store = mkdtempSync(join(tmpdir(), 'journeys628-'));
  const clients = new Map();
  const streams = new AbortController();
  try {
    const bridge = createRequire(import.meta.url)('/workspaces/_producer/docket-mcp-bridge.cjs');
    async function call(role, tool, args) {
      assert(/^[a-z][a-z0-9-]*$/.test(role));
      if (!clients.has(role))
        clients.set(
          role,
          await bridge({ url, token, store: join(store, role), clientName: 'fixture-628-' + role }),
        );
      const result = await clients.get(role).call(tool, args);
      const data = result.structuredContent ?? result;
      record({ role, tool, args, data });
      if (result.isError || data.code) throw Error(JSON.stringify(data));
      return data;
    }
    const boot = await fetch(url + '/api/bootstrap', { redirect: 'error' });
    assert(boot.ok, 'bootstrap ' + boot.status);
    const cookies = boot.headers.getSetCookie().map((c) => c.split(';')[0]);
    const key = boot.headers.get('x-docket-csrf-cookie') ?? 'docket_csrf';
    const csrf = cookies.find((c) => c.startsWith(key + '='))?.slice(key.length + 1);
    assert(csrf, 'missing disposable CSRF cookie');
    async function api(method, path, body) {
      assert(path.startsWith('/api/'));
      const headers =
        path === '/api/sync/github'
          ? {}
          : { origin: url, cookie: cookies.join('; '), 'x-docket-csrf': csrf };
      const res = await fetch(url + path, {
        method,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json();
      record({ method, path, body, status: res.status, data });
      if (!res.ok || data.code) throw Error(JSON.stringify(data));
      return data;
    }
    await api('POST', '/api/projects', { key: 'JNY', name: 'Seeded journeys' });
    async function coordinatorSession(role) {
      const { session_id } = await call(role, 'whoami', {});
      assert(session_id);
      const response = await fetch(url + '/mcp', {
        headers: { accept: 'text/event-stream', 'mcp-session-id': session_id },
        signal: streams.signal,
        redirect: 'error',
      });
      assert(response.ok, 'coordinator event stream ' + response.status);
      return session_id;
    }
    async function disconnect(role) {
      const c = clients.get(role);
      await c.close();
      clients.delete(role);
      record({ step: 'disconnected ' + role });
    }
    await drive({ api, call, record, url, disconnect, coordinatorSession });
  } finally {
    try {
      streams.abort();
      await Promise.all(
        [...clients.values()].map(async (c) => {
          await c.close();
        }),
      );
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  }
}
