/** Strict sync field shapes extracted from 19403f9:shared/src/api/sync.ts and types.ts. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { githubPrRecord } from '@docket/shared';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tool = (file: string) =>
  import(/* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-sync/lib', file)).href);
const { createRunner, forServer } = await tool('runner.mjs');
const { createDocket } = await tool('docket.mjs');
const { openStore } = await tool('store.mjs');

const iso = z.iso.datetime({ offset: true });
const oldWorkflowRun = z.strictObject({
  phase: z.enum(['pr_head', 'combined', 'main']),
  run_id: z.number().int().positive(),
  attempt: z.number().int().positive(),
  head_sha: z.string().regex(/^[0-9a-f]{40}$/i),
  status: z.enum(['pending', 'passed', 'failed']),
  observed_at: iso,
});
const oldPr = z.strictObject({
  key: z.string().max(300),
  kind: z.literal('pr'),
  repo: z.string().max(140),
  number: z.number().int().positive(),
  title: z.string().max(300),
  head_branch: z.string().max(255),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  head_sha: z.string().nullable(),
  merged_at: iso.nullable(),
  ci: z.enum(['passed', 'failed', 'pending', 'none']),
  opened_at: iso,
  remote_updated_at: iso,
  related_keys: z.array(z.string().max(30)).max(40),
  workflow_runs: z.array(oldWorkflowRun).max(3).optional(),
  merged_sha: z.string().nullable().optional(),
});
const oldUsageRun = z.strictObject({
  ok: z.boolean(),
  partial: z.boolean().optional(),
  error: z.string().optional(),
  interval_ms: z.number().int(),
});

const at = '2026-11-23T12:00:00.000Z';
const pr = () => ({
  key: 'acme/web#7',
  kind: 'pr',
  repo: 'acme/web',
  number: 7,
  title: 'GF-7',
  head_branch: 'dev/GF-7',
  state: 'open',
  draft: false,
  head_sha: 'a'.repeat(40),
  merged_at: null,
  ci: 'pending',
  opened_at: at,
  remote_updated_at: at,
  related_keys: ['GF-7'],
  workflow_runs: [
    {
      phase: 'pr_head',
      run_id: 90,
      attempt: 1,
      head_sha: 'a'.repeat(40),
      status: 'pending',
      observed_at: at,
      started_at: at,
      completed_at: at,
      jobs: { total: 1, completed: 0, running: 1, partial: false, names: ['CI'] },
    },
  ],
  // DKT-168's grouped attempt facts are newer than 19403f9.
  delivery_ci: {
    missing: 'none',
    attempts: [
      {
        phase: 'pr_head',
        run_id: 90,
        attempt: 1,
        head_sha: 'a'.repeat(40),
        outcome: 'passed',
        observed_at: at,
        created_at: at,
        terminal_at: at,
        jobs_observed_at: at,
        jobs_complete: true,
        first_job_started_at: at,
        last_job_completed_at: at,
      },
    ],
  },
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'docket-sync-compat-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('docket-sync against the 19403f9 contract', () => {
  it('withholds main-position fields until the server advertises support', () => {
    const record = { ...pr(), base_branch: 'main', default_branch: 'main' };
    const old = forServer(record, 'github', {
      githubCiFields: false,
      githubDeliveryCi: false,
      githubDecisionMain: false,
    });
    expect(old).not.toHaveProperty('base_branch');
    expect(old).not.toHaveProperty('default_branch');
    expect(oldPr.safeParse(old).success).toBe(true);
    const current = forServer(record, 'github', {
      githubCiFields: true,
      githubDeliveryCi: true,
      githubDecisionMain: true,
    });
    expect(current).toMatchObject({ base_branch: 'main', default_branch: 'main' });
  });

  it('withholds DKT-366 queue facts until the server advertises them', () => {
    const record = {
      ...pr(),
      additions: 10,
      deletions: 2,
      queue_events: [{ kind: 'entered', at, source: 'mergify_label' }],
    };
    const none = {
      githubCiFields: false,
      githubDeliveryCi: false,
      githubDecisionMain: false,
      githubQueueFacts: false,
    };
    const old = forServer(record, 'github', none);
    for (const field of ['additions', 'deletions', 'queue_events'])
      expect(old).not.toHaveProperty(field);
    expect(oldPr.safeParse(old).success).toBe(true);
    // A server from before DKT-366 advertises the other three, not this one.
    const beforeDkt366 = forServer(record, 'github', {
      githubCiFields: true,
      githubDeliveryCi: true,
      githubDecisionMain: true,
      githubQueueFacts: false,
    });
    expect(beforeDkt366).not.toHaveProperty('queue_events');
    expect(githubPrRecord.safeParse(beforeDkt366).success).toBe(true);
    const current = forServer(record, 'github', { ...none, githubQueueFacts: true });
    expect(current).toMatchObject({ additions: 10, deletions: 2, queue_events: [{ at }] });
    expect(githubPrRecord.safeParse(current).success).toBe(true);
  });

  it('requires a positive capability signal before sending newer PR fields', async () => {
    let version = '0.2.1-dev.28+g19403f9'; // Observed installed 19403f9 image.
    let advertised: Record<string, boolean> | null = null;
    const probe = createDocket({
      baseUrl: 'http://127.0.0.1:7420',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            server_version: version,
            ...(advertised ? { sync_capabilities: advertised } : {}),
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    });
    const posted: unknown[] = [];
    const accepted: number[] = [];
    const store = openStore(dir);
    const source = {
      name: 'github',
      intervalMs: 60_000,
      enabled: () => true,
      collect: ({ state }: { state: { n?: number } }) => ({
        records: [pr()],
        state: { n: (state.n ?? 0) + 1 },
      }),
    };
    const docket = {
      readSource: async () => ({ settings: {} }),
      syncCapabilities: probe.syncCapabilities,
      post: async (_name: string, body: { records: unknown[] }) => {
        posted.push(...body.records);
        const count = !advertised
          ? body.records.filter((record) => oldPr.safeParse(record).success).length
          : body.records.length;
        accepted.push(count);
        return { accepted: count, changed: count, ignored: body.records.length - count };
      },
      reader: () => ({ get: async () => ({}) }),
    };
    const runner = createRunner({ docket, sources: [source], store, log: () => {} });
    expect(await runner.once()).toEqual({ github: 'ran' });
    expect(accepted).toEqual([1]);
    expect(oldPr.safeParse(posted[0]).success).toBe(true);
    expect(posted[0]).not.toHaveProperty('delivery_ci');
    expect(githubPrRecord.safeParse(posted[0]).success).toBe(true);
    expect(store.source('github').state).toEqual({ n: 1 });

    version = '0.3.1-dev.98+g7ab3f85';
    advertised = {
      github_workflow_details: true,
      github_delivery_ci: false,
      usage_run_metadata: true,
    };
    expect(await runner.once()).toEqual({ github: 'ran' });
    expect(accepted).toEqual([1, 1]);
    expect(posted[1]).not.toHaveProperty('delivery_ci');
    expect(posted[1]).toHaveProperty('workflow_runs.0.jobs');
    expect(githubPrRecord.safeParse(posted[1]).success).toBe(true);
    expect(store.source('github').state).toEqual({ n: 2 });

    advertised.github_delivery_ci = true;
    expect(await runner.once()).toEqual({ github: 'ran' });
    expect(posted[2]).toHaveProperty('delivery_ci', pr().delivery_ci);
    expect(posted[2]).toHaveProperty('workflow_runs.0.jobs');
    expect(githubPrRecord.safeParse(posted[2]).success).toBe(true);
    expect(oldPr.safeParse(posted[2]).success).toBe(false);
    expect(store.source('github').state).toEqual({ n: 3 });
  });

  it('shows the old strict usage run and treats a failed capability read as old', async () => {
    expect(oldUsageRun.safeParse({ ok: true, partial: false, interval_ms: 300_000 })).toMatchObject(
      { success: true },
    );
    expect(
      oldUsageRun.safeParse({
        ok: true,
        interval_ms: 300_000,
        coverage_complete: true,
        backlog_files: 0,
      }).success,
    ).toBe(false);
    const probe = createDocket({
      baseUrl: 'http://127.0.0.1:7420',
      fetchImpl: async () => {
        throw new Error('detection unavailable');
      },
    });
    expect(await probe.syncCapabilities()).toEqual({
      usageRunMetadata: false,
      githubCiFields: false,
      githubDeliveryCi: false,
      githubDecisionMain: false,
      githubQueueFacts: false,
      githubQueueCancellation: false,
      githubDeployments: false,
      githubRateFacts: false,
      reason: 'capability_read_failed',
    });
    const unknown = createDocket({
      baseUrl: 'http://127.0.0.1:7420',
      fetchImpl: async () => new Response(JSON.stringify({ server_version: 'unrecognized' })),
    });
    expect(await unknown.syncCapabilities()).toEqual({
      usageRunMetadata: false,
      githubCiFields: false,
      githubDeliveryCi: false,
      githubDecisionMain: false,
      githubQueueFacts: false,
      githubQueueCancellation: false,
      githubDeployments: false,
      githubRateFacts: false,
      reason: 'server_capability_absent',
    });
  });

  it('reports an absent cleanup source once as unavailable while audit still posts', async () => {
    const events: string[] = [];
    const posted: string[] = [];
    let cleanupCollects = 0;
    const source = (name: string) => ({
      name,
      intervalMs: 60_000,
      enabled: () => true,
      collect: () => {
        if (name === 'resource-cleanup') cleanupCollects += 1;
        return { records: [{ key: name }], state: { sent: true } };
      },
    });
    const store = openStore(dir);
    const runner = createRunner({
      docket: {
        readSource: async (name: string) => (name === 'resource-cleanup' ? null : { settings: {} }),
        post: async (name: string) => {
          posted.push(name);
          return { accepted: 1, changed: 1, ignored: 0 };
        },
        reader: () => ({ get: async () => ({}) }),
      },
      sources: [source('resource-cleanup'), source('orca-audit')],
      store,
      log: (event: string, fields: unknown) => events.push(`${event} ${JSON.stringify(fields)}`),
    });
    expect(await runner.once()).toEqual({ 'resource-cleanup': 'unavailable', 'orca-audit': 'ran' });
    expect(await runner.once()).toEqual({ 'resource-cleanup': 'unavailable', 'orca-audit': 'ran' });
    expect(events.filter((line) => line.startsWith('source_unavailable'))).toHaveLength(1);
    expect(store.source('resource-cleanup').last_error).toBe('source_unavailable');
    expect(store.source('resource-cleanup').records_sent).toBe(0);
    expect(cleanupCollects).toBe(0);
    expect(posted).toEqual(['orca-audit', 'orca-audit']);
  });
});
