import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '../../src/domain/workflow/engine.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ stress: true });
});
afterEach(() => h.close());

describe('DKT-247 workflow state reads', () => {
  it('includes one item workflow state in get_item and get_context', async () => {
    const spy = vi.spyOn(engine, 'evaluate');
    const item = expectOk(await h.call('get_item', { id: 'RCP-1' })).structured.item as Record<
      string,
      unknown
    >;
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    const context = expectOk(await h.call('get_context', { id: 'RCP-1' })).structured
      .context as Record<string, unknown>;
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(item.workflow_state).toMatchObject({ definition: { id: 'docket-default', version: 1 } });
    expect(context.workflow_state).toMatchObject({
      definition: { id: 'docket-default', version: 1 },
    });
  });

  it('evaluates at most one state for each of 50 returned search rows', async () => {
    const spy = vi.spyOn(engine, 'evaluate');
    try {
      const rows = expectOk(await h.call('search_items', { project: 'STR', limit: 50 })).structured
        .items as { workflow_state?: unknown }[];
      expect(rows).toHaveLength(50);
      expect(rows.every((row) => row.workflow_state !== undefined)).toBe(true);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(50);
    } finally {
      spy.mockRestore();
    }
  });

  it('includes states only for the digest rows it returns', async () => {
    const spy = vi.spyOn(engine, 'evaluate');
    try {
      const digest = expectOk(await h.call('get_digest', { project: 'STR' })).structured as Record<
        string,
        unknown
      >;
      const section = digest.workflow_state as {
        total: number;
        rows: { id: string; state: unknown }[];
      };
      expect(section.rows.length).toBeGreaterThan(0);
      expect(section.rows.length).toBeLessThanOrEqual(50);
      expect(section.rows.every((row) => row.id && row.state)).toBe(true);
      expect(spy.mock.calls.length).toBe(section.rows.length);
    } finally {
      spy.mockRestore();
    }
  });
});
