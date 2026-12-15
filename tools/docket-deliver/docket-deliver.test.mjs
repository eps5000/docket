import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  advance,
  docketProfileMatches,
  livePort,
  pushArgs,
  queueStateFromChecks,
  selectBatch,
  selectChecks,
} from './docket-deliver.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);
const MERGED_AT = '2026-12-07T09:04:21Z';

test('live #720 plus-list title selects the batch for both member PRs', () => {
  const draft = {
    number: 720,
    title: 'merge queue: checking #718 + #717 together on main (ef01bba)',
    author: { login: 'app/mergify' },
    headRefName: 'mergify/merge-queue/ef01bba',
    headRefOid: A,
    baseRefName: 'main',
    state: 'OPEN',
  };
  for (const pr of [717, 718]) {
    assert.equal(selectBatch([draft], pr)?.number, 720);
    assert.deepEqual(selectBatch([draft], pr)?.included, [718, 717]);
  }
});

test('comma, single, stacked and merged title forms retain leading-list membership', () => {
  const draft = {
    number: 720,
    author: { login: 'app/mergify' },
    headRefName: 'mergify/merge-queue/ef01bba',
    state: 'OPEN',
  };
  for (const title of [
    'merge queue: checking #718, #717 on main (ef01bba)',
    'merge queue: merged #718, #717 together on main (ef01bba)',
    'merge queue: merged #718 + #717 together on main (ef01bba)',
  ]) {
    assert.deepEqual(selectBatch([{ ...draft, title }], 717)?.included, [718, 717]);
  }
  assert.deepEqual(
    selectBatch(
      [{ ...draft, title: 'merge queue: checking #718 on main (ef01bba), stacked on #717' }],
      718,
    )?.included,
    [718],
  );
  assert.equal(
    selectBatch(
      [{ ...draft, title: 'merge queue: checking #718 on main (ef01bba), stacked on #717' }],
      717,
    ),
    null,
  );
  assert.deepEqual(
    selectBatch([{ ...draft, title: 'merge queue: merged #718: DKT-354' }], 718)?.included,
    [718],
  );
});

test('unknown Mergify merge-queue title raises a named delivery error', async () => {
  const unknown = {
    number: 720,
    title: 'merge queue: checking batch #718 + #717 on main (ef01bba)',
    author: { login: 'app/mergify' },
    headRefName: 'mergify/merge-queue/ef01bba',
    state: 'OPEN',
  };
  const unrelated = {
    ...unknown,
    number: 721,
    title: 'merge queue: checking batch #999 on main (ef01bba)',
  };
  assert.equal(selectBatch([unrelated], 717), null);
  assert.equal(
    selectBatch([{ ...unrelated, title: 'merge queue: checking batch #7170 on main' }], 717),
    null,
  );
  assert.throws(() => selectBatch([unknown], 717), /unrecognized_batch_title/);
  const { port } = fake({ remote: async () => A, batch: async () => selectBatch([unknown], 717) });
  const outcome = await advance(request, port, { queued: true });
  assert.equal(outcome.state, 'held');
  assert.equal(outcome.reason, 'unrecognized_batch_title');
});

test('PR #603 selects its merged #604 batch, not the stacked #605 title mention', async () => {
  const prHead = '2fc534af2e5cd5105f78c98455da77cdde8abef7';
  const batchHead = '38d02692d8b2884dad5bc2b691156e4389f237e8';
  const mainHead = 'fd72004119297a4e111c4ebfc7251ba2b1213775';
  const tree = '811968af2fdf29f5b08a5153105a352b54a5f87d';
  // Titles and identities observed from the bounded GitHub #603 batch search.
  const candidates = [
    {
      number: 605,
      title: 'merge queue: checking #602 on main (bd90904), stacked on #603',
      author: { login: 'app/mergify' },
      headRefName: 'mergify/merge-queue/6000eedfff',
      headRefOid: '92ad514b010f35f72182585fbb50248207064d01',
      baseRefName: 'main',
      state: 'OPEN',
    },
    {
      number: 604,
      title:
        'merge queue: merged #603: DKT-298: Keep merged batch proof across duplicate check runs',
      author: { login: 'app/mergify' },
      headRefName: 'mergify/merge-queue/a96066ade1',
      headRefOid: batchHead,
      baseRefName: 'main',
      state: 'MERGED',
      mergeCommit: { oid: mainHead },
      mergedAt: '2026-12-07T15:20:06Z',
    },
  ];
  const batch = selectBatch(candidates, 603);
  assert.equal(batch.number, 604);
  assert.deepEqual(batch.included, [603]);
  const replay = {
    ...request,
    task: 'DKT-299',
    branch: 'eps5000/dkt-298-implementer',
    head: prHead,
    pr: 603,
  };
  const { port } = fake({
    local: async () => ({ repo: replay.repo, branch: replay.branch, head: prHead, clean: true }),
    remote: async () => prHead,
    pull: async () => ({
      number: 603,
      head: prHead,
      branch: replay.branch,
      base: 'main',
      state: 'MERGED',
      draft: false,
      mergeCommit: batchHead,
    }),
    batch: async () => batch,
    checks: async () => ({ build: 'SUCCESS', e2e: 'SUCCESS', 'full-suite': 'SUCCESS' }),
    main: async () => ({ sha: mainHead, tree }),
    commit: async (sha) => ({ sha, tree }),
  });
  const outcome = await advance(replay, port, { queued: true });
  assert.equal(outcome.state, 'done');
  assert.equal(outcome.evidence.batch.number, 604);
  assert.equal(outcome.evidence.main.sha, mainHead);
});

test('batch #744 proves both member PRs but excludes its base and an unrelated merge', async () => {
  const base = '983ae3b86b6d37cd2b18e5ecd1f42ec7ca538320';
  const first = '0b467ca5a099a89765796d202f50f38d1864fca6';
  const head = '2b8962cee20b274ffbed63b81576f1fe6e8795b4';
  const landed = '18da74ad85d8cc987c93b9530663771cf490e70c';
  const unrelated = 'f5f1116e9e9b3efa4efb6e47aff45786ca3fbd69';
  const parents = new Map([
    [landed, [base, head]],
    [head, [first, unrelated]],
    [first, [base, '9acef82488cb4f478ab12e1877883854599e42ce']],
  ]);
  for (const [pr, mergeCommit, state, reason] of [
    [741, first, 'done', 'merged'],
    [739, head, 'done', 'merged'],
    [741, base, 'held', 'uncertain_merged_identity'],
    [741, unrelated, 'held', 'uncertain_merged_identity'],
  ]) {
    const replay = { ...request, task: 'DKT-363', pr };
    const { port } = fake({
      remote: async () => A,
      pull: async () => ({
        number: pr,
        head: A,
        branch: 'work',
        base: 'main',
        state: 'MERGED',
        draft: false,
        mergeCommit,
      }),
      batch: async () => ({
        number: 744,
        head,
        base: 'main',
        state: 'MERGED',
        included: [741, 739],
        mergeCommit: landed,
        mergedAt: MERGED_AT,
      }),
      main: async () => ({ sha: landed, tree: D }),
      commit: async (sha) => ({ sha, tree: D, parents: parents.get(sha) }),
    });
    const outcome = await advance(replay, port, { queued: true });
    assert.equal(outcome.state, state, `PR #${pr}, merge ${mergeCommit}`);
    assert.equal(outcome.reason, reason, `PR #${pr}, merge ${mergeCommit}`);
  }
});

