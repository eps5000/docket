/**
 * The collector's local files: state written atomically, a small log with no
 * content and no secrets, and the one-instance lock, which also carries the
 * graceful `stop`. State lives outside the repository.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  readdirSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const STATE_VERSION = 1;
const LOG_LIMIT = 256 * 1024;
const INSTANCE_FILE = 'instance.json';

export function defaultHome(env = process.env, platform = process.platform) {
  if (env.DOCKET_SYNC_HOME) return env.DOCKET_SYNC_HOME;
  if (platform === 'win32' && env.LOCALAPPDATA) return join(env.LOCALAPPDATA, 'docket-sync');
  return join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'docket-sync');
}

export const emptyState = () => ({ version: STATE_VERSION, sources: {} });

/** What the runner keeps for one source. `state` is the source's own and opaque here. */
export const emptySource = () => ({
  state: {},
  next_at: 0,
  failures: 0,
  last_attempt_at: null,
  last_success_at: null,
  last_error: null,
  records_sent: 0,
});

// Every reader cursor is reconstructed from a closed set of numeric and
// opaque fields. The other sources own their state independently.
const digest = (s) => createHash('sha256').update(s).digest('hex');
const opaque = (s, n = 64) => typeof s === 'string' && s.length === n && /^[0-9a-f]+$/.test(s);
const number = (v) => Number.isSafeInteger(v) && v >= 0;
const hashes = (v) => (Array.isArray(v) ? v.filter((key) => opaque(key, 16)) : undefined);
function proof(p) {
  if (!p || !opaque(p.anchor) || !opaque(p.seal) || !number(p.size) || !/^\d+$/.test(p.inode))
    return;
  return {
    inode: String(p.inode),
    size: p.size,
    anchor: p.anchor,
    seal: p.seal,
    placed: hashes(p.placed),
  };
}
function cursor(entry) {
  if (!isMap(entry) || !number(entry.o) || !/^\d+$/.test(entry.i)) return;
  const out = { o: entry.o, i: String(entry.i) };
  for (const field of ['s', 'x', 'replayUntil', 'split', 'history', 'skipHistory'])
    if (number(entry[field])) out[field] = entry[field];
  if (opaque(entry.stableId) && opaque(entry.stamp)) {
    out.stableId = entry.stableId;
    out.stamp = entry.stamp;
  } else if (opaque(entry.fileId) && opaque(entry.stamp)) {
    out.fileId = entry.fileId;
    out.stamp = entry.stamp;
  }
  if (opaque(entry.boundary)) out.boundary = entry.boundary;
  if (entry.attempts === 1) out.attempts = 1;
  if (entry.ambiguous === true) out.ambiguous = true;
  if (entry.needsBytes === true) out.needsBytes = true;
  if (typeof entry.sid === 'string') out.code = digest(entry.sid);
  else if (opaque(entry.code)) out.code = entry.code;
  if (entry.pathVersion === 4) {
    out.pathVersion = 4;
    if (opaque(entry.workspaceCode)) out.workspaceCode = entry.workspaceCode;
  }
  out.u = hashes(entry.u);
  if (typeof entry.revision === 'string' && /^[0-9.]+:[0-9.]+$/.test(entry.revision))
    out.revision = entry.revision;
  out.proof = proof(entry.proof);
  const pin = entry.pin;
  if (pin && number(pin.at) && number(pin.observedSize) && proof(pin.proof))
    out.pin = { at: pin.at, observedSize: pin.observedSize, proof: proof(pin.proof) };
  const r = entry.receipt;
  if (
    r &&
    opaque(r.source, 16) &&
    opaque(r.interpretation) &&
    opaque(r.generation) &&
    number(r.offset) &&
    r.inode === out.i &&
    (r.anchor === null || opaque(r.anchor)) &&
    isMap(r.members) &&
    Object.entries(r.members).every(
      ([key, row]) =>
        opaque(key, 96) && Array.isArray(row) && row.length === 7 && row.every(number),
    )
  ) {
    out.receipt = {
      source: r.source,
      interpretation: r.interpretation,
      inode: r.inode,
      offset: r.offset,
      anchor: r.anchor,
      members: r.members,
      due: Array.isArray(r.due)
        ? r.due.filter((key) => opaque(key, 96) && Object.hasOwn(r.members, key))
        : [],
      generation: r.generation,
      misses: number(r.misses) ? Math.min(r.misses, 2) : 0,
    };
  }
  return out;
}
function usageState(state, includeRetry = true) {
  const out = {};
  // A new source can have just the runner's inventory attempt. Any other
  // readable checkpoint must retain evidence of work even if its schema broke.
  if (isMap(state) && Object.keys(state).some((key) => key !== 'inventory')) {
    out.v = 1;
    out.files = {};
    // Only one pre-read checkpoint, subject to the same privacy allowlist.
    if (includeRetry && isMap(state.retry)) out.retry = usageState(state.retry, false);
    const f = state.forward;
    const replay = hashes(f?.replay) ?? [];
    const cold = hashes(f?.cold);
    const identities = isMap(f?.identities)
      ? Object.fromEntries(
          Object.entries(f.identities).filter(([id, value]) => opaque(id, 16) && opaque(value)),
        )
      : undefined;
    let damaged =
      state.v !== 1 ||
      !isMap(state.files) ||
      (f?.replay !== undefined && (!Array.isArray(f.replay) || replay.length !== f.replay.length));
    for (const [id, value] of Object.entries(isMap(state.files) ? state.files : {})) {
      if (!opaque(id, 16)) {
        damaged = true;
        continue;
      }
      const clean = cursor(value);
      if (clean) out.files[id] = clean;
      else {
        damaged = true;
        replay.push(id);
      }
    }
    if (!damaged && opaque(f?.seal) && opaque(f.generation) && number(f.attempt))
      out.forward = {
        seal: f.seal,
        ...(identities ? { identities } : {}),
        ...(cold?.length ? { cold } : {}),
        ...(replay?.length ? { replay } : {}),
        ...(f.preparing === true ? { preparing: true } : {}),
        generation: f.generation,
        attempt: f.attempt,
        ...(number(f.hold?.ms) && number(f.hold.files)
          ? { hold: { ms: f.hold.ms, files: f.hold.files } }
          : f.retryCheck === true
            ? { retryCheck: true }
            : {}),
      };
    // Even an empty set here signals uncertain membership. This marker
    // survives another save but grants no offset or predecessor authority.
    else if (damaged || Object.hasOwn(state, 'forward'))
      out.forward = { preparing: true, replay: [...new Set(replay)], identities };
    for (const field of ['listed_ids', 'pending_new', 'waiting']) out[field] = hashes(state[field]);
    for (const field of ['scan_after', 'urgent_after'])
      if (opaque(state[field], 16)) out[field] = state[field];
    if (['old', 'recent'].includes(state.next)) out.next = state.next;
    if (opaque(state.session?.key) && number(state.session.at))
      out.session = { key: state.session.key, at: state.session.at };
  }
  const f = state?.inventory;
  if (f && opaque(f.generation) && opaque(f.reader) && number(f.attempt) && number(f.time))
    out.inventory = {
      scope: 'inventory',
      reader: f.reader,
      generation: f.generation,
      attempt: f.attempt,
      time: f.time,
      outcome: f.outcome === 'resolved' ? 'resolved' : 'unresolved',
    };
  return out;
}
function serialize(state) {
  if (!isMap(state)) throw Error('state_unavailable');
  if (state.sources?.usage) {
    const { usage, ...others } = state.sources;
    const source = { ...emptySource(), state: usageState(usage.state) };
    for (const name of ['next_at', 'failures', 'records_sent'])
      if (number(usage[name])) source[name] = usage[name];
    for (const name of ['last_success_at', 'last_attempt_at'])
      if (typeof usage[name] === 'string' && Number.isFinite(Date.parse(usage[name])))
        source[name] = new Date(usage[name]).toISOString();
    if (typeof usage.last_error === 'string' && /^[a-z0-9_]{1,40}$/.test(usage.last_error))
      source.last_error = usage.last_error;
    state = { version: STATE_VERSION, sources: { ...others, usage: source } };
  }
  return JSON.stringify(state, (key, value) => (key === 'sid' ? undefined : value));
}

