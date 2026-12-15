import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { access, mkdir, open, readFile, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BOX_RECORD_ENUMS, decideBox, newBoxRecord } from './box-state.mjs';

export const BOX_RECORD_VERSION = 1;
// Any change to these saved facts or their values needs a new version and a conversion.
const DISPATCH = /^dp_[A-Za-z0-9_]+$/;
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
// How often a file that another program holds is tried: 100 times, about 3 seconds on Windows.
const HELD_TRIES = 100;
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
  if (typeof dispatchId !== 'string' || !DISPATCH.test(dispatchId)) fail('invalid_identity');
  const digest = createHash('sha256').update(dispatchId).digest('hex');
  return join(resolve(dir), `box-${digest}.json`);
}

export function maskText(text, knownSecrets = []) {
  let masked = text;
  for (const value of knownSecrets) {
    if (typeof value !== 'string' || value.trim().length < 16) continue;
    const escaped = value.trim().replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    masked = masked.replace(new RegExp(escaped, 'gi'), '[masked secret]');
  }
  for (const pattern of SECRET_TEXT) masked = masked.replace(pattern, '[masked secret]');
  return masked;
}

function maskReasons(value, knownSecrets) {
  if (Array.isArray(value)) return value.map((child) => maskReasons(child, knownSecrets));
  if (!plain(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      ['reason', 'ownReason', 'acceptedParkReason'].includes(key) && typeof child === 'string'
        ? maskText(child, knownSecrets)
        : maskReasons(child, knownSecrets),
    ]),
  );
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
    !DISPATCH.test(record.dispatchId) ||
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
        !BOX_RECORD_ENUMS.noticeFact.includes(value.fact) ||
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
    } else if (BOX_RECORD_ENUMS[key]) {
      if (!BOX_RECORD_ENUMS[key].includes(value)) fail('invalid_value');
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
  if (envelope.version !== BOX_RECORD_VERSION || Object.keys(envelope).length !== 2)
    fail('invalid_format');
  validateRecord(envelope.record, knownSecrets);
  return envelope;
}

async function readEnvelope(file, knownSecrets = [], tries = HELD_TRIES) {
  let bytes;
  for (let attempt = 1; ; attempt++) {
    try {
      bytes = await readFile(file, 'utf8');
      break;
    } catch (error) {
      if (error.code === 'ENOENT') throw error;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= tries)
        fail('unreadable');
      await delay(20);
    }
  }
  let envelope;
  try {
    // A text saved before its secret was known is masked as it would be on saving.
    envelope = maskReasons(JSON.parse(bytes), knownSecrets);
  } catch {
    fail('unreadable');
  }
  try {
    return validateEnvelope(envelope, knownSecrets);
  } catch (error) {
    const record = envelope?.record;
    if (
      plain(record) &&
      typeof record.dispatchId === 'string' &&
      typeof record.boxName === 'string'
    )
      error.record = { dispatchId: record.dispatchId, boxName: record.boxName };
    throw error;
  }
}

export async function readBoxRecord(dir, dispatchId) {
  const envelope = await readEnvelope(boxRecordPath(dir, dispatchId));
  if (envelope.record.dispatchId !== dispatchId) fail('identity_mismatch');
  return structuredClone(envelope.record);
}

/** Windows refuses to replace a file while another program has it open, such as a virus scanner. */
export async function renameHeld(from, to, tries = HELD_TRIES) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) ||
        attempt >= tries
      )
        throw error;
      await delay(20);
    }
  }
}

