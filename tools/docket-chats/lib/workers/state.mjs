import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renameHeldSync } from './held-rename.mjs';

/** Private, atomically replaced custody record. A corrupt record must stop starts. */
export function createWorkerState(home, requestedId) {
  const folder = resolve(home, 'workers');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, 'state.json');
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    data = {
      version: 1,
      runner_id: requestedId || randomUUID(),
      claims: [],
      pending_heartbeat: null,
    };
  }
  if (data.version !== 1 || typeof data.runner_id !== 'string' || !Array.isArray(data.claims))
    throw new Error('Worker custody state is invalid');
  if (requestedId && requestedId !== data.runner_id)
    throw new Error('Runner ID differs from private custody state');
  const claims = new Map();
  for (const claim of data.claims) {
    if (!/^dp_[A-Za-z0-9_]+$/.test(claim?.id) || claims.has(claim.id))
      throw new Error('Worker custody claim is invalid');
    claims.set(claim.id, claim);
  }
  function save() {
    const bytes = JSON.stringify({
      version: 1,
      runner_id: data.runner_id,
      claims: [...claims.values()],
      pending_heartbeat: data.pending_heartbeat || null,
      // DKT-527: what the box sweep learnt, by provider and box name.
      ...(data.sweep ? { sweep: data.sweep } : {}),
    });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx' });
      // DKT-792: tried again while another program holds state.json. If it still fails, the caller
      // gets the error; memory keeps the change and the next save writes the full state.
      renameHeldSync(temporary, file);
    } catch (error) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // A temporary file that can't go now stays; the caller's error is the one that counts.
      }
      throw error;
    }
  }
  if (!claims.size && data.claims.length === 0) save();
  return {
    runnerId: data.runner_id,
    claims: () => [...claims.values()],
    put(claim) {
      claims.set(claim.id, claim);
      save();
    },
    delete(id) {
      claims.delete(id);
      save();
    },
    pendingHeartbeat: () => data.pending_heartbeat || null,
    setPendingHeartbeat(body) {
      data.pending_heartbeat = body;
      save();
    },
    /** DKT-527: copies; setSweep saves the whole map. */
    sweep: () => structuredClone(data.sweep || {}),
    setSweep(boxes) {
      data.sweep = boxes;
      save();
    },
    clearPendingHeartbeat() {
      data.pending_heartbeat = null;
      save();
    },
  };
}
