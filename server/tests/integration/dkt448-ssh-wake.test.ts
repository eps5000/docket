import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer } from './harness.js';

const exec = promisify(execFile);
const sealedContractRun = Boolean(
  process.env.DOCKET_EGRESS_LOG &&
  process.env.NODE_OPTIONS?.includes('/docker/no-egress/egress-audit.mjs'),
);

it.skipIf(sealedContractRun)(
  'SSH worker wakes a parked run against real Docket with its saved credential',
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'docket-ssh-wake-'));
    const name = `docket-ssh-wake-${randomUUID().slice(0, 8)}`;
    const image = `${name}:test`;
    const key = join(root, 'key');
    let container = false;
    let docket: ReturnType<typeof createTestServer> | undefined;
    let http: ReturnType<typeof serve> | undefined;
    let adapter: { close(): Promise<void> } | undefined;
    const active: Array<{ close(): Promise<void> }> = [];
    try {
      await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
      const publicKey = (await readFile(key + '.pub', 'utf8')).trim();
      await exec(
        'docker',
        ['build', '-q', '-t', image, resolve('..', 'tools/docket-chats/tests/fixtures/sshd')],
        { timeout: 180_000 },
      );
      try {
        await exec('docker', [
          'run',
          '-d',
          '--name',
          name,
          '--mount',
          `type=bind,source=${root},target=/workspace`,
          '--mount',
          `type=bind,source=${resolve('..')},target=/repo,readonly`,
          '-e',
          `AUTHORIZED_KEY=${publicKey}`,
          '-e',
          'GATEWAY_PORTS=no',
          '-p',
          '127.0.0.1::22',
          image,
        ]);
      } catch (error) {
        const detail = String((error as { stderr?: string }).stderr || '');
        if (detail.includes('invalid mount config') && detail.includes('/namespace/containers/')) {
          t.skip('Namespace devbox Docker cannot bind its temporary folder');
          return;
        }
        throw error;
      }
      container = true;
      const published = (await exec('docker', ['port', name, '22/tcp'])).stdout.trim();
      const sshPort = Number(published.match(/:(\d+)$/)?.[1]);
      expect(sshPort).toBeGreaterThan(0);
      const sshConfig = join(root, 'ssh-config');
      await writeFile(
        sshConfig,
        `Host docket-test\n  HostName 127.0.0.1\n  Port ${sshPort}\n  User root\n  IdentityFile ${key}\n  StrictHostKeyChecking no\n  UserKnownHostsFile ${join(root, 'known-hosts')}\n  BatchMode yes\n`,
      );
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          await exec('ssh', ['-F', sshConfig, '-T', 'docket-test', 'node', '--version'], {
            timeout: 2000,
          });
          break;
        } catch {
          if (attempt === 29) throw new Error('Disposable SSH machine did not start');
          await new Promise((done) => setTimeout(done, 200));
        }
      }

      const socket = createServer();
      socket.listen(0, '127.0.0.1');
      await once(socket, 'listening');
      const docketPort = (socket.address() as AddressInfo).port;
      await new Promise<void>((done) => socket.close(() => done()));
      docket = createTestServer({
        env: {
          DOCKET_ALLOWED_HOSTS: `127.0.0.1:${docketPort}`,
          DOCKET_TEXT_ONLY_CLIENTS: '',
          DOCKET_ENGINE_WRITES: 'build',
        },
        log: () => {},
      });
      insertProject(docket.runtime.db, 'RCP');
      insertItem(docket.runtime.db, { id: 'RCP-448', status: 'ready' });
      http = serve({ fetch: docket.app.fetch, hostname: '127.0.0.1', port: docketPort });
      const bridgePath = join(root, 'docket-mcp.cjs');
      await writeFile(bridgePath, mcpClientScript());
      const module = await import(
        pathToFileURL(resolve('..', 'tools/docket-chats/lib/workers/ssh.mjs')).href
      );
      const worker = module.createSshAdapter({
        sshConfigPath: sshConfig,
        home: root,
        bridgePath,
        baseUrl: `http://127.0.0.1:${docketPort}`,
      });
      adapter = worker;
      const machine = { config: { target: 'docket-test', work_dir: '/workspace/workers' } };
      const dispatch = { id: 'dp_real_wake', item_id: 'RCP-448', project_key: 'RCP' };
      const agentConfig = {
        name: 'fake',
        command: 'node',
        args: ['/repo/tools/docket-chats/tests/fake-agent.mjs'],
        env: { FAKE_ACP_CONNECT_MCP: '1', DOCKET_TOKEN: docket.runtime.secrets.agentToken() },
      };
      const cwd = '/workspace';
      const first = await worker.openBridge({ dispatch, machine });
      active.push(first);
      const agent = await worker.start({ agentConfig, cwd, dispatch, machine, onUpdate: () => {} });
      active.push(agent);
      await agent.newSession({ cwd, mcpServers: [first.mcpServer] });
      await first.ready();
      const claimed = await first.call('claim_lead', {
        id: 'RCP-448',
        agent_label: 'rcp-448-implementer',
        brief: 'SSH wake proof',
        orchestrator: { name: 'docket', dispatch_id: dispatch.id, session_id: first.sessionId },
      });
      expect(claimed.run_id).toMatch(/^run_/);
      await first.call('park_run', {
        run_id: claimed.run_id,
        reason: 'Waiting for review',
        waiting_on: { orchestrator: true },
      });
      await worker.teardown({ agent, dispatch, machine, reason: 'parked' });
      await first.close();
      expect(await first.hasCredential(claimed.run_id)).toBe(true);

      const wake = await worker.openBridge({ dispatch, machine });
      active.push(wake);
      const wakingAgent = await worker.start({
        agentConfig,
        cwd,
        dispatch,
        machine,
        onUpdate: () => {},
      });
      active.push(wakingAgent);
      await wakingAgent.newSession({ cwd, mcpServers: [wake.mcpServer] });
      await wake.ready();
      expect(wake.remoteProxyPort).toBe(first.remoteProxyPort);
      expect(await wake.call('heartbeat', { run_id: claimed.run_id })).toBeTruthy();
      await worker.teardown({ agent: wakingAgent, dispatch, machine, reason: 'ended' });
      await wake.close();
    } finally {
      for (const resource of active.reverse()) await resource.close().catch(() => {});
      await adapter?.close();
      if (http) {
        if ('closeAllConnections' in http) http.closeAllConnections();
        await new Promise<void>((done) => http!.close(() => done()));
      }
      await docket?.cleanup();
      if (container) {
        if (process.getuid)
          await exec('docker', [
            'exec',
            name,
            'chown',
            '-R',
            `${process.getuid()}:${process.getgid?.()}`,
            '/workspace',
          ]).catch(() => {});
        await exec('docker', ['rm', '-f', name], { timeout: 20_000 }).catch(() => {});
      }
      await exec('docker', ['image', 'rm', image], { timeout: 20_000 }).catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  },
  120_000,
);