test('two batches actually containing the same PR remain ambiguous', () => {
  const actual = {
    title: 'merge queue: merged #603: DKT-298',
    author: { login: 'app/mergify' },
    headRefName: 'mergify/merge-queue/a96066ade1',
    state: 'OPEN',
  };
  assert.throws(
    () =>
      selectBatch(
        [actual, { ...actual, title: 'merge queue: checking #602, #603 on main (bd90904)' }],
        603,
      ),
    /ambiguous_batch/,
  );
});

test('closed prior attempt and open retry select open batch', () => {
  const prior = {
    number: 706,
    title: 'merge queue: checking #703 on main (aaaaaaa)',
    author: { login: 'app/mergify' },
    headRefName: 'mergify/merge-queue/old',
    headRefOid: B,
    baseRefName: 'main',
    state: 'CLOSED',
  };
  const retry = {
    ...prior,
    number: 708,
    headRefName: 'mergify/merge-queue/retry',
    headRefOid: C,
    state: 'OPEN',
  };
  assert.equal(selectBatch([retry, prior], 703)?.number, 708);
  assert.equal(selectBatch([prior, retry], 703)?.number, 708);
});

test('newest closed attempt is selected when no batch is open', () => {
  const prior = {
    number: 706,
    title: 'merge queue: checking #703 on main (aaaaaaa)',
    author: { login: 'app/mergify' },
    headRefName: 'mergify/merge-queue/old',
    headRefOid: B,
    baseRefName: 'main',
    state: 'CLOSED',
  };
  assert.equal(selectBatch([prior, { ...prior, number: 708, headRefOid: C }], 703)?.number, 708);
});
const request = {
  repo: 'eps5000/docket',
  task: 'DKT-284',
  worktree: 'fake-worktree',
  branch: 'work',
  head: A,
  pr: 42,
  reviewRound: 'review-1',
  profile: { kind: 'mergify', queueChecks: ['build', 'e2e'], mergeCheck: 'full-suite' },
};

function fake(overrides = {}) {
  const calls = [];
  const port = {
    local: async () => ({ repo: request.repo, branch: request.branch, head: A, clean: true }),
    remote: async () => null,
    push: async () => {
      calls.push('push');
    },
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: 'OPEN',
      draft: false,
    }),
    checks: async (sha) => ({
      build: 'SUCCESS',
      e2e: 'SUCCESS',
      'full-suite': 'SUCCESS',
      url: `https://github.test/${sha}`,
    }),
    queueComment: async () => false,
    enqueue: async () => {
      calls.push('enqueue');
    },
    batch: async () => null,
    batchWorkflow: async () => null,
    queueState: async () => 'queued',
    remoteIsAncestor: async () => true,
    main: async () => ({ sha: C, tree: D }),
    commit: async (sha) => ({ sha, tree: D }),
    isOnMain: async () => true,
    baseIsAncestor: async () => true,
    ...overrides,
  };
  return { port, calls };
}

test('genuinely ambiguous open batches surface ambiguous_batch', async () => {
  const { port } = fake({
    remote: async () => A,
    batch: async () => {
      throw new Error('ambiguous_batch');
    },
  });
  const outcome = await advance(request, port, { queued: true });
  assert.equal(outcome.state, 'held');
  assert.equal(outcome.reason, 'ambiguous_batch');
});

test('deliberate delivery errors surface their code and safe message', async () => {
  for (const code of [
    'checks_not_bounded',
    'comments_not_bounded',
    'invalid_merge_time',
    'executable_missing',
  ]) {
    const { port } = fake({
      remote: async () => A,
      batch: async () => {
        throw new Error(code);
      },
    });
    const outcome = await advance(request, port, { queued: true });
    assert.equal(outcome.reason, code);
    assert.deepEqual(outcome.evidence, { message: code });
  }
  const unknown = fake({
    remote: async () => A,
    batch: async () => {
      throw new Error('sensitive host detail');
    },
  });
  const outcome = await advance(request, unknown.port, { queued: true });
  assert.equal(outcome.reason, 'host_read_or_write_failed');
  assert.deepEqual(outcome.evidence, {});
});

test('requeue window ignores a closed batch from before this round', async () => {
  const queuedAt = new Date(Date.now() - 60_000).toISOString();
  const prior = {
    number: 706,
    title: 'merge queue: checking #42 on main (aaaaaaa)',
    author: { login: 'app/mergify' },
    headRefName: 'mergify/merge-queue/old',
    headRefOid: B,
    baseRefName: 'main',
    state: 'CLOSED',
    createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
  };
  const candidates = [prior];
  const { port } = fake({
    remote: async () => A,
    batch: async (since) => selectBatch(candidates, 42, since),
  });
  const ledger = { queued: true, queuedAt };
  assert.equal((await advance(request, port, ledger)).reason, 'awaiting_batch');
  assert.equal(ledger.batchNumber, undefined);
  candidates.push({
    ...prior,
    number: 708,
    headRefName: 'mergify/merge-queue/retry',
    headRefOid: C,
    state: 'OPEN',
    createdAt: new Date().toISOString(),
  });
  assert.equal((await advance(request, port, ledger)).reason, 'awaiting_merge');
  assert.equal(ledger.batchNumber, 708);
});

test('one push, replay, queue, exact batch suite and resulting main', async () => {
  let remote = null;
  let comment = false;
  let merged = false;
  let batch = null;
  const { port, calls } = fake({
    remote: async () => remote,
    push: async () => {
      calls.push('push');
      remote = A;
    },
    queueComment: async () => comment,
    enqueue: async () => {
      calls.push('enqueue');
      comment = true;
    },
    batch: async () => batch,
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: merged ? 'MERGED' : 'OPEN',
      draft: false,
      mergeCommit: B,
    }),
  });
  const ledger = {};
  assert.equal((await advance(request, port, ledger)).state, 'waiting');
  assert.deepEqual(calls, ['push']);
  assert.equal((await advance(request, port, ledger)).state, 'waiting');
  assert.deepEqual(calls, ['push', 'enqueue']);
  assert.equal((await advance(request, port, ledger)).state, 'waiting');
  assert.deepEqual(calls, ['push', 'enqueue']);
  batch = { number: 99, head: B, state: 'OPEN', included: [42], base: 'main' };
  assert.equal((await advance(request, port, ledger)).state, 'waiting');
  merged = true;
  batch.state = 'MERGED';
  batch.mergeCommit = C;
  batch.mergedAt = MERGED_AT;
  const done = await advance(request, port, ledger);
  assert.equal(done.state, 'done');
  assert.equal(done.evidence.main.sha, C);
  assert.equal(done.evidence.main.tree, D);
  assert.equal(done.evidence.batch.head, B);
  assert.deepEqual(calls, ['push', 'enqueue']);
  assert.deepEqual(await advance(request, port, ledger), done);
});

