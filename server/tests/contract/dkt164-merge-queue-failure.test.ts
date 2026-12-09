import type { SyncIngestBody } from '@docket/shared';
import { afterEach, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const REPO = 'acme/web-app';
let d: Domain;

afterEach(() => d?.cleanup());

function start() {
  d = startDomain({ seed: false });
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
  d.services.sync.ingest(d.server.runtime.write, 'github', {
    records: records as unknown as SyncIngestBody['records'],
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
  return d.rows<{ summary: string }>(
    "SELECT summary FROM events WHERE type = 'github.merge_queue_health_changed' ORDER BY seq",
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
  ingest(batch(101, 'failed'), batch(102, 'failed'));
  expect(transitions()).toHaveLength(1);
  ingest(batch(103, 'passed'));
  ingest(batch(103, 'passed'));
  expect(transitions()).toHaveLength(2);
});
