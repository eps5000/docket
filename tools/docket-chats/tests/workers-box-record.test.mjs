import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideBox } from '../lib/workers/box-state.mjs';
import {
  BoxRecordError,
  boxRecordPath,
  createBoxRecord,
  readBoxRecord,
  readBoxRecords,
  writeBoxRecord,
} from '../lib/workers/box-record.mjs';

const provider = 'fake';
const name = 'docket-dp--crash';
const identity = { provider, name, dispatchId: 'dp_crash' };
const seed = () => ({
  ...createBoxRecord(identity),
  createdBody: { dispatch_id: 'dp_crash', event: 'created', box_name: name },
  deletedBody: { dispatch_id: 'dp_crash', event: 'deleted', box_name: name, box_hours: 1 },
  endBody: { outcome: 'ended', reason: 'Done' },
});

async function json(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}
async function saveJson(path, value) {
  await writeFile(path, JSON.stringify(value));
}

class Crash extends Error {}

// A fresh call constructs every dependency from disk. No adapter, loop, or in-memory
// provider fact survives a simulated process death.
async function runFromDisk(dir, crashAt = 0) {
  const records = join(dir, 'records');
  const providerPath = join(dir, 'provider.json');
  const docketPath = join(dir, 'docket.json');
  let writes = 0;
  const markers = [];
  const snapshots = [];
  const persist = async (r) =>
    writeBoxRecord(records, r, {
      afterSavedWrite(saved) {
        writes++;
        snapshots.push(saved);
        if (saved.wakePending && !saved.heartbeatHandled) markers.push('wake saved');
        if (saved.heartbeatHandled) markers.push('wake handled');
        if (writes === crashAt) throw new Crash(`after saved write ${writes}`);
      },
    });
  let r;
  let recoveredRunning = false;
  try {
    r = await readBoxRecord(records, provider, name);
    recoveredRunning = r.phase === 'running' || r.action?.kind === 'launch';
  } catch (error) {
    if (!(error instanceof BoxRecordError) || !error.message.includes('ENOENT')) throw error;
    r = seed();
    await persist(r);
  }
  for (let step = 0; step < 120; step++) {
    if (r.phase === 'closed' && r.want === 'ended')
      return { writes, markers, snapshots, record: r };
    if (recoveredRunning && r.action?.kind === 'launch') {
      const boxes = await json(providerPath, {});
      r = decideBox(r, {
        type: 'result',
        outcome: boxes[name]?.work ? 'done' : 'not_done',
      }).record;
      await persist(r);
      continue;
    }
    if (recoveredRunning && r.phase === 'running') {
      recoveredRunning = false;
      r = decideBox(r, { type: 'agent_exited' }).record;
      await persist(r);
      continue;
    }
    if (r.wakePending && !r.heartbeatHandled) {
      r = { ...r, heartbeatHandled: true };
      await persist(r);
    }
    if (!r.action) {
      const event =
        r.phase === 'running'
          ? { type: r.generation === 0 ? 'park' : 'end' }
          : r.phase === 'closed'
            ? { type: 'wake' }
            : { type: 'pulse', now: 1_000_000 + step };
      const next = decideBox(r, event).record;
      if (JSON.stringify(next) === JSON.stringify(r)) throw new Error(`inert ${r.phase}`);
      r = next;
      await persist(r); // intent precedes every paid or destructive call
      continue;
    }
    const kind = r.action.kind;
    const boxes = await json(providerPath, {});
    const docket = await json(docketPath, { reserved: false, reports: {}, ended: false });
    let event = { type: 'result', outcome: 'done' };
    if (kind === 'claim') {
      docket.reserved = true;
      await saveJson(docketPath, docket);
    } else if (kind === 'create') {
      docket.creates ??= {};
      docket.creates[r.generation] = (docket.creates[r.generation] ?? 0) + 1;
      await saveJson(docketPath, docket);
      boxes[name] ??= { work: null };
      await saveJson(providerPath, boxes);
    } else if (kind === 'launch') {
      boxes[name].work = `work-${r.generation}`;
      await saveJson(providerPath, boxes);
      docket.workStarted ??= [];
      if (!docket.workStarted.includes(boxes[name].work)) docket.workStarted.push(boxes[name].work);
      await saveJson(docketPath, docket);
    } else if (kind === 'confirm_exit') {
      event = { type: 'exit', state: 'confirmed' };
    } else if (kind === 'prove_work') {
      docket.origin ??= [];
      if (boxes[name]?.work && !docket.origin.includes(boxes[name].work))
        docket.origin.push(boxes[name].work);
      await saveJson(docketPath, docket);
      event = { type: 'work', state: 'safe' };
    } else if (kind === 'delete') {
      assert.ok(!boxes[name]?.work || docket.origin?.includes(boxes[name].work));
      delete boxes[name];
      await saveJson(providerPath, boxes);
    } else if (kind === 'list') {
      event = { type: 'list', presence: boxes[name] ? 'present' : 'absent' };
    } else if (kind === 'report') {
      const { key, body, kind: reportKind } = r.pendingReport;
      const previous = docket.reports[key];
      if (previous) assert.deepEqual(previous, body);
      else docket.reports[key] = body;
      if (reportKind === 'deleted') docket.reserved = false;
      await saveJson(docketPath, docket);
      event = { type: 'report', status: 'accepted' };
    } else if (kind === 'end_dispatch') {
      docket.ended = true;
      await saveJson(docketPath, docket);
    } else if (!['reach', 'setup', 'restore', 'stop'].includes(kind)) {
      throw new Error(`unexpected action ${kind}`);
    }
    r = decideBox(r, event).record;
    await persist(r); // exact result follows the external effect
  }
  throw new Error('box lifecycle did not settle');
}

