/**
 * DKT-366: the collector reads merge-queue entries and exits (Mergify's
 * `queued` label and GitHub's native queue) and changed lines from the PR
 * query it already makes. The two Mergify fixtures are recorded from
 * eps5000/docket with the collector's own field list (PR bodies blanked).
 * Docket has never used GitHub's native queue, so that node is built from the
 * GraphQL schema's AddedToMergeQueueEvent and RemovedFromMergeQueueEvent.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { githubPrRecord } from '@docket/shared';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const lib = (file: string) =>
  import(/* @vite-ignore */ pathToFileURL(join(root, 'tools', 'docket-sync', 'lib', file)).href);
const {
  CHANGED_QUERY,
  MAIN_BACKFILL_VERSION,
  MAX_QUEUE_EVENTS,
  OPEN_QUERY,
  collectWith,
  toRecord,
} = await lib('github.mjs');
const { forServer } = await lib('runner.mjs');

type Node = Record<string, unknown> & {
  timelineItems?: { pageInfo?: { hasNextPage: boolean }; nodes: unknown[] };
};
const recorded = JSON.parse(
  readFileSync(
    join(root, 'server', 'tests', 'fixtures', 'github', 'dkt366-queue-prs.json'),
    'utf8',
  ),
) as Record<string, Node>;
const labeledOnce = recorded['735']!;
const requeued = recorded['743']!;
const repo = 'eps5000/docket';

const nativeQueue: Node = {
  ...labeledOnce,
  number: 9001,
  headRefName: 'dev/DKT-9001-native',
  additions: 12,
  deletions: 0,
  timelineItems: {
    pageInfo: { hasNextPage: false },
    nodes: [
      { __typename: 'AddedToMergeQueueEvent', createdAt: '2026-12-10T05:00:00Z' },
      { __typename: 'RemovedFromMergeQueueEvent', createdAt: '2026-12-10T05:05:00Z' },
      { __typename: 'AddedToMergeQueueEvent', createdAt: '2026-12-10T05:06:00Z' },
      { __typename: 'RemovedFromMergeQueueEvent', createdAt: '2026-12-10T05:20:00Z' },
    ],
  },
};

const facts = (node: Node) => {
  const record = toRecord(repo, node, 'main');
  expect(githubPrRecord.safeParse(record).success).toBe(true);
  return record as { additions?: number; deletions?: number; queue_events?: unknown[] };
};
const entries = (events: { kind: string }[]) => events.filter((e) => e.kind === 'entered').length;

describe('queue facts in the PR record', () => {
  it('reads a Mergify label on, off and merge as one entry and one exit with their times', () => {
    const record = facts(labeledOnce);
    expect(record.additions).toBe(631);
    expect(record.deletions).toBe(36);
    expect(record.queue_events).toEqual([
      { kind: 'entered', at: '2026-12-10T01:44:07.000Z', source: 'mergify_label' },
      { kind: 'left', at: '2026-12-10T01:59:51.000Z', source: 'mergify_label' },
    ]);
  });

  it('reads a dequeue and re-queue as two entries, ignoring the dequeued label', () => {
    const record = facts(requeued);
    const events = record.queue_events as { kind: string; source: string }[];
    expect(entries(events)).toBe(2);
    expect(entries(events) - 1).toBe(1); // the dequeue count DKT-367 derives
    expect(events.every((e) => e.source === 'mergify_label')).toBe(true);
    expect(record.additions).toBe(413);
    expect(record.deletions).toBe(21);
  });

  it("reads GitHub's native queue events the same way", () => {
    expect(facts(nativeQueue).queue_events).toEqual([
      { kind: 'entered', at: '2026-12-10T05:00:00.000Z', source: 'github_queue' },
      { kind: 'left', at: '2026-12-10T05:05:00.000Z', source: 'github_queue' },
      { kind: 'entered', at: '2026-12-10T05:06:00.000Z', source: 'github_queue' },
      { kind: 'left', at: '2026-12-10T05:20:00.000Z', source: 'github_queue' },
    ]);
  });

  it('sends changed lines with an empty event list for a PR that never queued', () => {
    const record = facts({
      ...labeledOnce,
      timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] },
    });
    expect(record).toMatchObject({ additions: 631, deletions: 36, queue_events: [] });
  });

  it('marks the facts not collected when they cannot all be trusted', () => {
    const page = (nodes: unknown[], hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
    for (const node of [
      { ...labeledOnce, timelineItems: page(labeledOnce.timelineItems!.nodes, true) },
      { ...labeledOnce, timelineItems: undefined },
      { ...labeledOnce, additions: undefined },
      { ...labeledOnce, deletions: -1 },
      {
        ...labeledOnce,
        timelineItems: page([{ __typename: 'AddedToMergeQueueEvent', createdAt: 'soon' }]),
      },
    ]) {
      // Null in all three tells Docket to drop any facts it stored earlier.
      expect(facts(node)).toMatchObject({ additions: null, deletions: null, queue_events: null });
    }
  });
});

