import type { SyncIngestBody } from '@docket/shared';
import { afterEach, expect, it } from 'vitest';
import { publishGithubMergeQueueHealth } from '../../src/domain/sync.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, minutes, startDomain, type Domain } from '../us1-helpers.js';

const REPO = 'eps5000/docket';
let d: Domain;
let seen: Map<number, ReturnType<typeof batch>>;

afterEach(() => d?.cleanup());

function start() {
  d = startDomain({ seed: false });
  seen = new Map();
  addProject(d, 'GF');
  d.write(OWNER_ACTOR, (w, svc) => svc.sync.setGithub(w, { enabled: true }));
  const project = d.services.sync.github(d.read()).projects.find((row) => row.key === 'GF')!;
  d.write(OWNER_ACTOR, (w, svc) =>
    svc.sync.setGithubProject(w, {
      key: 'GF',
      github_repo: REPO,
      branch_rule: project.branch_rule,
      branch_exempt: project.branch_exempt,
    }),
  );
}

function batch(number: number, status: 'failed' | 'passed', job = 'server unit tests') {
  const at = d.clock.now().toISOString();
  return {
    kind: 'queue',
    key: `queue:${REPO}#${number}`,
    repo: REPO,
    number,
    head_branch: `mergify/merge-queue/night-${number}`,
    head_sha: number.toString(16).padStart(40, 'a'),
    run_id: 1000 + number,
    attempt: 1,
    status,
    failed_jobs: status === 'failed' ? [{ name: job, conclusion: 'failure' }] : [],
    completed_at: at,
    observed_at: at,
  };
}

function ingest(...records: ReturnType<typeof batch>[]) {
  for (const record of records) seen.set(record.number, record);
  d.services.sync.ingest(d.server.runtime.write, 'github', {
    records: [
      ...records,
      {
        kind: 'queue_inventory',
        key: `queue-inventory:${REPO}`,
        repo: REPO,
        numbers: [...seen.keys()].sort((a, b) => b - a).slice(0, 20),
        nonterminal_numbers: [],
        complete: true,
        at: d.clock.now().toISOString(),
      },
      {
        kind: 'repo',
        key: `repo:${REPO}`,
        repo: REPO,
        ok: true,
        error: null,
        at: d.clock.now().toISOString(),
      },
    ] as unknown as SyncIngestBody['records'],
    run: { ok: true, interval_ms: 60_000 },
  });
}

function problems() {
  const view = d.services.views.needsYou(d.read(), { scope: 'GF' });
  return [...view.problems, ...(view.agent_problems ?? [])].filter(
    (problem) => problem.kind === 'merge_queue_failure',
  );
}

function transitions() {
  return d.rows<{ summary: string; reason: string | null }>(
    "SELECT summary, json_extract(data, '$.clear_reason') AS reason FROM events WHERE type = 'github.merge_queue_health_changed' ORDER BY seq",
  );
}

it('raises one Problem after two distinct same-job queue failures', () => {
  start();
  ingest(batch(101, 'failed'));
  expect(problems()).toHaveLength(0);
  ingest(batch(101, 'failed'));
  expect(problems()).toHaveLength(0);
  ingest(batch(102, 'failed'));
  expect(problems()).toHaveLength(1);
  expect(problems()[0]?.reason).toContain('server unit tests');
  expect(problems()[0]?.explanation?.what).toContain('101');
  expect(problems()[0]?.explanation?.what).toContain('102');
});

it('names the job and recent runs and clears on a passing batch', () => {
  start();
  ingest(batch(101, 'failed'), batch(102, 'failed'));
  expect(problems()).toHaveLength(1);
  ingest(batch(103, 'passed'));
  expect(problems()).toHaveLength(0);
});

it('emits one event per failure and recovery transition', () => {
  start();
  ingest(batch(101, 'failed'), batch(102, 'failed'));
  const firstId = problems()[0]?.id;
  ingest(batch(101, 'failed'), batch(102, 'failed'));
  ingest(batch(103, 'failed'));
  expect(problems()[0]?.id).toBe(firstId);
  expect(transitions()).toHaveLength(1);
  ingest(batch(104, 'passed'));
  ingest(batch(104, 'passed'));
  expect(transitions()).toHaveLength(2);
  expect(transitions()[1]?.reason).toBe('passed');
  ingest(batch(105, 'failed'), batch(106, 'failed'));
  expect(problems()[0]?.id).not.toBe(firstId);
  expect(transitions()).toHaveLength(3);
});

it('requires consecutive failures of one job within one hour', () => {
  start();
  ingest(batch(101, 'failed'));
  d.clock.advance(minutes(61));
  ingest(batch(102, 'failed'));
  expect(problems()).toHaveLength(0);
  ingest(batch(103, 'failed', 'shared and web tests'));
  expect(problems()).toHaveLength(0);
  ingest(batch(104, 'failed'));
  expect(problems()).toHaveLength(0);
  ingest(batch(105, 'failed'));
  expect(problems()).toHaveLength(1);
});

it('counts a retried batch once and lets its passing attempt clear the Problem', () => {
  start();
  ingest(batch(101, 'failed'));
  ingest({ ...batch(101, 'failed'), run_id: 2001, attempt: 2 });
  expect(problems()).toHaveLength(0);
  ingest(batch(102, 'failed'));
  expect(problems()).toHaveLength(1);
  ingest({ ...batch(102, 'passed'), run_id: 2002, attempt: 2 });
  expect(problems()).toHaveLength(0);
});

it('clears the feed when the source stops reporting', () => {
  start();
  ingest(batch(101, 'failed'), batch(102, 'failed'));
  expect(problems()).toHaveLength(1);
  d.clock.advance(minutes(16));
  expect(problems()).toHaveLength(0);
  expect(publishGithubMergeQueueHealth(d.server.runtime.write, d.clock.now().toISOString())).toBe(
    true,
  );
  expect(transitions()).toHaveLength(2);
  expect(transitions()[1]?.reason).toBe('stale');
  expect(transitions()[1]?.summary).toContain('no longer current');
});

it('keeps a failure visible while a newer batch is pending', () => {
  start();
  ingest(batch(101, 'failed'), batch(102, 'failed'));
  expect(problems()).toHaveLength(1);
  d.services.sync.ingest(d.server.runtime.write, 'github', {
    records: [
      {
        kind: 'queue_inventory',
        key: `queue-inventory:${REPO}`,
        repo: REPO,
        numbers: [103, 102, 101],
        nonterminal_numbers: [103],
        complete: true,
        at: d.clock.now().toISOString(),
      },
      {
        kind: 'repo',
        key: `repo:${REPO}`,
        repo: REPO,
        ok: true,
        error: null,
        at: d.clock.now().toISOString(),
      },
    ] as SyncIngestBody['records'],
    run: { ok: true, interval_ms: 60_000 },
  });
  expect(problems()).toHaveLength(1);
  expect(transitions()).toHaveLength(1);
});

it('keeps the same Problem ID through a longer failure episode', () => {
  start();
  ingest(batch(101, 'failed'), batch(102, 'failed'));
  const id = problems()[0]?.id;
  d.clock.advance(minutes(40));
  ingest(batch(103, 'failed'), batch(104, 'failed'));
  expect(problems()[0]?.id).toBe(id);
  d.clock.advance(minutes(25));
  ingest(batch(105, 'failed'), batch(106, 'failed'));
  expect(problems()[0]?.id).toBe(id);
  expect(transitions()).toHaveLength(1);
});