test('closed #922 rebuilt as #923 follows the unchanged reviewed PR head', async () => {
  const reviewedHead = 'ef06b986'.padEnd(40, '0');
  const firstBatchHead = '7c5d0d31'.padEnd(40, '0');
  const rebuiltBatchHead = '960575f9'.padEnd(40, '0');
  const mergedMain = '453fbc8b'.padEnd(40, '0');
  const replay = { ...request, task: 'DKT-475', pr: 911, head: reviewedHead };
  let prState = 'OPEN';
  let candidates = [
    {
      number: 922,
      title: 'merge queue: checking #911 on main (old)',
      author: { login: 'app/mergify' },
      headRefName: 'mergify/merge-queue/old',
      headRefOid: firstBatchHead,
      baseRefName: 'main',
      state: 'OPEN',
    },
  ];
  const { port, calls } = fake({
    local: async () => ({
      repo: replay.repo,
      branch: replay.branch,
      head: reviewedHead,
      clean: true,
    }),
    remote: async () => reviewedHead,
    pull: async () => ({
      number: 911,
      head: reviewedHead,
      branch: replay.branch,
      base: 'main',
      state: prState,
      draft: false,
      mergeCommit: rebuiltBatchHead,
    }),
    batch: async (since) => selectBatch(candidates, 911, since),
    queueState: async () => 'queued',
    main: async () => ({ sha: mergedMain, tree: D }),
    commit: async (sha) => ({ sha, tree: D }),
  });
  const ledger = { queued: true, queuedAt: new Date(Date.now() - 60_000).toISOString() };
  assert.equal((await advance(replay, port, ledger)).reason, 'awaiting_merge');
  assert.equal(ledger.batchNumber, 922);
  candidates = [
    { ...candidates[0], state: 'CLOSED' },
    {
      ...candidates[0],
      number: 923,
      headRefName: 'mergify/merge-queue/rebuilt',
      headRefOid: rebuiltBatchHead,
    },
  ];
  assert.equal((await advance(replay, port, ledger)).reason, 'awaiting_merge');
  assert.equal(ledger.batchNumber, 923);
  assert.equal(ledger.batchHead, rebuiltBatchHead);
  prState = 'MERGED';
  candidates[1] = {
    ...candidates[1],
    state: 'MERGED',
    mergeCommit: { oid: mergedMain },
    mergedAt: MERGED_AT,
  };
  const result = await advance(replay, port, ledger);
  assert.equal(result.state, 'done');
  assert.equal(result.evidence.batch.number, 923);
  assert.deepEqual(calls, []);
});

test('a changed reviewed PR head still holds during a batch rebuild', async () => {
  const ledger = { queued: true, batchHead: B, batchNumber: 922 };
  const { port, calls } = fake({
    remote: async () => A,
    pull: async () => ({
      number: 42,
      head: C,
      branch: 'work',
      base: 'main',
      state: 'OPEN',
      draft: false,
    }),
    batch: async () => ({ number: 923, head: D, state: 'OPEN', included: [42], base: 'main' }),
  });
  const result = await advance(request, port, ledger);
  assert.equal(result.state, 'held');
  assert.equal(result.reason, 'pr_identity_changed');
  assert.equal(ledger.batchNumber, 922);
  assert.deepEqual(calls, []);
});

test('already merged PR without a ledger comment can prove its batch and resulting main', async () => {
  const { port, calls } = fake({
    remote: async () => A,
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: 'MERGED',
      draft: false,
      mergeCommit: B,
    }),
    batch: async (queuedAt) => {
      assert.equal(queuedAt, undefined);
      return {
        number: 901,
        head: B,
        base: 'main',
        state: 'MERGED',
        included: [42],
        mergeCommit: C,
        mergedAt: MERGED_AT,
      };
    },
  });
  const result = await advance(request, port, {});
  assert.equal(result.state, 'done');
  assert.equal(result.evidence.batch.number, 901);
  assert.deepEqual(calls, []);
});

test('an untracked merge without exact batch proof still holds without enqueueing', async () => {
  const { port, calls } = fake({
    remote: async () => A,
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: 'MERGED',
      draft: false,
      mergeCommit: B,
    }),
  });
  assert.equal((await advance(request, port, {})).reason, 'untracked_merge');
  assert.deepEqual(calls, []);
});

test('changed local or remote head holds before push', async () => {
  const local = fake({
    local: async () => ({ repo: request.repo, branch: 'work', head: B, clean: true }),
  });
  assert.equal((await advance(request, local.port, {})).reason, 'changed_head');
  assert.deepEqual(local.calls, []);
  const remote = fake({ remote: async () => B });
  assert.equal((await advance(request, remote.port, {})).reason, 'changed_remote_head');
  assert.deepEqual(remote.calls, []);
  const wrongPr = fake({
    pull: async () => ({ number: 43, branch: 'work', base: 'main', state: 'OPEN' }),
  });
  assert.equal((await advance(request, wrongPr.port, {})).reason, 'pr_identity_changed');
  assert.deepEqual(wrongPr.calls, []);
});

test('dirty worktree at the reviewed head names its paths and keeps the same round', async () => {
  const { port, calls } = fake({
    local: async () => ({
      repo: request.repo,
      branch: request.branch,
      head: request.head,
      clean: false,
      dirtyPaths: [' M tracked.txt', '?? throwaway.mjs'],
      dirtyCount: 2,
    }),
  });
  const outcome = await advance(request, port, {});
  assert.equal(outcome.reason, 'dirty_worktree');
  assert.deepEqual(outcome.evidence.paths, ['tracked.txt', 'throwaway.mjs']);
  assert.equal(outcome.evidence.count, 2);
  assert.match(outcome.nextAction, /same request/i);
  assert.deepEqual(calls, []);
});

test('dirty worktree evidence caps paths while retaining the full count', async () => {
  const lines = Array.from({ length: 14 }, (_, i) => `?? scratch-${i}.txt`);
  const { port } = fake({
    local: async () => ({
      repo: request.repo,
      branch: request.branch,
      head: request.head,
      clean: false,
      dirtyPaths: lines,
      dirtyCount: lines.length,
    }),
  });
  const outcome = await advance(request, port, {});
  assert.equal(outcome.reason, 'dirty_worktree');
  assert.equal(outcome.evidence.count, 14);
  assert.equal(outcome.evidence.paths.length, 10);
  assert.equal(outcome.evidence.paths[0], 'scratch-0.txt');
});