/** Writes beside the target and renames, so a crash leaves the old file or the new one. */
function writeAtomic(path, state, immediate = false) {
  const text = serialize(state);
  const temp = `${path}.${randomBytes(12).toString('hex')}.tmp`;
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(temp, path);
      return;
    } catch (err) {
      // Windows: a virus scanner or reader can hold the target for a moment.
      if (immediate || attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
        rmSync(temp, { force: true });
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
    }
  }
}

const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseState(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isMap(parsed) || parsed.version !== STATE_VERSION || !isMap(parsed.sources)) return null;
  // A broken usage subtree must not turn readable state into a cold start.
  if (Object.hasOwn(parsed.sources, 'usage') && !isMap(parsed.sources.usage?.state)) {
    const usage = parsed.sources.usage;
    parsed.sources.usage = { ...(isMap(usage) ? usage : {}), state: { forward: null } };
  }
  // Sources own independent checkpoints. Isolate a damaged sibling before
  // serialization so its failure cannot reset a readable usage inventory.
  for (const [name, source] of Object.entries(parsed.sources))
    if (!isMap(source) || !isMap(source.state)) delete parsed.sources[name];
  const sources = Object.fromEntries(
    Object.entries(parsed.sources).map(([name, s]) => [name, { ...emptySource(), ...s }]),
  );
  return { version: STATE_VERSION, sources };
}