test('fresh disk-only executor recovers after every saved write through park, wake and end', async () => {
  const baseline = await mkdtemp(join(tmpdir(), 'dkt449-baseline-'));
  try {
    const clean = await runFromDisk(baseline);
    assert.ok(clean.writes > 20);
    assert.ok(clean.markers.includes('wake saved'));
    assert.ok(clean.markers.includes('wake handled'));
    for (let crashAt = 1; crashAt <= clean.writes; crashAt++) {
      const dir = await mkdtemp(join(tmpdir(), 'dkt449-crash-'));
      try {
        await assert.rejects(runFromDisk(dir, crashAt), Crash);
        const resumed = await runFromDisk(dir);
        const boxes = await json(join(dir, 'provider.json'), {});
        const docket = await json(join(dir, 'docket.json'), {});
        assert.equal(resumed.record.phase, 'closed', `write ${crashAt}`);
        assert.equal(resumed.record.slotReleased, true, `write ${crashAt}`);
        assert.equal(docket.ended, true, `write ${crashAt}`);
        assert.equal(docket.reserved, false, `write ${crashAt}`);
        assert.deepEqual(boxes, {}, `write ${crashAt}`);
        assert.deepEqual(docket.origin ?? [], docket.workStarted ?? [], `write ${crashAt}`);
        const saved = clean.snapshots[crashAt - 1];
        const oldWorkerEnds =
          saved.generation === 0 && (saved.phase === 'running' || saved.action?.kind === 'launch');
        assert.equal(Object.keys(docket.reports).length, oldWorkerEnds ? 2 : 4, `write ${crashAt}`);
        assert.ok(
          Object.values(docket.creates).every((count) => count === 1),
          `write ${crashAt}`,
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  } finally {
    await rm(baseline, { recursive: true, force: true });
  }
});

test('an unreadable or newer record means uncertain custody', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dkt449-version-'));
  try {
    await writeBoxRecord(dir, seed());
    const value = await readBoxRecord(dir, provider, name);
    assert.deepEqual(await readBoxRecords(dir), [value]);
    await assert.rejects(writeBoxRecord(dir, { ...value, version: 2 }), BoxRecordError);
    assert.deepEqual(await readBoxRecord(dir, provider, name), value);
    await writeFile(boxRecordPath(dir, provider, name), JSON.stringify({ ...value, version: 2 }));
    await assert.rejects(readBoxRecord(dir, provider, name), {
      name: 'BoxRecordError',
      uncertainCustody: true,
    });
    await writeFile(boxRecordPath(dir, provider, name), '{broken');
    await assert.rejects(readBoxRecord(dir, provider, name), {
      name: 'BoxRecordError',
      uncertainCustody: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
