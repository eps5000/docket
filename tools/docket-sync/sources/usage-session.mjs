/** One requested log, independent of the normal incremental read. No log text or
 * argument digest crosses the child boundary. Never log a parse or I/O error. */
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { setPriority, constants as os } from 'node:os';

/** Bind placement to the metadata observed by the incremental pass. An
 * in-place rewrite can preserve both the inode and the byte length. */
export function sessionRevision(info) {
  return Number.isFinite(info.mtimeMs) && Number.isFinite(info.ctimeMs)
    ? `${info.mtimeMs}:${info.ctimeMs}`
    : null;
}

const hour = 3_600_000;
const digest = (value) => createHash('sha256').update(value).digest('hex');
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

export async function readSession(job) {
  const { path, request, inode, size } = job;
  const unavailable = missing(job);
  try {
    if (!path.endsWith('.jsonl') || size <= 0 || size > 64 * 1024 * 1024) return unavailable;
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const before = await file.stat();
      if (
        !before.isFile() ||
        String(before.ino) !== inode ||
        before.size !== size ||
        !job.revision ||
        sessionRevision(before) !== job.revision
      )
        return unavailable;
      const counts = counter(request);
      let tail = '';
      for await (const chunk of file.createReadStream({
        autoClose: false,
        end: size - 1,
        encoding: 'utf8',
      })) {
        const lines = (tail + chunk).split('\n');
        tail = lines.pop();
        if (tail.length > 4 * 1024 * 1024) return unavailable;
        for (const line of lines) if (line.trim()) counts.add(JSON.parse(line));
      }
      const after = await file.stat();
      if (tail.trim() || after.size !== size || sessionRevision(after) !== job.revision)
        return unavailable;
      const { client, session_id, checked_at } = unavailable;
      return { client, session_id, checked_at, ...counts.finish() };
    } finally {
      await file.close();
    }
  } catch {
    return unavailable;
  }
}

// Lower priority in a separate process so we never renice the normal reader.
// IPC keeps paths out of argv. No child output, including runtime errors, is logged.
if (process.send && process.argv[2] === '--count-one-session') {
  process.once('message', async (job) => {
    try {
      setPriority(0, os.priority.PRIORITY_LOW);
      process.send(await readSession(job));
    } catch {
      process.send(missing(job));
    }
  });
}
function background(job) {
  return new Promise((resolve) => {
    const child = fork(new URL(import.meta.url), ['--count-one-session'], {
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      timeout: 30_000,
      windowsHide: true,
    });
    child.once('message', resolve);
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
  async function launch(task) {
    return start(task);
  }
  function collect(request, { previous, candidates, files, known, now }) {
    if (!request) {
      answer = undefined;
      return { state: previous };
    }
    const key = digest(request.client + ':' + request.session_id);
    const job = { request, now };
    if (running) return { state: previous };
    const matches = candidates.filter(({ file, id }) => {
      const entry = files[id];
      return (
        file.client === request.client &&
        entry?.sid === request.session_id &&
        file.revision &&
        entry.revision === file.revision &&
        entry.o === file.size &&
        entry.s === file.size &&
        !entry.x &&
        entry.placed?.length &&
        entry.placed.every((hash) => known.hashes.has(hash)) &&
        known.set.has(entry.ws) &&
        !entry.u?.length
      );
    });
    if (previous && now - previous.at < hour) {
      if (previous.key !== key) return { state: previous };
      const match = matches.length === 1 ? matches[0] : null;
      if (
        !match ||
        answer?.key !== key ||
        answer.id !== match.id ||
        answer.inode !== files[match.id].i ||
        answer.revision !== match.file.revision
      ) {
        answer = undefined;
        return { state: previous, check: missing(job) };
      }
      return { state: previous, check: answer.value };
    }
    const last = { key, at: now };
    answer = undefined;
    if (matches.length !== 1) return { state: last, check: missing(job) };
    const { file, id } = matches[0];
    const entry = files[id];
    const task = {
      ...job,
      path: file.path,
      inode: entry.i,
      size: entry.s,
      revision: entry.revision,
    };
    // Only the runner can confirm that the reservation survived the upload
    // and atomic state save. A failed pass leaves no child to race a restart.
    const afterUsageSave = () => {
      running = launch(task)
        .catch(() => missing(job))
        .then((value) => {
          answer = { key, id, inode: task.inode, revision: task.revision, value };
          running = undefined;
        });
    };
    return { state: last, afterUsageSave };
  }
  collect.idle = () => running;
  return collect;
}
export const collectSession = createSessionCollector();