function readWithRetry(path) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      if (!lstatSync(path).isFile()) throw Error('state_unavailable');
      return readFileSync(path, 'utf8');
    } catch (err) {
      if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
    }
  }
}

// The state.json namespace is reserved by the reader. No content sniffing
// can confer ownership. Each legacy sidecar is reduced once, including
// invalid JSON and interrupted writes. A crash simply resumes the sweep.
function scrubArtifacts(home) {
  for (const file of readdirSync(home, { withFileTypes: true })) {
    if (!file.name.startsWith('state.json.') || !file.isFile()) continue;
    const path = join(home, file.name);
    const text = readWithRetry(path);
    if (!/^\{"damaged_bytes":\d+\}$/.test(text))
      writeAtomic(path, { damaged_bytes: Buffer.byteLength(text) });
  }
}

/**
 * Opens the state. A missing file is a first run. A file that can't be parsed
 * leaves a size-only diagnostic and the sources start cold, losing prior
 * replay obligations and coverage continuity. A file the OS won't let us
 * read is left alone: this throws `state_unavailable`.
 */
export function openStore(home, now = Date.now) {
  mkdirSync(home, { recursive: true });
  const path = join(home, 'state.json');
  scrubArtifacts(home);
  let state = emptyState();
  let text = null;
  try {
    text = readWithRetry(path);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw Object.assign(new Error('state_unavailable'), { code: 'state_unavailable' });
    }
  }
  let recovered = false;
  if (text !== null) {
    const parsed = parseState(text);
    if (parsed) {
      const clean = serialize(parsed);
      if (clean !== text) writeAtomic(path, parsed);
      state = parseState(clean);
    } else {
      writeAtomic(`${path}.corrupt-${now()}`, { damaged_bytes: Buffer.byteLength(text) });
      writeAtomic(path, state);
      recovered = true;
    }
  }
  return {
    path,
    state,
    recovered,
    source(name) {
      state.sources[name] ??= emptySource();
      return state.sources[name];
    },
    save: (options) => writeAtomic(path, state, options?.immediate === true),
  };
}

/** Read-only, for `status`: never moves or rewrites anything. */
export function inspectState(home) {
  let text;
  try {
    text = readWithRetry(join(home, 'state.json'));
  } catch (err) {
    return { state: null, unreadable: err.code !== 'ENOENT' };
  }
  const state = parseState(text);
  return { state, unreadable: state === null };
}

/** GitHub token shapes, and anything after a credential word. Never written anywhere. */
const SECRET_SHAPES = [
  /\bgh[opsur]_[A-Za-z0-9_]{10,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}/g,
  /\b(token|authorization|password|secret|bearer)\b\s*[:=]?\s*\S+/gi,
];

export function redact(text) {
  return SECRET_SHAPES.reduce((out, shape) => out.replace(shape, '[withheld]'), String(text));
}

/** `log(event, fields)`: names, counts and error codes only. Values are redacted as well. */
export function createLog(home, { echo = false } = {}) {
  mkdirSync(home, { recursive: true });
  const path = join(home, 'sync.log');
  return (event, fields = {}) => {
    const detail = Object.entries(fields)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([key, value]) => `${key}=${redact(Array.isArray(value) ? value.join('+') : value)}`)
      .join(' ');
    const line = `${new Date().toISOString()} ${redact(event)}${detail ? ` ${detail}` : ''}\n`;
    try {
      if (statSync(path).size > LOG_LIMIT) renameSync(path, `${path}.1`);
    } catch {
      // No log yet.
    }
    try {
      appendFileSync(path, line, { mode: 0o600 });
    } catch {
      // Logging must never stop a sync.
    }
    if (echo) process.stdout.write(line);
  };
}

