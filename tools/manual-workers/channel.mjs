import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createGateway } from '../docket-chats/lib/workers/gateway.mjs';

function upstreamFor(target = 'production') {
  if (target === 'production') return 'http://127.0.0.1:7420';
  if (target === 'dev') return 'http://127.0.0.1:7421';
  throw Error('Choose production or dev');
}

export async function runChannel({ box, worker, ssh, baseUrl, launch = spawn, signal }) {
  if (!box || !/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(box) || !worker || !/^[\w-]{1,96}$/.test(worker))
    throw Error('Usage: node channel.mjs <box> <unique-worker-id> [production|dev]');

  const gateway = createGateway({ baseUrl });
  const {
    address: { port },
    key,
  } = await gateway.open({ dispatchId: 'dp_' + worker });
  const child = launch(
    ssh,
    [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ServerAliveCountMax=3',
      '-R',
      `127.0.0.1:${port}:127.0.0.1:${port}`,
      box + '.devbox.namespace',
      'node /workspaces/_producer/receive-channel.cjs',
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );

  // The SSH session owns the key lifetime. Keep stdin open until the operator stops it.
  const stop = () => {
    void gateway.close();
    child.stdin.end();
  };
  signal.addEventListener('abort', stop, { once: true });
  child.stdin.on('error', stop);
  try {
    const closed = once(child, 'close');
    child.stdin.write(JSON.stringify({ worker, port, key }) + '\n');
    const [code] = await closed;
    return code ?? 1;
  } finally {
    signal.removeEventListener('abort', stop);
    await gateway.close();
  }
}

export function runCli(argv, { signal, ssh }, open = runChannel) {
  const [box, worker, target, ...extra] = argv;
  if (extra.length) throw Error('Choose exactly one upstream');
  return open({ box, worker, signal, ssh, baseUrl: upstreamFor(target) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  process.exitCode = await runCli(process.argv.slice(2), {
    signal: controller.signal,
    ssh: process.env.SSH || join(process.env.SYSTEMROOT, 'System32/OpenSSH/ssh.exe'),
  });
}
