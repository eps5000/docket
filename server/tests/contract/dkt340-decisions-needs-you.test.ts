import { needsYouCount, type NeedsYouResponse } from '@docket/shared';
import { afterEach, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('keeps recorded decisions on /api/decisions without Needs You or for-you count', async () => {
  h = await startHarness();
  const request = (path: string) => h!.server.request(path);
  const beforeNeeds = (await (
    await request('/api/needs-you?scope=RCP')
  ).json()) as NeedsYouResponse;
  const beforeBootstrap = (await (await request('/api/bootstrap')).json()) as {
    counts: { for_you: number };
  };
  const record = expectOk(
    await h.call('publish_decision', {
      project: 'RCP',
      scope: { kind: 'project' },
      title: 'Recorded convention',
      decision: 'Use the agreed convention.',
      rationale: 'The agent recorded existing guidance.',
    }),
  ).structured.decision as { id: string };

  const decisions = (await (await request('/api/decisions?project=RCP')).json()) as {
    items: { id: string }[];
  };
  expect(decisions.items.some((decision) => decision.id === record.id)).toBe(true);

  const needs = (await (await request('/api/needs-you?scope=RCP')).json()) as NeedsYouResponse;
  expect(needs.project_decisions ?? []).toEqual([]);
  expect(needs.project_decision_groups ?? []).toEqual([]);
  expect(needs.owner_actions?.some((row) => row.sources.includes(record.id))).toBe(false);
  expect(needsYouCount(needs)).toBe(needsYouCount(beforeNeeds));
  const bootstrap = (await (await request('/api/bootstrap')).json()) as typeof beforeBootstrap;
  expect(bootstrap.counts.for_you).toBe(beforeBootstrap.counts.for_you);
  const digest = expectOk(await h.call('get_digest', { project: 'RCP' })).structured as {
    owner: { rows: { kind: string; text: string }[] };
  };
  expect(digest.owner.rows.some((row) => row.text.includes('Recorded convention'))).toBe(false);
});

it('keeps a concrete project rule proposal as a governance owner action', async () => {
  h = await startHarness();
  const published = expectOk(
    await h.call('publish_decision', {
      project: 'RCP',
      scope: { kind: 'project' },
      title: 'Import rule proposal',
      decision: 'Rule change: use CSV\nEffect: imports use one format',
      rationale: 'This changes project policy.',
    }),
  ).structured.decision as { id: string };
  const needs = (await (
    await h.server.request('/api/needs-you?scope=RCP')
  ).json()) as NeedsYouResponse;
  expect(needs.project_decisions ?? []).toEqual([]);
  expect(needs.owner_actions).toContainEqual(
    expect.objectContaining({
      kind: 'governance',
      sources: [published.id],
      action_text: 'Approve RCP rule use CSV (effect: imports use one format), or send it back.',
    }),
  );
  const digest = expectOk(await h.call('get_digest', { project: 'RCP' })).structured as {
    owner: { rows: { kind: string; text: string }[] };
  };
  expect(digest.owner.rows.some((row) => row.kind === 'governance')).toBe(true);
});
