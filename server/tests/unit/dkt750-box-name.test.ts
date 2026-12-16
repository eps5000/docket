import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BOX_INSTANCE, BOX_NAME, boxName, dispatchOfBox } from '@docket/shared';
import { describe, expect, it } from 'vitest';
// @ts-expect-error The host runner is intentionally shipped as JavaScript.
import * as boxes from '../../../tools/docket-chats/lib/workers/boxes.mjs';
// @ts-expect-error The host runner is intentionally shipped as JavaScript.
import * as sweep from '../../../tools/docket-chats/lib/workers/box-sweep.mjs';
import { SecretStore, loadConfig } from '../../src/config.js';
import { tempDir } from '../helpers.js';

// DKT-750: box names carry the Docket instance (docs/decisions/DKT-750.md).
const HERE = 'k3q7m2xa';
const THERE = 'z7z7z7z7';
/** A real dispatch ID: `dp_` and a ULID. The letters-only one is the longest name. */
const ULID = 'dp_01KCV2X9P4T7GQ0M5N8R3S6W1Y';
const LETTERS = `dp_${'Z'.repeat(26)}`;
const IDS = [ULID, LETTERS, 'dp_box', 'dp_01K9AbC_d', 'dp_A_B', 'dp_x9', 'dp_a_', 'dp__a'];

describe('box names (DKT-750)', () => {
  it('carry the instance, and a real dispatch is the ULID in lower case', () => {
    expect(boxName(ULID, HERE)).toBe('docket-k3q7m2xa-01kcv2x9p4t7gq0m5n8r3s6w1y');
    expect(boxName('dp_box', HERE)).toBe('docket-k3q7m2xa--b-o-x');
    expect(BOX_NAME.test(boxName(ULID, HERE))).toBe(true);
  });

  it('stay within the provider’s 63 characters: a real one is 42 at most, 63 is the limit', () => {
    expect(boxName(LETTERS, HERE)).toHaveLength(42);
    const at63 = `dp_${'A'.repeat(47)}`;
    expect(boxName(at63, HERE)).toHaveLength(63);
    expect(BOX_NAME.test(boxName(at63, HERE))).toBe(true);
    expect(() => boxName(`dp_${'A'.repeat(48)}`, HERE)).toThrow();
    expect(BOX_NAME.test(`docket-${'a'.repeat(57)}`)).toBe(false);
    expect(boxes.boxName(at63, HERE)).toHaveLength(63);
    expect(() => boxes.boxName(`dp_${'A'.repeat(48)}`, HERE)).toThrow();
  });

  it('give back their dispatch only for their own instance', () => {
    for (const id of IDS) {
      expect(dispatchOfBox(boxName(id, HERE), HERE)).toBe(id);
      expect(dispatchOfBox(boxName(id, HERE), THERE)).toBeNull();
    }
    for (const name of [
      'docket-dp--box', // before DKT-750
      'docket-k3q7m2xa-',
      'docket-k3q7m2x-box',
      'docket-k3q7m2xa-A',
      'docket-k3q7m2xa--1',
      'somebody-else',
    ])
      expect(dispatchOfBox(name, HERE)).toBeNull();
    expect(() => boxName('dp_box', 'K3Q7M2XA')).toThrow();
    expect(() => boxName('box', HERE)).toThrow();
  });

  it('are the same in Docket and in the runner, which keeps its own copy', () => {
    for (const id of IDS) {
      const name = boxName(id, HERE);
      expect(boxes.boxName(id, HERE)).toBe(name);
      expect(sweep.dispatchOfBox(name, HERE)).toBe(id);
      expect(sweep.dispatchOfBox(name, THERE)).toBeNull();
      expect(boxes.readBoxName(name)).toEqual({ instance: HERE, dispatchId: id });
    }
    expect(boxes.readBoxName('docket-dp--box')).toEqual({ older: true });
    expect(boxes.readBoxName('somebody-else')).toBeNull();
  });
});

describe('the instance id (DKT-750)', () => {
  const store = (dataDir: string) => new SecretStore(loadConfig({}, { dataDir }));

  it('is made once in the secrets folder and kept', () => {
    const tmp = tempDir('dkt750-id-');
    const other = tempDir('dkt750-other-');
    try {
      const id = store(tmp.dir).instanceId();
      expect(BOX_INSTANCE.test(id)).toBe(true);
      expect(store(tmp.dir).instanceId()).toBe(id);
      expect(store(other.dir).instanceId()).not.toBe(id);
    } finally {
      tmp.cleanup();
      other.cleanup();
    }
  });

  it('is never replaced when its file holds something else: a new id would orphan every box', () => {
    const tmp = tempDir('dkt750-bad-');
    try {
      mkdirSync(join(tmp.dir, 'secrets'), { recursive: true });
      const file = join(tmp.dir, 'secrets', 'instance-id');
      for (const held of ['NOT-AN-ID\n', '', '\n']) {
        writeFileSync(file, held);
        expect(() => store(tmp.dir)).toThrow(/instance-id/);
        expect(readFileSync(file, 'utf8')).toBe(held);
      }
    } finally {
      tmp.cleanup();
    }
  });
});