async function saveEnvelope(file, envelope, onStage, tries = HELD_TRIES) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let handle;
  let replaced = false;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(`${JSON.stringify(envelope)}\n`);
    await onStage?.('write');
    await handle.sync();
    await onStage?.('flush');
    await handle.close();
    handle = null;
    await renameHeld(temporary, file, tries);
    replaced = true;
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
    if (error && typeof error === 'object') error.saveMayHaveCommitted = replaced;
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
  const aside = new Set();
  const reported = new Map();
  const known = new Map(); // Which box a put-aside file was, when its text could still say it.
  const secrets = [...knownSecrets];
  let started = false;
  let closed = false;
  let tail = Promise.resolve();
  const serial = (work) => {
    const next = tail.then(work);
    tail = next.catch(() => {});
    return next;
  };
  const fileFor = (dispatchId) => boxRecordPath(folder, dispatchId);
  const ensureOpen = () => {
    if (closed || !started) fail('store_not_started');
  };
  const problemFor = (file, reason, record) => ({
    file: file.slice(folder.length + 1),
    reason,
    ...(record && { dispatchId: record.dispatchId, boxName: record.boxName }),
  });
  const reportProblem = (file, reason, record) => {
    // A file can hold the copy of another box, which may be at work.
    if (DISPATCH.test(record?.dispatchId) && fileFor(record.dispatchId) === file)
      known.set(file, record);
    const problem = problemFor(file, reason, record);
    if (reported.get(file) !== reason) {
      reported.set(file, reason);
      try {
        Promise.resolve(reportUnusable(structuredClone(problem))).catch(() => {});
      } catch {
        // The problem is still returned to the caller.
      }
    }
    return problem;
  };
  const persist = async (file, envelope, { quarantineInvalid = true, tries } = {}) => {
    try {
      validateEnvelope(envelope, secrets);
    } catch (error) {
      if (quarantineInvalid) {
        records.delete(file);
        aside.add(file);
        reportProblem(file, error.code || 'invalid_decision', envelope.record);
      }
      throw error;
    }
    try {
      await saveEnvelope(file, envelope, onStage, tries);
    } catch (error) {
      if (error.saveMayHaveCommitted) {
        records.delete(file);
        aside.add(file);
      }
      reportProblem(
        file,
        error.saveMayHaveCommitted ? 'save_uncertain' : 'save_failed',
        envelope.record,
      );
      const failure = new BoxRecordError('save_failed');
      failure.reportReason = error.saveMayHaveCommitted ? 'save_uncertain' : 'save_failed';
      throw failure;
    }
    records.set(file, envelope);
    aside.delete(file);
    reported.delete(file);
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
      Promise.resolve(send(structuredClone(box), structuredClone(action))).catch(() =>
        reportFailure(box, action),
      );
    } catch {
      reportFailure(box, action);
    }
  };
  const apply = async (file, envelope, event, now, tries) => {
    const before = envelope.record;
    const masked =
      event?.reason === undefined
        ? event
        : { ...event, reason: maskText(String(event.reason), secrets) };
    let decision;
    try {
      decision = maskReasons(decide(structuredClone(before), masked, now), secrets);
    } catch {
      records.delete(file);
      aside.add(file);
      reportProblem(file, 'decision_failed', before);
      fail('decision_failed');
    }
    if (
      !decision ||
      !plain(decision.record) ||
      decision.record.dispatchId !== before.dispatchId ||
      decision.record.claimAttempt !== before.claimAttempt ||
      decision.record.provider !== before.provider ||
      decision.record.boxName !== before.boxName ||
      before.givenUpCreates.some((name) => !decision.record.givenUpCreates.includes(name))
    ) {
      records.delete(file);
      aside.add(file);
      reportProblem(file, 'identity_or_history_changed', before);
      fail('identity_or_history_changed');
    }
    try {
      if (decision.action) noSecrets(decision.action, secrets);
    } catch (error) {
      records.delete(file);
      aside.add(file);
      reportProblem(file, error.code || 'invalid_decision', before);
      throw error;
    }
    const updated = { version: BOX_RECORD_VERSION, record: decision.record };
    await persist(file, updated, { tries });
    if (decision.action)
      handoff(
        { dispatchId: before.dispatchId, provider: before.provider, boxName: before.boxName },
        decision.action,
      );
    return structuredClone(decision);
  };
  return {
    start(now) {
      return serial(async () => {
        if (started || closed) fail('store_already_started');
        const names = await readdir(folder);
        for (const name of names.filter((one) => TEMP.test(one)))
          await unlink(join(folder, name)).catch(() => {});
        const files = names.filter((name) => FILE.test(name)).sort();
        const problems = [];
        const loaded = [];
        for (const name of files) {
          const file = join(folder, name);
          try {
            const envelope = await readEnvelope(file, secrets);
            const r = envelope.record;
            if (fileFor(r.dispatchId) !== file) fail('identity_mismatch');
            loaded.push([file, envelope]);
          } catch (error) {
            if (error.code === 'ENOENT') {
              aside.add(file);
              problems.push(reportProblem(file, 'unreadable'));
              continue;
            }
            if (!(error instanceof BoxRecordError)) throw error;
            aside.add(file);
            problems.push(reportProblem(file, error.code, error.record));
          }
        }
        let saveFailed = false;
        let savedOpen = 0;
        for (const [file, envelope] of loaded) {
          try {
            if (envelope.record.closed) records.set(file, envelope);
            else {
              await apply(file, envelope, { type: 'restarted' }, now);
              savedOpen++;
            }
          } catch (error) {
            if (!(error instanceof BoxRecordError)) throw error;
            if (error.code === 'save_failed') saveFailed = true;
            records.delete(file);
            aside.add(file);
            problems.push(reportProblem(file, error.reportReason || error.code, envelope.record));
          }
        }
        started = true;
        if (saveFailed && savedOpen === 0) fail('no_box_saved');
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
        if (aside.has(file)) fail('record_unavailable');
        let previous = records.get(file);
        if (!previous) {
          try {
            previous = await readEnvelope(file, secrets);
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        }
        if (previous) {
          if (!previous.record.closed || previous.record.lostWork)
            fail('prior_record_open_or_lost_work');
          if (
            previous.record.dispatchId !== dispatchId ||
            claimAttempt <= previous.record.claimAttempt ||
            // DKT-700: names given up at one provider mean nothing at another.
            (previous.record.provider === provider &&
              previous.record.givenUpCreates.some((name) => !givenUpCreates.includes(name)))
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
        await persist(file, { version: BOX_RECORD_VERSION, record }, { quarantineInvalid: false });
        return structuredClone(record);
      });
    },
    /**
     * Takes put-aside boxes back, all of them or only the one of this dispatch. Stop its calls first.
     * Reason `removed` in the answer: the file is gone and the store no longer knows this box.
     */
    retry(now, dispatchId) {
      return serial(async () => {
        ensureOpen();
        const only = dispatchId === undefined ? null : fileFor(dispatchId);
        const problems = [];
        for (const file of [...aside].filter((one) => !only || one === only).sort()) {
          let envelope;
          try {
            envelope = await readEnvelope(file, secrets, 1);
            if (fileFor(envelope.record.dispatchId) !== file) fail('identity_mismatch');
            if (envelope.record.closed) {
              records.set(file, envelope);
              aside.delete(file);
              reported.delete(file);
            } else {
              await apply(file, envelope, { type: 'restarted' }, now, 1);
            }
          } catch (error) {
            if (error.code === 'ENOENT') {
              records.delete(file);
              // Somebody removed this one file. With the whole folder away, the box is still ours.
              const folderThere = await access(folder).then(
                () => true,
                () => false,
              );
              if (folderThere) {
                aside.delete(file);
                reported.delete(file);
                problems.push(problemFor(file, 'removed', known.get(file)));
              } else problems.push(reportProblem(file, 'unreadable'));
              continue;
            }
            if (!(error instanceof BoxRecordError)) throw error;
            records.delete(file);
            aside.add(file);
            problems.push(
              reportProblem(
                file,
                error.reportReason || error.code,
                envelope?.record || error.record,
              ),
            );
          }
        }
        return problems;
      });
    },
    addKnownSecret(value) {
      if (typeof value !== 'string' || value.trim().length < 16) fail('invalid_secret');
      secrets.push(value.trim());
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