test('the live adapter retains Git status paths for tracked and untracked files', async () => {
  const worktree = mkdtempSync(join(tmpdir(), 'dkt722-deliver-'));
  const git = (...args) =>
    execFileSync('git', ['-C', worktree, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    git('init', '-b', 'work');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    git('remote', 'add', 'origin', 'https://github.com/eps5000/docket.git');
    writeFileSync(join(worktree, 'tracked.txt'), 'before');
    git('add', 'tracked.txt');
    git('commit', '-m', 'fixture');
    writeFileSync(join(worktree, 'tracked.txt'), 'after');
    writeFileSync(join(worktree, 'throwaway.mjs'), 'temporary');
    const local = await livePort({ ...request, worktree }).local();
    assert.equal(local.repo, request.repo);
    assert.equal(local.branch, 'work');
    assert.equal(local.clean, false);
    assert.equal(local.dirtyCount, 2);
    assert.deepEqual(local.dirtyPaths, [' M tracked.txt', '?? throwaway.mjs']);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test('local repo, branch and head mismatches have separate reasons and observed values', async () => {
  for (const [field, observed, reason, expectedKey, observedKey] of [
    ['repo', 'other/repo', 'changed_repo', 'expectedRepo', 'observedRepo'],
    ['branch', 'other-branch', 'changed_branch', 'expectedBranch', 'observedBranch'],
    ['head', B, 'changed_head', 'expectedHead', 'observedHead'],
  ]) {
    const local = { repo: request.repo, branch: request.branch, head: request.head, clean: true };
    local[field] = observed;
    const { port, calls } = fake({ local: async () => local });
    const outcome = await advance(request, port, {});
    assert.equal(outcome.reason, reason);
    assert.equal(outcome.evidence[expectedKey], request[field]);
    assert.equal(outcome.evidence[observedKey], observed);
    assert.deepEqual(calls, []);
  }
});

test('push carries an exact remote lease and a raced remote cannot be overwritten', async () => {
  assert.deepEqual(pushArgs(request, B), [
    'push',
    '--force-with-lease=refs/heads/work:' + B,
    'origin',
    `${A}:refs/heads/work`,
  ]);
  let remote = B;
  const { port, calls } = fake({
    remote: async () => remote,
    pull: async () => ({
      number: 42,
      head: B,
      branch: 'work',
      base: 'main',
      state: 'OPEN',
      draft: false,
    }),
    push: async (expected) => {
      calls.push('push');
      remote = C;
      if (remote !== expected)
        throw Object.assign(new Error('lease mismatch'), { code: 'lease_mismatch' });
    },
  });
  const outcome = await advance({ ...request, remoteBefore: B }, port, {});
  assert.equal(outcome.reason, 'changed_remote_head');
  assert.equal(remote, C);
  assert.deepEqual(calls, ['push']);
  const nonFastForward = fake({
    remote: async () => B,
    remoteIsAncestor: async () => false,
    pull: async () => ({
      number: 42,
      head: B,
      branch: 'work',
      base: 'main',
      state: 'OPEN',
      draft: false,
    }),
  });
  assert.equal(
    (await advance({ ...request, remoteBefore: B }, nonFastForward.port, {})).reason,
    'non_fast_forward_push',
  );
  assert.deepEqual(nonFastForward.calls, []);
});

test('failed and canceled checks hold; pending waits', async () => {
  for (const status of ['FAILURE', 'CANCELLED']) {
    const { port } = fake({
      remote: async () => A,
      checks: async () => ({ build: status, e2e: 'SUCCESS' }),
    });
    assert.equal((await advance(request, port, {})).reason, 'required_check_failed');
  }
  const { port } = fake({
    remote: async () => A,
    checks: async () => ({ build: 'PENDING', e2e: 'SUCCESS' }),
  });
  assert.equal((await advance(request, port, {})).state, 'waiting');
  const missing = fake({ remote: async () => A, checks: async () => ({ build: 'SUCCESS' }) });
  assert.equal((await advance(request, missing.port, {})).reason, 'required_check_missing');
});

test('dequeue, stale batch and uncertain merged identity hold', async () => {
  const ledger = {
    key: 'eps5000/docket:DKT-284:42:review-1',
    pushed: true,
    queued: true,
    batchHead: B,
    batchNumber: 99,
  };
  const missing = fake({ remote: async () => A });
  assert.equal((await advance(request, missing.port, ledger)).reason, 'dequeued_or_batch_missing');
  const beforeBatch = fake({ remote: async () => A, queueState: async () => 'dequeued' });
  assert.equal(
    (await advance(request, beforeBatch.port, { ...ledger, batchHead: undefined })).reason,
    'dequeued_before_batch',
  );
  const stale = fake({
    remote: async () => A,
    batch: async () => ({ number: 99, head: C, state: 'OPEN', included: [42], base: 'main' }),
  });
  assert.equal((await advance(request, stale.port, { ...ledger })).reason, 'changed_batch_head');
  const closed = fake({
    remote: async () => A,
    batch: async () => ({ number: 99, head: B, state: 'CLOSED', included: [42], base: 'main' }),
  });
  assert.equal(
    (await advance(request, closed.port, { ...ledger })).reason,
    'dequeued_or_batch_closed',
  );
  const uncertain = fake({
    remote: async () => A,
    batch: async () => ({
      number: 99,
      head: B,
      state: 'MERGED',
      included: [42],
      base: 'main',
      mergedAt: MERGED_AT,
    }),
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: 'MERGED',
      mergeCommit: B,
    }),
  });
  assert.equal(
    (await advance(request, uncertain.port, { ...ledger })).reason,
    'uncertain_merged_identity',
  );
  const noMergeTime = fake({
    remote: async () => A,
    batch: async () => ({
      number: 99,
      head: B,
      state: 'MERGED',
      included: [42],
      base: 'main',
      mergeCommit: C,
    }),
  });
  assert.equal(
    (await advance(request, noMergeTime.port, { ...ledger })).reason,
    'uncertain_batch_merge_time',
  );
  const mismatch = fake({
    remote: async () => A,
    batch: async () => ({
      number: 99,
      head: B,
      state: 'MERGED',
      included: [42],
      base: 'main',
      mergeCommit: C,
      mergedAt: MERGED_AT,
    }),
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: 'MERGED',
      mergeCommit: D,
    }),
  });
  assert.equal(
    (await advance(request, mismatch.port, { ...ledger })).reason,
    'uncertain_merged_identity',
  );
});

