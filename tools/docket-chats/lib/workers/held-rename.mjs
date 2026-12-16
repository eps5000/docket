// DKT-792: Windows refuses to replace or read a file while another program has it open, such as a
// virus scanner, the search indexer or a backup. Every runner file replaced by rename goes through
// this one rule: which errors mean "held", and for how long they are tried again.
import fs from 'node:fs';
import { rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

export const HELD_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);
/** How long a held file is tried again before the error goes to the caller. */
export const HELD_WAIT_MS = 2_000;
export const HELD_PAUSE_MS = 20;
const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * Whether a refused operation is tried again: a held code, inside the bound, at most `tries` times.
 * On Linux these codes are a real permission fault, so a rename fails at once (`anyPlatform` false).
 */
export function heldAgain(error, started, attempt, { tries = Infinity, anyPlatform = false } = {}) {
  return (
    (anyPlatform || process.platform === 'win32') &&
    HELD_CODES.includes(error?.code) &&
    attempt < tries &&
    performance.now() - started < HELD_WAIT_MS
  );
}

export async function renameHeld(from, to, tries) {
  const started = performance.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (!heldAgain(error, started, attempt, { tries })) throw error;
      await delay(HELD_PAUSE_MS);
    }
  }
}

/** The same rule for a synchronous caller: it waits on this thread, only while the file is held. */
export function renameHeldSync(from, to) {
  const started = performance.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (!heldAgain(error, started, attempt)) throw error;
      Atomics.wait(pause, 0, 0, HELD_PAUSE_MS);
    }
  }
}
