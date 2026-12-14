import { CSRF_HEADER_NAME } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ORIGIN, parseSetCookies, ownerReady } from '../integration/harness.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.close();
});

async function owner() {
  const app = h.server.app;
  const unlock = await app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const csrf = cookies.docket_csrf!.value;
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${csrf}`;
  return async (method: string, path: string, body?: unknown) => {
    const response = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie,
        ...(method === 'GET'
          ? {}
          : { 'content-type': 'application/json', [CSRF_HEADER_NAME]: csrf }),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

async function ticket(title: string) {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Task',
        title,
        status: 'planning',
        outcome_md: title,
        acceptance: ['The shared part declaration is checked.'],
      }),
    ).structured.item as { id: string }
  ).id;
}

describe('DKT-463 append-only shared parts', () => {
  it('refuses the flag on kinds that cannot name members, on owner create and update', async () => {
    const api = await owner();
    const key = 'file:src/ledger.ts';
    const refusedCreate = await api('POST', '/api/projects/RCP/shared-parts', {
      key,
      append_only: true,
    });
    expect(refusedCreate.status).toBe(400);
    expect(JSON.stringify(refusedCreate.body)).toContain('table: or model:');

    const created = await api('POST', '/api/projects/RCP/shared-parts', { key });
    expect(created.status).toBe(200);
    const part = created.body.part as { id: string; version: number };
    const refusedUpdate = await api('PATCH', `/api/shared-parts/${part.id}`, {
      expected_version: part.version,
      append_only: true,
    });
    expect(refusedUpdate.status).toBe(400);
    expect(JSON.stringify(refusedUpdate.body)).toContain('table: or model:');
    const listed = await api('GET', '/api/projects/RCP/shared-parts');
    expect(listed.status).toBe(200);
    expect(
      (listed.body.parts as { key: string; append_only: boolean }[]).find((p) => p.key === key),
    ).toMatchObject({ append_only: false });
  });

  it('refuses a bare declaration through MCP and the owner route, naming a member key', async () => {
    const api = await owner();
    const created = await api('POST', '/api/projects/RCP/shared-parts', {
      key: 'model:Ledger',
      paths: ['src/ledger.ts'],
    });
    expect(created.status).toBe(200);
    const part = created.body.part as { id: string; version: number };
    const marked = await api('PATCH', `/api/shared-parts/${part.id}`, {
      expected_version: part.version,
      append_only: true,
    });
    const id = await ticket('Declare ledger');
    const change = { part: 'model:Ledger', change: 'add' };
    const error = expectToolError(
      await h.call('declare_shared_changes', { id, changes: [change] }),
      'validation',
    );
    expect(error.message).toContain('model:Ledger.<ticket>');
    expect(marked.status).toBe(200);
    expect((marked.body.part as { append_only: boolean }).append_only).toBe(true);
    const ownerError = await api('PUT', `/api/items/${id}/shared`, { changes: [change] });
    expect(ownerError.status).toBe(400);
    expect(JSON.stringify(ownerError.body)).toContain('model:Ledger.<ticket>');
    expectOk(
      await h.call('declare_shared_changes', {
        id,
        changes: [{ part: 'model:Ledger.dkt463', change: 'add' }],
      }),
    );
  });

  it('reports a preexisting in-flight bare declaration as a problem with the fix', async () => {
    const api = await owner();
    const created = await api('POST', '/api/projects/RCP/shared-parts', { key: 'model:Ledger' });
    expect(created.status).toBe(200);
    const part = created.body.part as { id: string; version: number };
    const id = await ticket('Legacy bare ledger');
    expectOk(
      await h.call('declare_shared_changes', {
        id,
        changes: [{ part: 'model:Ledger', change: 'change' }],
      }),
    );
    ownerReady(h.server.runtime, id);
    const marked = await api('PATCH', `/api/shared-parts/${part.id}`, {
      expected_version: part.version,
      append_only: true,
    });
    const context = expectOk(await h.call('get_context', { id, budget: 'large' })).structured
      .context as {
      problems: { kind: string; fix: string }[];
    };
    expect(context.problems).toContainEqual(
      expect.objectContaining({
        kind: 'append_only_bare',
        fix: expect.stringContaining('model:Ledger.<ticket>'),
      }),
    );
    expect(marked.status).toBe(200);
  });

  it('requires add operations so distinct ledger members remain parallel', async () => {
    const api = await owner();
    const created = await api('POST', '/api/projects/RCP/shared-parts', {
      key: 'model:Ledger',
      append_only: true,
    });
    expect(created.status).toBe(200);
    const first = await ticket('First ledger entry');
    const second = await ticket('Second ledger entry');
    for (const change of ['change', 'remove']) {
      const error = expectToolError(
        await h.call('declare_shared_changes', {
          id: first,
          changes: [{ part: 'model:Ledger.first', change }],
        }),
        'validation',
      );
      expect(error.message).toContain('add');
      const ownerError = await api('PUT', `/api/items/${first}/shared`, {
        changes: [{ part: 'model:Ledger.first', change }],
      });
      expect(ownerError.status).toBe(400);
      expect(JSON.stringify(ownerError.body)).toContain('add');
    }
    expectOk(
      await h.call('declare_shared_changes', {
        id: first,
        changes: [{ part: 'model:Ledger.first', change: 'add' }],
      }),
    );
    ownerReady(h.server.runtime, first);
    const other = expectOk(
      await h.call('declare_shared_changes', {
        id: second,
        changes: [{ part: 'model:Ledger.second', change: 'add' }],
      }),
    ).structured as { overlaps: { with: { id: string }; outcome: string; reason: string }[] };
    expect(other.overlaps).toContainEqual(
      expect.objectContaining({
        with: expect.objectContaining({ id: first }),
        outcome: 'parallel',
        reason: 'different_members',
      }),
    );
  });
});