test('a failed closed batch gives evidence and a named same-round queue recovery', async () => {
  const ledger = {
    key: 'eps5000/docket:DKT-284:42:review-1',
    pushed: true,
    queued: true,
    queuedAt: '2026-12-15T07:00:00Z',
    batchHead: B,
    batchNumber: 99,
  };
  const closed = { number: 99, head: B, state: 'CLOSED', included: [42], base: 'main' };
  const { port, calls } = fake({
    remote: async () => A,
    batch: async (since) =>
      Date.parse(since) > Date.parse('2026-12-15T07:01:00Z') ? null : closed,
    checks: async (sha) =>
      sha === A
        ? { build: 'SUCCESS', e2e: 'SUCCESS' }
        : { build: 'SUCCESS', e2e: 'FAILURE', 'full-suite': 'SKIPPED' },
  });
  const held = await advance(request, port, ledger);
  assert.equal(held.reason, 'dequeued_or_batch_closed');
  assert.equal(held.evidence.batchNumber, 99);
  assert.equal(held.evidence.batchHead, B);
  assert.deepEqual(held.evidence.failedChecks, { e2e: 'FAILURE', 'full-suite': 'SKIPPED' });
  assert.match(held.nextAction, /queueRecovery/);
  assert.deepEqual(calls, []);

  const retry = await advance({ ...request, queueRecovery: 'unrelated-flake-1' }, port, ledger);
  assert.equal(retry.state, 'waiting');
  assert.equal(retry.reason, 'queued');
  assert.deepEqual(calls, ['enqueue']);
  assert.equal(ledger.queueRecoveryUsed, 'unrelated-flake-1');
  const replay = await advance({ ...request, queueRecovery: 'unrelated-flake-1' }, port, ledger);
  assert.equal(replay.reason, 'awaiting_batch');
  assert.deepEqual(calls, ['enqueue']);
});

test('a dequeue before any batch also needs an explicit named same-round retry', async () => {
  const ledger = { pushed: true, queued: true, queuedAt: '2026-12-15T07:00:00Z' };
  let state = 'dequeued';
  const { port, calls } = fake({
    remote: async () => A,
    queueState: async () => state,
    enqueue: async () => {
      calls.push('enqueue');
      state = 'queued';
    },
  });
  const held = await advance(request, port, ledger);
  assert.equal(held.reason, 'dequeued_before_batch');
  assert.match(held.nextAction, /queueRecovery/);
  assert.deepEqual(calls, []);
  const retry = await advance({ ...request, queueRecovery: 'queue-flake-1' }, port, ledger);
  assert.equal(retry.reason, 'queued');
  assert.deepEqual(calls, ['enqueue']);
  assert.equal(
    (await advance({ ...request, queueRecovery: 'queue-flake-1' }, port, ledger)).reason,
    'awaiting_batch',
  );
  assert.deepEqual(calls, ['enqueue']);
});

test('a queue recovery name cannot be reused and a merged PR cannot be requeued', async () => {
  const closedBatch = { number: 99, head: B, state: 'CLOSED', included: [42], base: 'main' };
  const failureKey = `99:${B}`;
  for (const [prState, used, expectedReason] of [
    ['OPEN', ['flake-1'], 'queue_recovery_used'],
    ['MERGED', [], 'dequeued_or_batch_closed'],
  ]) {
    const { port, calls } = fake({
      remote: async () => A,
      batch: async () => closedBatch,
      pull: async () => ({
        number: 42,
        head: A,
        branch: 'work',
        base: 'main',
        state: prState,
        draft: false,
      }),
    });
    const ledger = {
      pushed: true,
      queued: true,
      batchHead: B,
      batchNumber: 99,
      queueFailureReported: failureKey,
      queueRecoveriesUsed: used,
    };
    const outcome = await advance({ ...request, queueRecovery: 'flake-1' }, port, ledger);
    assert.equal(outcome.reason, expectedReason);
    assert.deepEqual(calls, []);
  }
});

test('denied access holds without a mutation', async () => {
  const { port, calls } = fake({
    remote: async () => {
      throw Object.assign(new Error('denied'), { code: 'denied' });
    },
  });
  assert.equal((await advance(request, port, {})).reason, 'denied_access');
  assert.deepEqual(calls, []);
});

test('same round cannot change head or merge profile', async () => {
  const { port } = fake({ remote: async () => A });
  const ledger = {};
  await advance(request, port, ledger);
  assert.equal((await advance({ ...request, head: B }, port, ledger)).reason, 'round_head_changed');
  assert.equal(
    (
      await advance(
        { ...request, profile: { ...request.profile, mergeCheck: 'weak' } },
        port,
        ledger,
      )
    ).reason,
    'round_profile_changed',
  );
});

test('queue comment replay recovers without a second enqueue', async () => {
  const { port, calls } = fake({ remote: async () => A, queueComment: async () => true });
  const ledger = {};
  assert.equal((await advance(request, port, ledger)).reason, 'queued');
  assert.deepEqual(calls, []);
});

test('Mergify waiting during the configured batch window is not a dequeue', async () => {
  const { port } = fake({ remote: async () => A, queueState: async () => 'waiting' });
  const ledger = {
    key: 'eps5000/docket:DKT-284:42:review-1',
    pushed: true,
    queued: true,
    queuedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  };
  assert.equal((await advance(request, port, ledger)).reason, 'awaiting_batch');
});

test('failed combined suite, stale queue and changed main hold', async () => {
  const ledger = {
    key: 'eps5000/docket:DKT-284:42:review-1',
    pushed: true,
    queued: true,
    queuedAt: '2020-01-01T00:00:00Z',
  };
  const stale = fake({ remote: async () => A });
  assert.equal((await advance(request, stale.port, { ...ledger })).reason, 'stale_queue_proof');
  const batch = { number: 99, head: B, state: 'OPEN', included: [42], base: 'main' };
  const failed = fake({
    remote: async () => A,
    batch: async () => batch,
    checks: async (sha) =>
      sha === B ? { 'full-suite': 'CANCELLED' } : { build: 'SUCCESS', e2e: 'SUCCESS' },
  });
  assert.equal(
    (await advance(request, failed.port, { ...ledger })).reason,
    'combined_suite_failed',
  );
  batch.state = 'MERGED';
  batch.mergeCommit = C;
  batch.mergedAt = MERGED_AT;
  const changed = fake({
    remote: async () => A,
    batch: async () => batch,
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: 'MERGED',
      mergeCommit: B,
    }),
    commit: async (sha) => ({ sha, tree: sha === B ? D : A }),
  });
  assert.equal(
    (await advance(request, changed.port, { ...ledger })).reason,
    'resulting_main_unproven',
  );
});