describe('the PR query', () => {
  it('asks for changed lines and the four queue event types in both PR reads', () => {
    for (const query of [OPEN_QUERY, CHANGED_QUERY]) {
      expect(query).toContain('additions deletions');
      expect(query).toContain(
        `timelineItems(first:${MAX_QUEUE_EVENTS},itemTypes:[LABELED_EVENT,UNLABELED_EVENT,ADDED_TO_MERGE_QUEUE_EVENT,REMOVED_FROM_MERGE_QUEUE_EVENT])`,
      );
      // totalCount ignores itemTypes on GitHub, so truncation is read from pageInfo.
      expect(query).toContain('pageInfo{hasNextPage}');
    }
  });

  it('collects the facts without spending another request, and revisits older PRs once', async () => {
    let graphql = 0;
    const gh = {
      authStatus: async () => {},
      graphql: async (query: string) => {
        graphql += 1;
        return {
          data: {
            rateLimit: { remaining: 4900, resetAt: '2026-12-10T08:00:00Z' },
            repository: {
              defaultBranchRef: { name: 'main' },
              pullRequests: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: query === OPEN_QUERY ? [] : [labeledOnce, requeued],
              },
            },
          },
        };
      },
    };
    const run = (backfillVersion: number, mappings: Record<string, unknown> = {}) =>
      collectWith(
        gh,
        {
          state: {
            repos: {
              [repo]: {
                since: '2026-12-10T00:00:00Z',
                main_backfill: { version: backfillVersion, phase: 'done', cursor: null, mappings },
              },
            },
          },
          settings: { enabled: true, repos: [{ repo, projects: ['DKT'] }] },
          log: () => {},
          signal: undefined,
        },
        () => Date.parse('2026-12-10T06:00:00Z'),
      );
    const current = await run(MAIN_BACKFILL_VERSION);
    expect(graphql).toBe(2); // open + changed, as before DKT-366
    const prs = current.records.filter((r: { kind: string }) => r.kind === 'pr');
    expect(
      prs.map((r: { number: number; queue_events: unknown[] }) => [
        r.number,
        r.queue_events.length,
      ]),
    ).toEqual([
      [735, 2],
      [743, 4],
    ]);
    // An installation that finished the version-2 backfill re-reads its history
    // once, so PRs merged before this collector also get their queue facts.
    // It keeps the batch commits version 2 learned and goes straight to the
    // apply pass, so an old Mergify-merged PR never goes out without its main
    // SHA (a fresh map pass would send null and overwrite Docket's stored one).
    const batch = {
      numbers: [735],
      sha: 'b'.repeat(40),
      merged_at: '2026-12-10T01:59:23Z',
      default_branch: 'main',
    };
    graphql = 0;
    const upgraded = await run(2, { '735': batch });
    expect(graphql).toBe(3); // open + changed + one apply page
    const sent = upgraded.records.find((r: { number?: number }) => r.number === 735);
    expect(sent).toMatchObject({ merged_sha: batch.sha, additions: 631 });
    expect(upgraded.state.repos[repo].main_backfill).toMatchObject({
      version: MAIN_BACKFILL_VERSION,
      phase: 'done',
      mappings: { '735': batch },
    });
  });
});

describe('sending to Docket', () => {
  const all = {
    githubCiFields: true,
    githubDeliveryCi: true,
    githubDecisionMain: true,
    githubQueueFacts: true,
  };

  it('sends the facts only to a server that advertises them', () => {
    const record = toRecord(repo, labeledOnce, 'main');
    expect(forServer(record, 'github', all)).toBe(record);
    const older = forServer(record, 'github', { ...all, githubQueueFacts: false });
    for (const field of ['additions', 'deletions', 'queue_events'])
      expect(older).not.toHaveProperty(field);
    expect(older).toMatchObject({ base_branch: 'main', default_branch: 'main' });
  });

  it('sends the not-collected marker only to a server that advertises the facts', () => {
    const record = toRecord(repo, { ...labeledOnce, timelineItems: undefined }, 'main');
    expect(forServer(record, 'github', all)).toMatchObject({
      additions: null,
      deletions: null,
      queue_events: null,
    });
    const older = forServer(record, 'github', { ...all, githubQueueFacts: false });
    expect(older).not.toHaveProperty('additions');
    expect(older).not.toHaveProperty('queue_events');
  });

  it('never sends part of the facts', () => {
    const partial = { ...toRecord(repo, labeledOnce, 'main') };
    delete partial.queue_events;
    const sent = forServer(partial, 'github', { ...all, githubDeliveryCi: false });
    expect(sent).not.toHaveProperty('additions');
    expect(sent).not.toHaveProperty('deletions');
  });
});
