import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdir, open, readFile, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decideBox, newBoxRecord } from './box-state.mjs';

export const BOX_RECORD_VERSION = 1;
const FILE = /^box-[a-f0-9]{64}\.json$/;
const TEMP =
  /^box-[a-f0-9]{64}\.json\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.tmp$/;
const KINDS = new Set([
  'claim',
  'heartbeat',
  'report_starting',
  'report_parked',
  'park_run',
  'release_run',
  'end_dispatch',
  'requeue_dispatch',
  'report_deleted',
  'tell',
  'list',
  'create',
  'prepare',
  'launch',
  'finish',
  'stop_box',
  'delete',
]);
const REPORTS = new Set([
  'claim',
  'report_starting',
  'report_parked',
  'report_deleted',
  'end_dispatch',
  'requeue_dispatch',
]);
const ROWS = new Set([
  '0',
  '1',
  '2',
  '3',
  '3a',
  '4a',
  '4b',
  '4c',
  '4d',
  '5',
  '6',
  '7a',
  '7b',
  '8',
  '9',
  '10',
  '11',
  '12',
  '13',
  '14',
  '15',
  '16',
  '17',
  'docket',
]);
const ENUMS = {
  want: ['run', 'park', 'end'],
  run: ['none', 'maybe', 'held', 'parking', 'parked', 'over'],
  custody: ['held', 'lost'],
  claim: ['not_sent', 'sent', 'accepted', 'refused'],
  create: ['not_sent', 'sent', 'done', 'refused_capacity', 'refused_other', 'unclear'],
  prepare: ['not_tried', 'done', 'failed'],
  agent: ['none', 'running', 'interrupted', 'ended'],
  seen: ['present', 'absent', 'unknown'],
  acceptedState: ['none', 'starting', 'parked', 'working'],
};
const NULLABLE_NUMBER = new Set([
  'createAt',
  'deleteSent',
  'strayDeleteAt',
  'listAskedAt',
  'unreadableSince',
  'lastContact',
  'seenAt',
  'absentSince',
  'startingAt',
]);
const SECRET_FIELD =
  /(?:^|_)(?:lease|token|credential|private|secret|password|api_?key|proxy_?key|host_?capability)(?:$|_)/i;
const SECRET_TEXT = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/gi,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*/gi,
  /\bauthorization\s*:\s*(?!bearer\b)[a-z]+\s+\S{8,}/gi,
  /\bbearer\s+[a-z0-9\-._~+/]{12,}=*/gi,
  /\bsk-[a-z0-9][a-z0-9_-]{15,}/gi,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
];
const plain = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const time = (value) => typeof value === 'number' && Number.isFinite(value);
const fail = (code) => {
  throw new BoxRecordError(code);
};

export class BoxRecordError extends Error {
  constructor(code) {
    super(`Box record cannot be used: ${code}`);
    this.name = 'BoxRecordError';
    this.code = code;
    this.uncertainCustody = true;
  }
}

export function boxRecordPath(dir, dispatchId) {
  if (typeof dispatchId !== 'string' || !/^dp_[A-Za-z0-9_]+$/.test(dispatchId))
    fail('invalid_identity');
  const digest = createHash('sha256').update(dispatchId).digest('hex');
  return join(resolve(dir), `box-${digest}.json`);
}

function maskText(text, knownSecrets) {
  let masked = text;
  for (const value of knownSecrets) {
    if (typeof value !== 'string' || value.trim().length < 16) continue;
    const escaped = value.trim().replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    masked = masked.replace(new RegExp(escaped, 'gi'), '[masked secret]');
  }
  for (const pattern of SECRET_TEXT) masked = masked.replace(pattern, '[masked secret]');
  return masked;
}