test('new exact batch waits for required check registration during active CI', async () => {
  const batch = { number: 99, head: B, state: 'OPEN', included: [42], base: 'main' };
  const baseline = { key: 'eps5000/docket:DKT-284:42:review-1', pushed: true, queued: true };
  const portFor = (batchChecks) =>
    fake({
      remote: async () => A,
      batch: async () => batch,
      checks: async (sha) => (sha === B ? batchChecks : { build: 'SUCCESS', e2e: 'SUCCESS' }),
    }).port;
  const justCreated = { ...baseline };
  assert.equal(
    (await advance(request, portFor({ plan: 'SUCCESS' }), justCreated)).reason,
    'batch_checks_pending',
  );
  const older = new Date(Date.now() - 3 * 60_000).toISOString();
  const active = { ...baseline, batchSeenAt: older };
  assert.equal(
    (await advance(request, portFor({ plan: 'SUCCESS', build: 'PENDING' }), active)).reason,
    'batch_checks_pending',
  );
  const absent = { ...baseline, batchSeenAt: older };
  assert.equal(
    (await advance(request, portFor({ plan: 'SUCCESS', build: 'SUCCESS' }), absent)).reason,
    'batch_checks_pending',
  );
});

test('missing full-suite never masks a failed batch check', async () => {
  const old = new Date(Date.now() - 60 * 60_000).toISOString();
  for (const conclusion of ['FAILURE', 'CANCELLED']) {
    const { port } = fake({
      remote: async () => A,
      batch: async () => ({ number: 99, head: B, state: 'OPEN', included: [42], base: 'main' }),
      checks: async (sha) =>
        sha === B
          ? { plan: 'SUCCESS', build: conclusion, e2e: 'PENDING' }
          : { build: 'SUCCESS', e2e: 'SUCCESS' },
    });
    const ledger = {
      key: 'eps5000/docket:DKT-284:42:review-1',
      pushed: true,
      queued: true,
      batchSeenAt: old,
    };
    assert.equal((await advance(request, port, ledger)).reason, 'batch_check_failed');
  }
});

test('successful full-suite does not mask a newer failed sibling run', async () => {
  const batchChecks = selectChecks(
    [
      { id: 1, name: 'build', status: 'completed', conclusion: 'success' },
      { id: 2, name: 'full-suite', status: 'completed', conclusion: 'success' },
      { id: 3, name: 'build', status: 'completed', conclusion: 'failure' },
    ],
    B,
    request.repo,
  );
  const { port } = fake({
    remote: async () => A,
    batch: async () => ({ number: 99, head: B, state: 'OPEN', included: [42], base: 'main' }),
    checks: async (sha) => (sha === B ? batchChecks : { build: 'SUCCESS', e2e: 'SUCCESS' }),
  });
  const ledger = { key: 'eps5000/docket:DKT-284:42:review-1', pushed: true, queued: true };
  const outcome = await advance(request, port, ledger);
  assert.equal(batchChecks.build, 'FAILURE');
  assert.equal(outcome.reason, 'batch_check_failed');
  assert.equal(outcome.evidence.check, 'build');
});

test('every required batch check gates open and merged batches', async () => {
  const cases = [
    { label: 'all success', change: {}, state: 'success' },
    ...['build', 'e2e', 'full-suite'].flatMap((name) => [
      { label: `${name} missing`, change: { [name]: undefined }, state: 'waiting' },
      { label: `${name} pending`, change: { [name]: 'PENDING' }, state: 'waiting' },
      ...[
        'FAILURE',
        'ERROR',
        'CANCELLED',
        'SKIPPED',
        'NEUTRAL',
        'TIMED_OUT',
        'STALE',
        'ACTION_REQUIRED',
        'UNKNOWN',
      ].map((status) => ({
        label: `${name} ${status}`,
        change: { [name]: status },
        state: 'held',
      })),
    ]),
  ];
  for (const batchState of ['OPEN', 'MERGED']) {
    for (const scenario of cases) {
      const batchChecks = {
        build: 'SUCCESS',
        e2e: 'SUCCESS',
        'full-suite': 'SUCCESS',
        ...scenario.change,
      };
      const { port } = fake({
        remote: async () => A,
        batch: async () => ({
          number: 99,
          head: B,
          state: batchState,
          included: [42],
          base: 'main',
          mergeCommit: C,
          mergedAt: batchState === 'MERGED' ? MERGED_AT : null,
        }),
        pull: async () => ({
          number: 42,
          head: A,
          branch: 'work',
          base: 'main',
          state: batchState,
          mergeCommit: B,
        }),
        checks: async (sha) => (sha === B ? batchChecks : { build: 'SUCCESS', e2e: 'SUCCESS' }),
      });
      const ledger = { key: 'eps5000/docket:DKT-284:42:review-1', pushed: true, queued: true };
      const outcome = await advance(request, port, ledger);
      const expected =
        scenario.state === 'success'
          ? batchState === 'MERGED'
            ? 'done'
            : 'waiting'
          : scenario.state;
      assert.equal(outcome.state, expected, `${batchState}: ${scenario.label}`);
    }
  }
});

test('merged batch proof uses the latest checks completed before merge', async () => {
  const mergedAt = '2026-12-07T09:04:21Z';
  const runs = [
    ...['build', 'e2e', 'full-suite'].map((name, index) => ({
      id: index + 1,
      name,
      status: 'completed',
      conclusion: 'success',
      completed_at: '2026-12-07T09:03:56Z',
    })),
    ...['build', 'e2e', 'full-suite'].map((name, index) => ({
      id: index + 4,
      name,
      status: 'completed',
      conclusion: 'skipped',
      completed_at: index === 0 ? mergedAt : '2026-12-07T09:04:22Z',
    })),
  ];
  const { port } = fake({
    remote: async () => A,
    batch: async () => ({
      number: 99,
      head: B,
      state: 'MERGED',
      included: [42],
      base: 'main',
      mergeCommit: C,
      mergedAt,
    }),
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: 'MERGED',
      mergeCommit: B,
    }),
    checks: async (sha, before) =>
      sha === B
        ? selectChecks(runs, sha, request.repo, before)
        : { build: 'SUCCESS', e2e: 'SUCCESS' },
  });
  const ledger = { key: 'eps5000/docket:DKT-284:42:review-1', pushed: true, queued: true };
  const outcome = await advance(request, port, ledger);
  assert.equal(outcome.state, 'done');
  assert.equal(outcome.evidence.batch.head, B);
  assert.equal(outcome.evidence.main.sha, C);
  runs[3].completed_at = '2026-12-07T09:04:20Z';
  const earlierSkipped = await advance(request, port, {
    key: 'eps5000/docket:DKT-284:42:review-1',
    pushed: true,
    queued: true,
  });
  assert.equal(earlierSkipped.reason, 'batch_check_failed');
  assert.equal(earlierSkipped.evidence.check, 'build');
});

