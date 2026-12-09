import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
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

async function reservePort(seed: string, nonce: string, exclude?: number) {
  const start = createHash('sha256').update(seed).digest().readUInt32BE(0) % PORT_COUNT;
  for (let offset = 0; offset < PORT_COUNT; offset++) {
    const port = FIRST_PORT + ((start + offset) % PORT_COUNT);
    if (port === exclude) continue;
    const lock = join(tmpdir(), `docket-e2e-port-${port}.lock`);
    let fd: number;
    try {
      fd = openSync(lock, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    try {
      writeFileSync(fd, nonce);
      closeSync(fd);
      if (await freeOnLoopback(port)) return { port, lock };
    } catch (error) {
      unlinkSync(lock);
      throw error;
    }
    unlinkSync(lock);
  }
  throw new Error('No free loopback port for local e2e');
}

/** Port locks serialize this harness across local processes until teardown. */
export async function createLocalIsolation(
  worktree: string,
  nonce: string = randomUUID(),
): Promise<LocalIsolation> {
  const worktreePath = resolve(worktree);
  const suffix = createHash('sha256')
    .update(`${worktreePath.toLowerCase()}\0${nonce}`)
    .digest('hex')
    .slice(0, 16);
  const project = `docket-e2e-${suffix}`;
  const primary = await reservePort(`${suffix}:docket`, nonce);
  try {
    const kit = await reservePort(`${suffix}:kit`, nonce, primary.port);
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
      if (readFileSync(lock, 'utf8') === isolation.nonce) unlinkSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
