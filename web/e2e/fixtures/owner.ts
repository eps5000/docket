/**
 * The owner's move to Ready (DKT-60 FR-303). With no Workflow notes, which is
 * the sample seed, only the owner moves work from Planning to Ready: an
 * agent's `set_status ready` is `ready_owner_only`. Specs that need an item
 * Ready move it here through the real owner route (`PATCH /api/items/:id`).
 *
 * It opens its own request context, so helpers without a page can call it;
 * in protected mode it unlocks first (fixtures/unlock.ts).
 */
import { expect, request } from '@playwright/test';
import { baseURL } from '../container';
import { ownerKey } from './container';
import { PROTECTED } from './unlock';

/** Move each item from Planning to Ready as the owner. */
export async function ownerReady(...ids: string[]): Promise<void> {
  const api = await request.newContext({ baseURL });
  try {
    if (PROTECTED) {
      const res = await api.post('/api/session/unlock', { data: { key: ownerKey() } });
      expect(res.status(), await res.text()).toBe(200);
    }
    const boot = await api.get('/api/bootstrap');
    // The cookie's name follows the instance (a hint header names it); docket_csrf on 7420.
    const name = boot.headers()['x-docket-csrf-cookie'] ?? 'docket_csrf';
    const csrf = (await api.storageState()).cookies.find((c) => c.name === name)?.value;
    for (const id of ids) {
      const got = await api.get(`/api/items/${id}`);
      expect(got.status(), await got.text()).toBe(200);
      const { item } = (await got.json()) as { item: { version: number } };
      const res = await api.patch(`/api/items/${id}`, {
        data: { expected_version: item.version, status: 'ready' },
        headers: { 'x-docket-csrf': csrf ?? '', origin: baseURL },
      });
      expect(res.status(), `the owner moves ${id} to Ready: ${await res.text()}`).toBe(200);
    }
  } finally {
    await api.dispose();
  }
}
