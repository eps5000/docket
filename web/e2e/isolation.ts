import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const FIRST_PORT = 20000;
const PORT_COUNT = 40000;

export interface LocalIsolation {
  project: string;
  container: string;
  volume: string;
  port: number;
  kitPort: number;
  baseURL: string;
  worktreePath: string;
  startedAt: string;
  locks: string[];
  nonce: string;
}

function freeOnLoopback(port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return true;
    throw error;
  }
}

function lockOwner(lock: string): { nonce: string; pid: number } | null {
  try {
    const owner = JSON.parse(readFileSync(lock, 'utf8')) as { nonce?: unknown; pid?: unknown };
    return typeof owner.nonce === 'string' && Number.isInteger(owner.pid) && Number(owner.pid) > 0
      ? { nonce: owner.nonce, pid: Number(owner.pid) }
      : null;
  } catch {
    return null;
  }
}

function reclaimDeadLock(lock: string): boolean {
  const owner = lockOwner(lock);
  if (owner) {
    if (pidAlive(owner.pid)) return false;
  } else {
    try {
      if (Date.now() - statSync(lock).mtimeMs < 10 * 60_000) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
  }
  try {
    unlinkSync(lock);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
}

async function reservePort(seed: string, nonce: string, exclude?: number, exactPort?: number) {
  if (
    exactPort !== undefined &&
    (!Number.isInteger(exactPort) || exactPort < 1 || exactPort > 65535)
  )
    throw new Error('requested_port_invalid');
  const start = createHash('sha256').update(seed).digest().readUInt32BE(0) % PORT_COUNT;
  const count = exactPort === undefined ? PORT_COUNT : 1;
  for (let offset = 0; offset < count; offset++) {
    const port = exactPort ?? FIRST_PORT + ((start + offset) % PORT_COUNT);
    if (port === exclude) {
      if (exactPort !== undefined) throw new Error('requested_port_collision');
      continue;
    }
    const lock = join(tmpdir(), `docket-e2e-port-${port}.lock`);
    let fd: number;
    try {
      fd = openSync(lock, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        if (reclaimDeadLock(lock)) {
          offset--;
          continue;
        }
        if (exactPort !== undefined) throw new Error('requested_port_reserved');
        continue;
      }
      throw error;
    }
    try {
      writeFileSync(fd, JSON.stringify({ nonce, pid: process.pid }));
      closeSync(fd);
      if (await freeOnLoopback(port)) return { port, lock };
    } catch (error) {
      unlinkSync(lock);
      throw error;
    }
    unlinkSync(lock);
    if (exactPort !== undefined) throw new Error('requested_port_unavailable');
  }
  throw new Error('No free loopback port for local e2e');
}

/** Port locks serialize this harness across local processes until teardown. */
export async function createLocalIsolation(
  worktree: string,
  nonce: string = randomUUID(),
  options: { hostPort?: number; kitPort?: number } = {},
): Promise<LocalIsolation> {
  const worktreePath = resolve(worktree);
  const suffix = createHash('sha256')
    .update(`${worktreePath.toLowerCase()}\0${nonce}`)
    .digest('hex')
    .slice(0, 16);
  const project = `docket-e2e-${suffix}`;
  const primary = await reservePort(`${suffix}:docket`, nonce, undefined, options.hostPort);
  try {
    const kit = await reservePort(`${suffix}:kit`, nonce, primary.port, options.kitPort);
    return {
      project,
      container: project,
      volume: `${project}-data`,
      port: primary.port,
      kitPort: kit.port,
      baseURL: `http://127.0.0.1:${primary.port}`,
      worktreePath,
      startedAt: new Date().toISOString(),
      locks: [primary.lock, kit.lock],
      nonce,
    };
  } catch (error) {
    unlinkSync(primary.lock);
    throw error;
  }
}

/** Only remove locks that still contain this run's nonce. */
export function releaseLocalIsolation(isolation: Pick<LocalIsolation, 'locks' | 'nonce'>): void {
  for (const lock of isolation.locks) {
    try {
      if (lockOwner(lock)?.nonce === isolation.nonce) unlinkSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
