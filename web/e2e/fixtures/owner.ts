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
import type { McpAgent } from './mcp';

/** Move each item from Planning to Ready as the owner. */
export async function ownerReady(...ids: string[]): Promise<void> {
  return ownerStatus('ready', ...ids);
}

/** Put a synthetic item in a specific owner-controlled state for a UI journey. */
export async function ownerStatus(status: 'planning' | 'ready', ...ids: string[]): Promise<void> {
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
        data: { expected_version: item.version, status },
        headers: { 'x-docket-csrf': csrf ?? '', origin: baseURL },
      });
      expect(res.status(), `the owner moves ${id} to ${status}: ${await res.text()}`).toBe(200);
    }
  } finally {
    await api.dispose();
  }
}

/** Release an explicit owner status override so the workflow engine can advance it. */
export async function ownerClearStatusPin(...ids: string[]): Promise<void> {
  const api = await request.newContext({ baseURL });
  try {
    if (PROTECTED) {
      const res = await api.post('/api/session/unlock', { data: { key: ownerKey() } });
      expect(res.status(), await res.text()).toBe(200);
    }
    const boot = await api.get('/api/bootstrap');
    const name = boot.headers()['x-docket-csrf-cookie'] ?? 'docket_csrf';
    const csrf = (await api.storageState()).cookies.find((c) => c.name === name)?.value;
    for (const id of ids) {
      const res = await api.delete(`/api/items/${id}/status-pin`, {
        headers: { 'x-docket-csrf': csrf ?? '', origin: baseURL },
      });
      expect(res.status(), `clear ${id}'s status pin: ${await res.text()}`).toBe(200);
    }
  } finally {
    await api.dispose();
  }
}

/** Answer an agent's question through the real owner route. */
export async function ownerAnswer(
  itemId: string,
  questionId: string,
  option: string,
): Promise<void> {
  const api = await request.newContext({ baseURL });
  try {
    if (PROTECTED) {
      const unlock = await api.post('/api/session/unlock', { data: { key: ownerKey() } });
      expect(unlock.status(), await unlock.text()).toBe(200);
    }
    const boot = await api.get('/api/bootstrap');
    const name = boot.headers()['x-docket-csrf-cookie'] ?? 'docket_csrf';
    const csrf = (await api.storageState()).cookies.find((cookie) => cookie.name === name)?.value;
    // DKT-656: the answer names the version read, as the owner's pages do.
    const read = await api.get(`/api/items/${itemId}/questions?open=${questionId}`);
    expect(read.status(), await read.text()).toBe(200);
    const { set } = (await read.json()) as {
      set: { questions: { id: string; version: number }[] } | null;
    };
    const version = set?.questions.find((q) => q.id === questionId)?.version;
    const answer = await api.post(`/api/items/${itemId}/answer`, {
      data: {
        question_id: questionId,
        ...(version === undefined ? {} : { expected_version: version }),
        option,
      },
      headers: { 'x-docket-csrf': csrf ?? '', origin: baseURL },
    });
    expect(answer.status(), `the owner answers ${questionId}: ${await answer.text()}`).toBe(200);
  } finally {
    await api.dispose();
  }
}

/**
 * Change a saved answer through the real owner route (DKT-668), with the
 * version the set reads now, as another tab would.
 */
export async function ownerChangeAnswer(
  itemId: string,
  questionId: string,
  option: string,
): Promise<void> {
  const api = await request.newContext({ baseURL });
  try {
    if (PROTECTED) {
      const unlock = await api.post('/api/session/unlock', { data: { key: ownerKey() } });
      expect(unlock.status(), await unlock.text()).toBe(200);
    }
    const boot = await api.get('/api/bootstrap');
    const name = boot.headers()['x-docket-csrf-cookie'] ?? 'docket_csrf';
    const csrf = (await api.storageState()).cookies.find((cookie) => cookie.name === name)?.value;
    const read = await api.get(`/api/items/${itemId}/questions?open=${questionId}`);
    expect(read.status(), await read.text()).toBe(200);
    const { set } = (await read.json()) as {
      set: { questions: { id: string; version: number }[] };
    };
    const version = set.questions.find((q) => q.id === questionId)!.version;
    const changed = await api.post(`/api/questions/${questionId}/answer`, {
      data: { expected_version: version, option },
      headers: { 'x-docket-csrf': csrf ?? '', origin: baseURL },
    });
    expect(changed.status(), `the owner changes ${questionId}: ${await changed.text()}`).toBe(200);
  } finally {
    await api.dispose();
  }
}

/** A synthetic new epic completes the real owner planning decision. */
export async function ownerApprovePlanning(
  agent: McpAgent,
  epic: string,
  runId: string,
  form: Record<string, unknown>,
  option: string,
): Promise<void> {
  const asked = await agent.call('ask_owner', {
    id: epic,
    run_id: runId,
    question: 'Does this planning record match your intent?',
    context: 'The planner prepared the next planning record.',
    why_it_matters: 'Build must follow the owner-approved plan.',
    options: [
      {
        label: option,
        description: 'Confirm this planning record.',
        consequences: 'Planning can continue.',
        recommended: true,
      },
      {
        label: 'Request changes',
        description: 'Send the planner back.',
        consequences: 'Planning stays open.',
      },
    ],
    recommendation_reason: 'The record matches the stated outcome.',
    gap: {
      kind: 'non_action',
      category: 'work_scope',
      choice: 'Approve planning.',
      boundary: 'Only the owner decides.',
    },
    form,
  });
  expect(asked.isError, asked.text).toBe(false);
  await ownerAnswer(epic, asked.structured.question_id as string, option);
  const read = await agent.call('get_item', { id: epic, run_id: runId });
  expect(read.isError, read.text).toBe(false);
}