function noSecrets(value, knownSecrets) {
  if (typeof value === 'string') {
    if (maskText(value, knownSecrets) !== value) fail('secret');
  } else if (Array.isArray(value)) {
    for (const child of value) noSecrets(child, knownSecrets);
  } else if (plain(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (SECRET_FIELD.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'))) fail('secret_field');
      noSecrets(child, knownSecrets);
    }
  } else if (
    value !== null &&
    value !== undefined &&
    (typeof value !== 'number' || !Number.isFinite(value)) &&
    typeof value !== 'boolean'
  ) {
    fail('invalid_json');
  }
}

function validateRecord(record, knownSecrets = []) {
  if (!plain(record)) fail('invalid_type');
  const shape = newBoxRecord({
    dispatchId: 'dp_example',
    claimAttempt: 1,
    provider: 'namespace',
    boxName: 'box',
  });
  if (
    Object.keys(record).length !== Object.keys(shape).length ||
    Object.keys(shape).some((key) => !(key in record))
  )
    fail('invalid_fields');
  if (
    !/^dp_[A-Za-z0-9_]+$/.test(record.dispatchId) ||
    !integer(record.claimAttempt) ||
    typeof record.provider !== 'string' ||
    !record.provider ||
    typeof record.boxName !== 'string' ||
    !record.boxName
  )
    fail('invalid_identity');
  for (const [key, example] of Object.entries(shape)) {
    const value = record[key];
    if (key === 'givenUpCreates') {
      if (
        !Array.isArray(value) ||
        value.some((name) => typeof name !== 'string' || !name) ||
        new Set(value).size !== value.length
      )
        fail('invalid_given_up_creates');
    } else if (key === 'finish') {
      if (
        !plain(value) ||
        Object.keys(value).length !== 4 ||
        !('launchId' in value) ||
        !('stopped' in value) ||
        !('clean' in value) ||
        !('tries' in value) ||
        !(value.launchId === null || typeof value.launchId === 'string') ||
        typeof value.stopped !== 'boolean' ||
        typeof value.clean !== 'boolean' ||
        !integer(value.tries)
      )
        fail('invalid_finish');
    } else if (key === 'owed') {
      if (!plain(value)) fail('invalid_owed');
      for (const [kind, owed] of Object.entries(value)) {
        if (
          !REPORTS.has(kind) ||
          !plain(owed) ||
          typeof owed.key !== 'string' ||
          !owed.key ||
          (owed.body !== undefined && !plain(owed.body)) ||
          (owed.row !== undefined && !ROWS.has(owed.row)) ||
          (owed.takesSlot !== undefined && typeof owed.takesSlot !== 'boolean') ||
          (owed.ownReason !== undefined && typeof owed.ownReason !== 'string') ||
          Object.keys(owed).some(
            (field) => !['key', 'body', 'row', 'takesSlot', 'ownReason'].includes(field),
          )
        )
          fail('invalid_owed');
      }
    } else if (key === 'step') {
      if (
        value !== null &&
        (!plain(value) ||
          !KINDS.has(value.kind) ||
          typeof value.key !== 'string' ||
          !value.key ||
          !(value.body === null || plain(value.body)) ||
          !ROWS.has(value.row) ||
          !time(value.sentAt) ||
          (value.takesSlot !== undefined && typeof value.takesSlot !== 'boolean') ||
          (value.fact !== undefined && typeof value.fact !== 'string') ||
          (value.ownReason !== undefined && typeof value.ownReason !== 'string') ||
          Object.keys(value).some(
            (field) =>
              !['kind', 'key', 'row', 'body', 'sentAt', 'takesSlot', 'fact', 'ownReason'].includes(
                field,
              ),
          ))
      )
        fail('invalid_step');
    } else if (key === 'pause') {
      if (!plain(value)) fail('invalid_pause');
      for (const [row, calls] of Object.entries(value)) {
        if (
          !ROWS.has(row) ||
          !plain(calls) ||
          Object.entries(calls).some(
            ([kind, due]) => (!KINDS.has(kind) && kind !== 'all') || !time(due),
          )
        )
          fail('invalid_pause');
      }
    } else if (key === 'notice') {
      if (
        !plain(value) ||
        Object.keys(value).length !== 2 ||
        !['fact', 'accepted'].every((field) => field in value) ||
        ![null, 'kept', 'work_lost', 'cant_delete', 'cant_list', 'record_unknown'].includes(
          value.fact,
        ) ||
        typeof value.accepted !== 'boolean'
      )
        fail('invalid_notice');
    } else if (key === 'tellRefusals') {
      if (!plain(value) || Object.values(value).some((count) => !integer(count) || count > 3))
        fail('invalid_tell_refusals');
    } else if (NULLABLE_NUMBER.has(key)) {
      if (value !== null && !time(value)) fail('invalid_type');
    } else if (key === 'launch') {
      if (value !== null && typeof value !== 'string') fail('invalid_type');
    } else if (ENUMS[key]) {
      if (!ENUMS[key].includes(value)) fail('invalid_value');
    } else if (typeof example === 'boolean') {
      if (typeof value !== 'boolean') fail('invalid_type');
    } else if (typeof example === 'number') {
      if (!integer(value)) fail('invalid_type');
    } else if (typeof example === 'string') {
      if (typeof value !== 'string') fail('invalid_type');
    }
  }
  noSecrets(record, knownSecrets);
  return record;
}

function validateEnvelope(envelope, knownSecrets) {
  if (!plain(envelope)) fail('unreadable');
  if (envelope.version > BOX_RECORD_VERSION) fail('newer_version');
  if (
    envelope.version !== BOX_RECORD_VERSION ||
    !['requeue', 'end', null].includes(envelope.settlement) ||
    Object.keys(envelope).length !== 3
  )
    fail('invalid_format');
  validateRecord(envelope.record, knownSecrets);
  return envelope;
}

async function readEnvelope(file, knownSecrets = []) {
  let bytes;
  try {
    bytes = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw error;
    fail('unreadable');
  }
  let envelope;
  try {
    envelope = JSON.parse(bytes);
  } catch {
    fail('unreadable');
  }
  return validateEnvelope(envelope, knownSecrets);
}

export async function readBoxRecord(dir, dispatchId) {
  const envelope = await readEnvelope(boxRecordPath(dir, dispatchId));
  if (envelope.record.dispatchId !== dispatchId) fail('identity_mismatch');
  return structuredClone(envelope.record);
}

async function saveEnvelope(file, envelope, onStage) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(`${JSON.stringify(envelope)}\n`);
    await onStage?.('write');
    await handle.sync();
    await onStage?.('flush');
    await handle.close();
    handle = null;
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, file);
        break;
      } catch (error) {
        if (
          process.platform !== 'win32' ||
          !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) ||
          attempt >= 99
        )
          throw error;
        await delay(20);
      }
    }
    if (process.platform !== 'win32') {
      const directory = await open(dirname(file), 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
    await onStage?.('rename');
  } catch (error) {
    await handle?.close();
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function lockStore(dir) {
  const digest = createHash('sha256').update(dir).digest('hex');
  const address =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\docket-box-${digest}`
      : process.platform === 'linux'
        ? `\0docket-box-${digest}`
        : { host: '127.0.0.1', port: 20_000 + (Number.parseInt(digest.slice(0, 4), 16) % 40_000) };
  const server = createServer((socket) => socket.destroy());
  try {
    await new Promise((done, reject) => {
      server.once('error', reject);
      server.listen(address, done);
    });
  } catch (error) {
    server.close();
    if (['EADDRINUSE', 'EACCES', 'EPERM'].includes(error.code)) fail('writer_locked');
    throw error;
  }
  return () =>
    new Promise((done, reject) => server.close((error) => (error ? reject(error) : done())));
}

/** One writer per folder. Every event is saved before its action is sent. */
export async function openBoxStore(
  dir,
  {
    send,
    reportSendFailure = async () => {},
    reportUnusable = async () => {},
    decide = decideBox,
    onStage,
    knownSecrets = [],
  } = {},
) {
  if (typeof send !== 'function') throw new TypeError('send callback is required');
  const requested = resolve(dir);
  await mkdir(requested, { recursive: true, mode: 0o700 });
  const canonical = await realpath(requested);
  const folder = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  const unlock = await lockStore(folder);
  const records = new Map();
  let started = false;
  let closed = false;
  let poisoned = false;
  let tail = Promise.resolve();
  const serial = (work) => {
    const next = tail.then(work);
    tail = next.catch(() => {});
    return next;
  };
  const fileFor = (dispatchId) => boxRecordPath(folder, dispatchId);
  const ensureOpen = () => {
    if (closed || !started || poisoned) fail('store_not_started');
  };
  const persist = async (file, envelope) => {
    validateEnvelope(envelope, knownSecrets);
    try {
      await saveEnvelope(file, envelope, onStage);
    } catch (error) {
      poisoned = true;
      throw error;
    }
    records.set(file, envelope);
  };
  const reportFailure = (box, action) => {
    try {
      Promise.resolve(reportSendFailure({ box, key: action.key, kind: action.kind })).catch(
        () => {},
      );
    } catch {
      // The saved step remains outstanding for an unclear answer or restart.
    }
  };
  const handoff = (box, action) => {
    try {
      Promise.resolve(send(box, action)).catch(() => reportFailure(box, action));
    } catch {
      reportFailure(box, action);
    }
  };
  const apply = async (file, envelope, event, now) => {
    const before = envelope.record;
    const masked =
      event?.reason === undefined
        ? event
        : { ...event, reason: maskText(String(event.reason), knownSecrets) };
    let decision;
    try {
      decision = decide(before, masked, now);
    } catch {
      fail('decision_failed');
    }
    if (
      decision.record.dispatchId !== before.dispatchId ||
      decision.record.claimAttempt !== before.claimAttempt ||
      decision.record.provider !== before.provider ||
      decision.record.boxName !== before.boxName ||
      before.givenUpCreates.some((name) => !decision.record.givenUpCreates.includes(name))
    )
      fail('identity_or_history_changed');
    const settlement =
      event.type === 'answer' &&
      before.step?.key === event.key &&
      event.result === 'done' &&
      ['requeue_dispatch', 'end_dispatch'].includes(before.step.kind)
        ? before.step.kind === 'requeue_dispatch'
          ? 'requeue'
          : 'end'
        : envelope.settlement;
    const updated = { version: BOX_RECORD_VERSION, record: decision.record, settlement };
    await persist(file, updated);
    if (decision.action)
      handoff(
        { dispatchId: before.dispatchId, provider: before.provider, boxName: before.boxName },
        decision.action,
      );
    return decision;
  };
  return {
    start(now) {
      return serial(async () => {
        if (started || closed) fail('store_already_started');
        const names = await readdir(folder);
        for (const name of names.filter((one) => TEMP.test(one))) await unlink(join(folder, name));
        const files = names.filter((name) => FILE.test(name)).sort();
        const problems = [];
        const loaded = [];
        const report = (problem) => {
          problems.push(problem);
          try {
            Promise.resolve(reportUnusable(problem)).catch(() => {});
          } catch {
            // The returned problem remains available to the caller.
          }
        };
        for (const name of files) {
          const file = join(folder, name);
          try {
            const envelope = await readEnvelope(file, knownSecrets);
            const r = envelope.record;
            if (fileFor(r.dispatchId) !== file) fail('identity_mismatch');
            loaded.push([file, envelope]);
          } catch (error) {
            if (!(error instanceof BoxRecordError)) throw error;
            report({ file: name, reason: error.code });
          }
        }
        for (const [file, envelope] of loaded) {
          try {
            if (envelope.record.closed) records.set(file, envelope);
            else await apply(file, envelope, { type: 'restarted' }, now);
          } catch (error) {
            if (!(error instanceof BoxRecordError)) throw error;
            records.delete(file);
            report({ file: file.slice(folder.length + 1), reason: error.code });
          }
        }
        started = true;
        return problems;
      });
    },
    begin(identity) {
      return serial(async () => {
        ensureOpen();
        const { dispatchId, claimAttempt, provider, boxName, givenUpCreates = [] } = identity;
        if (
          Object.keys(identity).some(
            (key) =>
              !['dispatchId', 'claimAttempt', 'provider', 'boxName', 'givenUpCreates'].includes(
                key,
              ),
          )
        )
          fail('secret_or_extra_field');
        const file = fileFor(dispatchId);
        let previous = records.get(file);
        if (!previous) {
          try {
            previous = await readEnvelope(file, knownSecrets);
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        }
        if (previous) {
          if (
            previous.settlement !== 'requeue' ||
            !previous.record.ended ||
            !previous.record.deletedAccepted
          )
            fail('requeue_not_accepted');
          if (
            previous.record.dispatchId !== dispatchId ||
            claimAttempt <= previous.record.claimAttempt ||
            previous.record.givenUpCreates.some((name) => !givenUpCreates.includes(name))
          )
            fail('invalid_requeue_identity');
        }
        const record = newBoxRecord({
          dispatchId,
          claimAttempt,
          provider,
          boxName,
          givenUpCreates,
        });
        await persist(file, { version: BOX_RECORD_VERSION, record, settlement: null });
        return structuredClone(record);
      });
    },
    advance(dispatchId, event, now) {
      return serial(async () => {
        ensureOpen();
        const file = fileFor(dispatchId);
        const envelope = records.get(file);
        if (!envelope) fail('record_unavailable');
        return apply(file, envelope, event, now);
      });
    },
    read(dispatchId) {
      ensureOpen();
      const envelope = records.get(fileFor(dispatchId));
      if (!envelope) fail('record_unavailable');
      return structuredClone(envelope.record);
    },
    async close() {
      await tail;
      if (!closed) {
        closed = true;
        await unlock();
      }
    },
  };
}