test('PR #597 merged batch ignores its later all-skipped duplicate suite', async () => {
  const batchHead = '8331936d6f5362e05fffbdc0bbe99fa59ffa1ecd';
  const mainHead = 'bd90904e382e4a7f20eb97ec472d8dcb32f26226';
  const mergedAt = '2026-12-07T14:24:57Z';
  // Check-run IDs, suites and completion times from the real batch history.
  const runs = [
    {
      id: 146704052721,
      name: 'build',
      conclusion: 'success',
      completed_at: '2026-12-07T14:21:41Z',
      check_suite: { id: 129333924410 },
    },
    {
      id: 146705902691,
      name: 'e2e',
      conclusion: 'success',
      completed_at: '2026-12-07T14:24:23Z',
      check_suite: { id: 129333924410 },
    },
    {
      id: 146706024064,
      name: 'full-suite',
      conclusion: 'success',
      completed_at: '2026-12-07T14:24:32Z',
      check_suite: { id: 129333924410 },
    },
    {
      id: 146706434133,
      name: 'build',
      conclusion: 'skipped',
      completed_at: '2026-12-07T14:24:58Z',
      check_suite: { id: 129339663833 },
    },
    {
      id: 146706432393,
      name: 'e2e',
      conclusion: 'skipped',
      completed_at: '2026-12-07T14:24:58Z',
      check_suite: { id: 129339663833 },
    },
    {
      id: 146706433876,
      name: 'full-suite',
      conclusion: 'skipped',
      completed_at: '2026-12-07T14:24:58Z',
      check_suite: { id: 129339663833 },
    },
  ].map((run) => ({ ...run, status: 'completed' }));
  assert.equal(selectChecks(runs, batchHead, request.repo)['full-suite'], 'SKIPPED');
  assert.equal(
    selectChecks(runs.slice(3), batchHead, request.repo, mergedAt)['full-suite'],
    undefined,
  );
  const historicalRequest = { ...request, pr: 597 };
  let batchState = 'OPEN';
  const { port } = fake({
    remote: async () => A,
    pull: async () => ({
      number: 597,
      head: A,
      branch: 'work',
      base: 'main',
      state: 'MERGED',
      mergeCommit: batchHead,
    }),
    batch: async () => ({
      number: 601,
      head: batchHead,
      state: batchState,
      included: [597],
      base: 'main',
      mergeCommit: batchState === 'MERGED' ? mainHead : null,
      mergedAt: batchState === 'MERGED' ? mergedAt : null,
    }),
    main: async () => ({ sha: mainHead, tree: D }),
    checks: async (sha, before) =>
      sha === batchHead
        ? selectChecks(runs, sha, historicalRequest.repo, before)
        : { build: 'SUCCESS', e2e: 'SUCCESS' },
  });
  const ledger = { key: 'eps5000/docket:DKT-284:597:review-1', pushed: true, queued: true };
  const transition = await advance(historicalRequest, port, ledger);
  assert.equal(transition.state, 'waiting');
  assert.equal(transition.reason, 'awaiting_batch_merge');
  batchState = 'MERGED';
  const outcome = await advance(historicalRequest, port, ledger);
  assert.equal(outcome.state, 'done');
  assert.equal(outcome.evidence.pr, 597);
  assert.equal(outcome.evidence.batch.number, 601);
  assert.equal(outcome.evidence.batch.head, batchHead);
  assert.equal(outcome.evidence.main.sha, mainHead);
  assert.equal(outcome.evidence.batch.checks.proof['full-suite'].id, 146706024064);

  runs.push({
    id: 146706999999,
    name: 'full-suite',
    status: 'completed',
    conclusion: 'failure',
    completed_at: '2026-12-07T14:25:01Z',
    check_suite: { id: 129339663833 },
  });
  const postMerge = await advance(historicalRequest, port, {
    key: 'eps5000/docket:DKT-284:597:review-1',
    pushed: true,
    queued: true,
  });
  assert.equal(postMerge.state, 'done');
  assert.equal(postMerge.evidence.batch.checks.proof['full-suite'].id, 146706024064);
  runs.pop();

  runs[3] = { ...runs[3], conclusion: 'failure', completed_at: '2026-12-07T14:24:56Z' };
  const failedOutcome = await advance(historicalRequest, port, {
    key: 'eps5000/docket:DKT-284:597:review-1',
    pushed: true,
    queued: true,
  });
  assert.equal(failedOutcome.reason, 'batch_check_failed');
  assert.equal(failedOutcome.evidence.check, 'build');
});

test('missing or pending required batch checks have an absolute wait limit', async () => {
  const old = new Date(Date.now() - 31 * 60_000).toISOString();
  for (const batchState of ['OPEN', 'MERGED']) {
    for (const name of ['build', 'e2e', 'full-suite']) {
      for (const status of [undefined, 'PENDING']) {
        const checks = {
          build: 'SUCCESS',
          e2e: 'SUCCESS',
          'full-suite': 'SUCCESS',
          [name]: status,
        };
        const { port } = fake({
          remote: async () => A,
          batch: async () => ({
            number: 99,
            head: B,
            state: batchState,
            included: [42],
            base: 'main',
            mergeCommit: C,
            mergedAt: batchState === 'MERGED' ? MERGED_AT : null,
          }),
          pull: async () => ({
            number: 42,
            head: A,
            branch: 'work',
            base: 'main',
            state: batchState,
            mergeCommit: B,
          }),
          checks: async (sha) => (sha === B ? checks : { build: 'SUCCESS', e2e: 'SUCCESS' }),
        });
        const ledger = {
          key: 'eps5000/docket:DKT-284:42:review-1',
          pushed: true,
          queued: true,
          batchSeenAt: old,
        };
        assert.equal(
          (await advance(request, port, ledger)).reason,
          'batch_checks_incomplete',
          `${batchState}: ${name} ${status ?? 'missing'}`,
        );
      }
    }
  }
});

test('an active exact-head batch waits past 30 minutes but holds after 120 minutes', async () => {
  const workflow = {
    status: 'in_progress',
    url: 'https://github.test/actions/runs/99',
    unfinishedJobs: Array.from({ length: 12 }, (_, i) => `e2e shard ${i + 1}`),
    unfinishedCount: 12,
  };
  const { port } = fake({
    remote: async () => A,
    batch: async () => ({ number: 99, head: B, state: 'OPEN', included: [42], base: 'main' }),
    checks: async (sha) =>
      sha === B
        ? { build: 'SUCCESS', e2e: 'PENDING', 'full-suite': undefined }
        : { build: 'SUCCESS', e2e: 'SUCCESS' },
    batchWorkflow: async (sha) => {
      assert.equal(sha, B);
      return workflow;
    },
  });
  const ledger = {
    key: 'eps5000/docket:DKT-284:42:review-1',
    pushed: true,
    queued: true,
    batchSeenAt: new Date(Date.now() - 31 * 60_000).toISOString(),
  };
  const waiting = await advance(request, port, ledger);
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.reason, 'batch_checks_pending');
  ledger.batchSeenAt = new Date(Date.now() - 121 * 60_000).toISOString();
  const stuck = await advance(request, port, ledger);
  assert.equal(stuck.reason, 'batch_workflow_stuck');
  assert.equal(stuck.evidence.workflowUrl, workflow.url);
  assert.equal(stuck.evidence.unfinishedCount, 12);
  assert.deepEqual(stuck.evidence.unfinishedJobs, workflow.unfinishedJobs.slice(0, 10));
  assert.match(stuck.nextAction, /inspect the stuck run/i);
});

