/** One requested log, independent of the normal incremental read. No log text or
 * argument digest crosses the child boundary. Never log a parse or I/O error. */
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { setPriority, constants as os } from 'node:os';

/** Chain complete raw lines, including the LF. No buffered tail, log text or
 * argument digest is persisted. The chain can resume at a classified cursor. */
export function extendAnchor(previous, bytes) {
  return createHash('sha256').update(previous).update(bytes).update('\n').digest('hex');
}

/** A fast rejection signal only. Matching metadata cannot certify a prefix. */
export function sessionRevision(info) {
  return Number.isFinite(info.mtimeMs) && Number.isFinite(info.ctimeMs)
    ? `${info.mtimeMs}:${info.ctimeMs}`
    : null;
}

const hour = 3_600_000;
const digest = (value) => createHash('sha256').update(value).digest('hex');
// One local consistency seal survives JSON state and child IPC. It binds
// placement to content and length, without claiming to authenticate the host.
const seal = ({ inode, size, anchor, placed }) =>
  digest(JSON.stringify([inode, size, anchor, placed]));
export function sealPlacement({ inode, size, anchor, placed }) {
  const proof = { inode, size, anchor, placed: Object.freeze([...placed]) };
  return Object.freeze({ ...proof, seal: seal(proof) });
}

// All consumers use the same gate. Only the parent has the live workspace set.
export function validPlacement(proof, inode, length, known) {
  return (
    proof?.inode === inode &&
    typeof inode === 'string' &&
    Number.isSafeInteger(proof.size) &&
    proof.size > 0 &&
    proof.size <= length &&
    typeof proof.anchor === 'string' &&
    /^[a-f0-9]{64}$/.test(proof.anchor) &&
    Array.isArray(proof.placed) &&
    proof.placed.length > 0 &&
    proof.placed.length <= 24 &&
    proof.placed.every(
      (hash) =>
        typeof hash === 'string' && /^[a-f0-9]{16}$/.test(hash) && (!known || known.has(hash)),
    ) &&
    proof.seal === seal(proof)
  );
}

const missing = ({ request, now }) => ({
  client: request.client,
  session_id: request.session_id,
  checked_at: new Date(now).toISOString(),
  unavailable: true,
});