/** POSIX limits a socket's path to about 104 bytes. */
const SOCKET_PATH_MAX = 100;

/**
 * Per state folder. On POSIX it sits in that folder, so two processes with
 * different temp folders still share one lock.
 */
export function lockAddress(home, platform = process.platform) {
  const id = createHash('sha256').update(home.toLowerCase()).digest('hex').slice(0, 24);
  if (platform === 'win32') return `\\\\.\\pipe\\docket-sync-${id}`;
  const inHome = join(home, 'sync.sock');
  return Buffer.byteLength(inHome) < SOCKET_PATH_MAX
    ? inHome
    : join(tmpdir(), `docket-sync-${id}.sock`);
}

const connects = (address) =>
  new Promise((resolve) => {
    const socket = net.connect(address);
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

/** Whether an instance holds the lock. */
export const isRunning = (home) => connects(lockAddress(home));

const sameText = (a, b) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * Asks the running instance to stop, over its lock. The token sits in the
 * user's own state folder, so only someone who can read that folder can ask.
 * Resolves to `stopping`, `refused` or `unreachable`.
 */
export function requestStop(home, timeoutMs = 3000) {
  let token;
  try {
    token = JSON.parse(readFileSync(join(home, INSTANCE_FILE), 'utf8')).stop_token;
  } catch {
    return Promise.resolve('refused');
  }
  return new Promise((resolve) => {
    const socket = net.connect(lockAddress(home));
    let reply = '';
    const done = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setEncoding('utf8');
    socket.setTimeout(timeoutMs, () => done('unreachable'));
    socket.once('connect', () => socket.write(`stop ${token}\n`));
    socket.on('data', (chunk) => {
      reply += chunk;
      if (reply.includes('\n')) done(reply.trim() === 'stopping' ? 'stopping' : 'refused');
    });
    socket.once('error', () => done('unreachable'));
    socket.once('end', () => done(reply.trim() === 'stopping' ? 'stopping' : 'refused'));
  });
}

/**
 * The lock is a listening pipe or socket: the OS frees it when the process
 * dies, so a crash can't leave a stale lock or be fooled by a reused PID.
 * Resolves to a release function, or null when another instance holds it.
 * With `onStop`, a client holding the stop token can ask this instance to stop.
 */
export async function acquireLock(home, { onStop } = {}) {
  mkdirSync(home, { recursive: true });
  const address = lockAddress(home);
  const token = onStop ? randomBytes(24).toString('hex') : null;
  const answer = (socket) => {
    let text = '';
    socket.setEncoding('utf8');
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      text += chunk;
      if (text.length > 256) {
        socket.destroy();
        return;
      }
      if (!text.includes('\n')) return;
      const accepted = token !== null && sameText(text.trim(), `stop ${token}`);
      socket.end(accepted ? 'stopping\n' : 'refused\n');
      if (accepted) onStop();
    });
  };
  const listen = () =>
    new Promise((resolve, reject) => {
      const server = net.createServer(answer);
      server.once('error', reject);
      server.listen(address, () => {
        server.removeAllListeners('error');
        server.unref();
        resolve(server);
      });
    });
  let server;
  try {
    server = await listen();
  } catch (err) {
    if (err.code !== 'EADDRINUSE' || process.platform === 'win32') return null;
    if (await connects(address)) return null;
    // A socket file left by a crash on POSIX.
    rmSync(address, { force: true });
    try {
      server = await listen();
    } catch {
      return null;
    }
  }
  // Who this instance is, for `stop` and for manage.ps1. A hard kill leaves it behind.
  const instancePath = join(home, INSTANCE_FILE);
  if (token) {
    mkdirSync(home, { recursive: true });
    writeAtomic(instancePath, {
      pid: process.pid,
      started_ms: Math.round(Date.now() - process.uptime() * 1000),
      exe: process.execPath,
      script: process.argv[1],
      stop_token: token,
    });
  }
  return () =>
    new Promise((resolve) => {
      if (token) rmSync(instancePath, { force: true });
      server.close(() => resolve());
    });
}