test('direct profile proves branch tree before merging and resulting main after', async () => {
  const direct = {
    ...request,
    profile: {
      kind: 'direct',
      method: 'merge',
      requiredChecks: ['build'],
      baseSha: C,
      combinedTree: D,
    },
  };
  let merged = false;
  const { port, calls } = fake({
    remote: async () => A,
    mergeDirect: async () => {
      calls.push('merge');
      merged = true;
    },
    pull: async () => ({
      number: 42,
      head: A,
      branch: 'work',
      base: 'main',
      state: merged ? 'MERGED' : 'OPEN',
      mergeCommit: B,
    }),
  });
  const ledger = {};
  assert.equal((await advance(direct, port, ledger)).reason, 'merge_requested');
  assert.equal((await advance(direct, port, ledger)).state, 'done');
  assert.deepEqual(calls, ['merge']);
  const unproven = fake({ remote: async () => A, commit: async (sha) => ({ sha, tree: B }) });
  assert.equal((await advance(direct, unproven.port, {})).reason, 'combined_tree_unproven');
  const stale = fake({ remote: async () => A, baseIsAncestor: async () => false });
  assert.equal((await advance(direct, stale.port, {})).reason, 'branch_not_based_on_main');
});

test('Docket profile is checked against repository queue conditions', () => {
  const config = `queue_conditions:\n  - check-success=build\n  - check-success=e2e\nmerge_conditions:\n  - check-success=build\n  - check-success=e2e\n  - check-success=full-suite\nbatch_size: 3\nmerge_method: merge-batch\n`;
  assert.equal(docketProfileMatches(config, request.profile), true);
  assert.equal(docketProfileMatches(config, { ...request.profile, queueChecks: ['build'] }), false);
});

test('the repository Mergify gate matches the Docket profile', async () => {
  const config = await readFile(new URL('../../.mergify.yml', import.meta.url), 'utf8');
  assert.equal(docketProfileMatches(config, request.profile), true);
});

test('queue check metadata distinguishes queued from dequeued before a batch', () => {
  const meta = (state) => ({
    id: 10,
    name: 'Mergify Merge Queue',
    status: 'completed',
    conclusion: 'neutral',
    output: {
      summary: `<span itemprop="mergify.v1.${Buffer.from(JSON.stringify({ state })).toString('base64url')}"></span>`,
    },
  });
  assert.equal(queueStateFromChecks([meta('queued')]), 'queued');
  assert.equal(queueStateFromChecks([meta('checking')]), 'queued');
  assert.equal(queueStateFromChecks([meta('waiting_for_bisection')]), 'queued');
  assert.equal(queueStateFromChecks([meta('dequeued')]), 'dequeued');
  assert.equal(queueStateFromChecks([meta('waiting')]), 'waiting');
});

test('live Mergify waiting and bisection checks remain in the queue', () => {
  // PR #902, 2026-12-13: another batch failed while this PR stayed queued.
  const waiting = {
    id: 150944510836,
    name: 'Mergify Merge Queue',
    status: 'in_progress',
    conclusion: null,
    output: {
      title:
        'Waiting for the failed checks of #901, #904 to be resolved (no batch starts until then)',
      summary:
        '### ⏳ Waiting for the failed checks of #901, #904 to be resolved · estimated merge 06:14 UTC\n\n**So far**\n\n- ✅ **Entered the queue** Sun 13 Dec, 05:19 · rule `default`\n- ⏹️ **Testing stopped** · draft #916\n- ⏳ **Waiting for the failed checks of #901, #904 to be resolved** · Their checks failed, and the queue starts no batch until it finds the pull request that failed them or requeues those pull requests.',
    },
  };
  // PR #904, 2026-12-13: the batch timed out and Mergify was bisecting it.
  const bisecting = {
    id: 150942004214,
    name: 'Mergify Merge Queue',
    status: 'in_progress',
    conclusion: null,
    output: {
      title:
        "Checks aborted — The checks did not pass within the automatic checks timeout of 29 minutes 44 seconds, derived from this queue's recent CI runtime",
      summary:
        '### ✂️ Bisecting to identify the failing pull request\n\nTested on top of #901.\n\n**So far**\n\n- ✅ **Entered the queue** Sun 13 Dec, 05:10 · rule `default`\n- ❌ **Checks timed out** 05:17 · draft #914\n- ✂️ Bisecting to identify the failing PR (round 1/1)',
    },
  };
  assert.equal(queueStateFromChecks([waiting]), 'waiting');
  assert.equal(queueStateFromChecks([bisecting]), 'queued');
});

test('live Mergify dequeue check reports that the PR left the queue', () => {
  // PR #291, 2026-11-30: Mergify completed the check neutrally after dequeue.
  const dequeued = {
    id: 141557444516,
    name: 'Mergify Merge Queue',
    status: 'completed',
    conclusion: 'neutral',
    output: {
      title: 'Dequeued — checks failed',
      summary:
        '### ❌ Left the queue · `build` failed\n\n14 min in the queue, 3 min of it CI.\n\n**So far**\n\n- ✅ **Entered the queue** Mon 30 Nov, 00:37 · rule `default`\n- ❌ **Checks failed** 00:37 · draft #292\n- ✂️ Bisecting to identify the failing PR (round 1/1)\n- 🚫 **Left the queue** 00:51 · `ae95880`',
    },
  };
  assert.equal(queueStateFromChecks([dequeued]), 'dequeued');
  assert.equal(
    queueStateFromChecks([
      { ...dequeued, output: { ...dequeued.output, title: 'Queue state updated' } },
    ]),
    'dequeued',
  );
});

test('the latest exact-head check run decides, including skipped and failed runs', () => {
  const runs = [
    { id: 2, name: 'full-suite', status: 'completed', conclusion: 'skipped', details_url: 'skip' },
    { id: 1, name: 'full-suite', status: 'completed', conclusion: 'success', details_url: 'proof' },
  ];
  assert.equal(selectChecks(runs, A, request.repo)['full-suite'], 'SKIPPED');
  assert.equal(selectChecks(runs, A, request.repo).proof['full-suite'].url, 'skip');
  runs[0].conclusion = 'failure';
  assert.equal(selectChecks(runs, A, request.repo)['full-suite'], 'FAILURE');
});