function counter(request) {
  const calls = new Map(),
    tools = new Map(),
    messages = new Set(),
    assistantIds = new Set(),
    blocks = new Set();
  let steps = 0,
    peak = 0,
    repeated = 0,
    largest = 0,
    errors = 0,
    streak = 0,
    helpers = 0;
  let identified = false;
  function step(...parts) {
    if (!parts.every((n) => Number.isSafeInteger(n) && n >= 0)) throw Error();
    const total = parts.reduce((a, b) => a + b, 0);
    if (!Number.isSafeInteger(total) || total === 0) throw Error();
    peak = Math.max(peak, total);
    steps++;
  }
  function call(name, input) {
    if (
      typeof name !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9._-]{0,59}$/.test(name) ||
      input === undefined
    )
      throw Error();
    tools.set(name, (tools.get(name) ?? 0) + 1);
    if (tools.size > 40) throw Error();
    if (['Agent', 'Task', 'spawn_agent', 'functions.spawn_agent'].includes(name)) helpers++;
    const key = digest(JSON.stringify([name, input]));
    const n = (calls.get(key) ?? 0) + 1;
    calls.set(key, n);
    repeated = Math.max(repeated, n);
  }
  function result(output, failed) {
    const value = typeof output === 'string' ? output : JSON.stringify(output);
    largest = Math.max(largest, Buffer.byteLength(value));
    streak = failed ? streak + 1 : 0;
    errors = Math.max(errors, streak);
  }
  function codex(line) {
    const p = line.payload;
    if (line.type === 'session_meta') {
      if ((p.session_id ?? p.id) !== request.session_id) throw Error();
      identified = true;
    } else if (line.type === 'event_msg' && p.type === 'token_count') {
      const u = p.info?.last_token_usage;
      if (!u) {
        if (p.info == null && p.rate_limits) return; // standalone plan-limit event
        throw Error();
      }
      const cached = (u.cached_input_tokens ?? 0) + (u.cache_write_input_tokens ?? 0);
      const separate = u.total_tokens === u.input_tokens + cached + u.output_tokens;
      step(u.input_tokens, separate ? cached : 0);
    } else if (line.type === 'response_item') {
      if (p.type === 'function_call' || p.type === 'custom_tool_call')
        call(p.name, p.arguments ?? p.input);
      if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const text = typeof p.output === 'string' ? p.output : '';
        result(
          p.output,
          p.is_error === true ||
            p.output?.success === false ||
            /^(?:Exit code: |Process exited with code )-?[1-9]\d*\b/m.test(text),
        );
      }
    }
  }
  function claude(line) {
    if (line.sessionId !== undefined && line.sessionId !== request.session_id) throw Error();
    if (line.type !== 'assistant' && line.type !== 'user') return;
    const m = line.message;
    if (line.type === 'assistant') {
      if (typeof m.id !== 'string' || !m.id || line.sessionId !== request.session_id) throw Error();
      // Streamed fragments can share one usage record, but distinct responses cannot.
      assistantIds.add(m.id);
    }
    if (line.type === 'assistant' && m.usage) {
      identified = true;
      if (!messages.has(m.id)) {
        messages.add(m.id);
        step(
          m.usage.input_tokens,
          m.usage.cache_read_input_tokens ?? 0,
          m.usage.cache_creation_input_tokens ?? 0,
        );
      }
    }
    if (!Array.isArray(m.content)) return;
    for (const b of m.content) {
      if (b.type === 'tool_use' && !blocks.has(b.id)) {
        if (!b.id) throw Error();
        blocks.add(b.id);
        call(b.name, b.input);
      } else if (b.type === 'tool_result') result(b.content, b.is_error === true);
    }
  }
  return {
    add: request.client === 'codex' ? codex : claude,
    finish() {
      if (!identified || !steps || assistantIds.size !== messages.size) throw Error();
      return {
        steps,
        largest_context_tokens: peak,
        tools: Array.from(tools, ([name, count]) => ({ name, count })),
        most_repeated_call_count: repeated,
        largest_output_bytes: largest,
        errors,
        helpers_started: helpers,
      };
    },
  };
}

export async function readSession(job, invalidate = () => {}) {
  const { path, request, proof } = job;
  const unavailable = missing(job);
  let verified = false;
  try {
    if (!path.endsWith('.jsonl') || !validPlacement(proof, proof?.inode, 64 * 1024 * 1024))
      return unavailable;
    const { size } = proof;
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const before = await file.stat({ bigint: true });
      if (!before.isFile() || !validPlacement(proof, String(before.ino), before.size))
        return unavailable;
      // Count provisionally from the very same buffers that establish proof.
      // Neither an append nor the line reader's chunk boundaries change [0,size).
      const counts = counter(request);
      let hash = '',
        length = 0,
        held = 0;
      let parts = [];
      for await (const chunk of file.createReadStream({ autoClose: false, end: size - 1 })) {
        length += chunk.length;
        let from = 0;
        while (from < chunk.length) {
          const lf = chunk.indexOf(10, from);
          const end = lf < 0 ? chunk.length : lf;
          held += end - from;
          if (held > 4 * 1024 * 1024) return unavailable;
          parts.push(chunk.subarray(from, end));
          if (lf < 0) break;
          const bytes = Buffer.concat(parts, held);
          hash = extendAnchor(hash, bytes);
          const text = bytes.toString('utf8');
          if (text.trim()) counts.add(JSON.parse(text));
          parts = [];
          held = 0;
          from = lf + 1;
        }
      }
      const after = await file.stat();
      if (held || length !== size || after.size < size || hash !== proof.anchor) return unavailable;
      verified = true;
      const { client, session_id, checked_at } = unavailable;
      return { client, session_id, checked_at, ...counts.finish() };
    } finally {
      await file.close();
    }
  } catch {
    return unavailable;
  } finally {
    if (!verified) invalidate();
  }
}

// Lower priority in a separate process so we never renice the normal reader.
// IPC keeps paths out of argv. No child output, including runtime errors, is logged.
if (process.send && process.argv[2] === '--count-one-session') {
  process.once('message', async (job) => {
    try {
      setPriority(0, os.priority.PRIORITY_LOW);
      let invalid = false;
      const check = await readSession(job, () => {
        invalid = true;
      });
      process.send({ check, invalid });
    } catch {
      process.send({ check: missing(job) });
    }
  });
}
function background(job, invalidate) {
  return new Promise((resolve) => {
    const child = fork(new URL(import.meta.url), ['--count-one-session'], {
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      timeout: 30_000,
      windowsHide: true,
    });
    child.once('message', ({ check, invalid }) => {
      if (invalid) invalidate();
      resolve(check);
    });
    child.once('error', () => resolve(missing(job)));
    child.once('exit', () => resolve(missing(job)));
    child.send(job);
  });
}

/** Match only files already placed by the normal pass. Never search by filename.
 * Return on this pass and deliver the answer on the next. Keep the hour across
 * restarts; losing an in-flight child is an unavailable check, not zero counts. */
export function createSessionCollector(start = background) {
  let running, answer;
  // Convert even a synchronous launch error into a rejected promise.
  async function launch(task, invalidate) {
    return start(task, invalidate);
  }
  function collect(request, { previous, indexed, candidates, files, known, now }) {
    // A failed proof poisons every extension of that prefix. Reading more
    // suffixes cannot repair it. Only classification from zero starts a chain.
    if (answer?.invalid) {
      const entry = files[answer.id];
      if (entry?.pin?.proof?.seal === answer.proof.seal && entry.pin.at === answer.at)
        files[answer.id] = { ...entry, proof: null, pin: null };
    }
    if (!request) {
      answer = undefined;
      return { state: previous };
    }
    const key = digest(request.client + ':' + request.session_id);
    const job = { request, now };
    if (running) return { state: previous };
    const eligible = (entry) =>
      entry?.sid === request.session_id &&
      validPlacement(entry.proof, entry.i, entry.o, known.hashes) &&
      entry.proof.size === entry.o &&
      !entry.x &&
      known.set.has(entry.ws) &&
      !entry.u?.length;
    const matches = candidates.filter(
      ({ file, id }) =>
        file.client === request.client && eligible(files[id]) && file.size >= files[id].o,
    );
    const match = matches.length === 1 ? matches[0] : null;
    if (previous && now - previous.at < hour) {
      if (previous.key !== key) return { state: previous };
      // Only a continuous classification carries the pin forward. A fresh
      // index at the same inode and length cannot vouch for an earlier result.
      const pin = match && files[match.id].pin;
      if (
        !pin ||
        pin.at !== previous.at ||
        !validPlacement(pin.proof, files[match.id].i, match.file.size, known.hashes) ||
        answer?.key !== key ||
        answer.id !== match.id ||
        answer.at !== pin.at ||
        answer.proof.seal !== pin.proof.seal ||
        match.file.size < pin.observedSize
      ) {
        answer = undefined;
        return { state: previous, check: missing(job) };
      }
      return { state: previous, check: answer.value };
    }
    const last = { key, at: now };
    answer = undefined;
    if (!match) return { state: last, check: missing(job) };
    const { file, id } = match;
    // Select the earlier complete prefix even if this pass classified an
    // append. On first discovery only a fully classified file can be pinned.
    const entry = indexed[id] ?? files[id];
    if (
      !eligible(entry) ||
      entry.i !== files[id].i ||
      entry.o !== entry.s ||
      entry.o > file.size ||
      (!indexed[id] && entry.o !== file.size)
    )
      return { state: last, check: missing(job) };
    const proof = sealPlacement(entry.proof);
    const task = { ...job, path: file.path, proof };
    // Keep the original workspace set, even if this pass consumed a suffix.
    // The pin lives on the file entry so any reset from zero discards it.
    const pin = { at: now, proof, observedSize: file.size };
    files[id] = { ...files[id], pin };
    // Only the runner can confirm that the reservation survived the upload
    // and atomic state save. A failed pass leaves no child to race a restart.
    const afterUsageSave = () => {
      let invalid = false;
      running = launch(task, () => {
        invalid = true;
      })
        .catch(() => missing(job))
        .then((value) => {
          answer = { key, id, at: now, proof, invalid, value };
          running = undefined;
        });
    };
    return { state: last, afterUsageSave };
  }
  collect.idle = () => running;
  return collect;
}
export const collectSession = createSessionCollector();
