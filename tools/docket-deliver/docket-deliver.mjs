#!/usr/bin/env node
/** One reviewed head per review round. This module has no network or process side effects on import. */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findGh } from '../docket-sync/lib/gh.mjs';
import { findGit } from '../docket-sync/lib/git.mjs';

const exec = promisify(execFile);
const SHA = /^[0-9a-f]{40}$/i;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH = /^[A-Za-z0-9._/-]+$/;
const KEY = /^[A-Za-z0-9_.-]+$/;
const failed = new Set([
  'FAILURE',
  'ERROR',
  'CANCELLED',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'SKIPPED',
  'NEUTRAL',
  'STALE',
]);
const deliberateErrors = new Set([
  'ambiguous_batch',
  'unrecognized_batch_title',
  'checks_not_bounded',
  'comments_not_bounded',
  'workflow_runs_not_bounded',
  'workflow_jobs_not_bounded',
  'invalid_merge_time',
  'executable_missing',
]);

export function validate(request) {
  if (
    !request ||
    !REPO.test(request.repo ?? '') ||
    !KEY.test(request.task ?? '') ||
    !BRANCH.test(request.branch ?? '') ||
    !SHA.test(request.head ?? '') ||
    !Number.isSafeInteger(request.pr) ||
    request.pr < 1 ||
    !KEY.test(request.reviewRound ?? '') ||
    typeof request.worktree !== 'string' ||
    !request.worktree ||
    (request.remoteBefore != null && !SHA.test(request.remoteBefore)) ||
    (request.recovery != null && !KEY.test(request.recovery)) ||
    (request.queueRecovery != null && !KEY.test(request.queueRecovery)) ||
    !['mergify', 'direct'].includes(request.profile?.kind)
  )
    throw new Error('invalid_request');
  if (
    request.profile.kind === 'mergify' &&
    (!Array.isArray(request.profile.queueChecks) ||
      !request.profile.queueChecks.length ||
      request.profile.queueChecks.some((x) => typeof x !== 'string' || !x) ||
      typeof request.profile.mergeCheck !== 'string' ||
      !request.profile.mergeCheck)
  )
    throw new Error('invalid_profile');
  if (
    request.profile.kind === 'direct' &&
    (!Array.isArray(request.profile.requiredChecks) ||
      !request.profile.requiredChecks.length ||
      request.profile.requiredChecks.some((x) => typeof x !== 'string' || !x) ||
      !['merge', 'squash', 'rebase'].includes(request.profile.method) ||
      !SHA.test(request.profile.combinedTree ?? ''))
  )
    throw new Error('invalid_profile');
  return request;
}

const result = (state, reason, evidence = {}, nextAction = '') => ({
  state,
  reason,
  evidence,
  nextAction,
});
const hold = (reason, evidence = {}) =>
  result('held', reason, evidence, 'Investigate and start a named recovery or new reviewed round.');
const wait = (reason, evidence = {}) =>
  result('waiting', reason, evidence, 'Invoke again with the same request and ledger.');
const keyFor = (r) => `${r.repo}:${r.task}:${r.pr}:${r.reviewRound}`;
const dirtyEvidence = (local) => ({
  count: local.dirtyCount ?? local.dirtyPaths?.length ?? 0,
  paths: (local.dirtyPaths ?? []).slice(0, 10).map((line) => line.slice(3)),
});
const queueRecoveryAction =
  'Inspect the failed or dequeued batch. If the failure is unrelated to this unchanged reviewed head, set queueRecovery to a new name and invoke the same request and review round again.';
async function recoverQueue(r, port, ledger, reason, evidence, failureKey, prState) {
  if (prState !== 'OPEN')
    return result(
      'held',
      reason,
      evidence,
      'The PR is no longer open. Inspect its merge proof before any queue action.',
    );
  if (ledger.queueFailureReported !== failureKey) {
    ledger.queueFailureReported = failureKey;
    return result('held', reason, evidence, queueRecoveryAction);
  }
  if (!r.queueRecovery) return result('held', reason, evidence, queueRecoveryAction);
  const used =
    ledger.queueRecoveriesUsed ?? (ledger.queueRecoveryUsed ? [ledger.queueRecoveryUsed] : []);
  if (used.includes(r.queueRecovery))
    return result(
      'held',
      'queue_recovery_used',
      evidence,
      'Inspect this failure and use a new queueRecovery name if a further unchanged-head retry is justified.',
    );
  const retryKey = `${keyFor(r)}:queue-recovery:${r.queueRecovery}`;
  if (!(await port.queueComment(retryKey))) await port.enqueue(retryKey);
  ledger.queueRecoveryUsed = r.queueRecovery;
  ledger.queueRecoveriesUsed = [...used, r.queueRecovery];
  ledger.queuedAt = new Date().toISOString();
  ledger.batchHead = undefined;
  ledger.batchNumber = undefined;
  ledger.batchSeenAt = undefined;
  ledger.queueFailureReported = undefined;
  return wait('queued', { head: r.head, queueRecovery: r.queueRecovery });
}
const statusOf = (checks, names) => {
  for (const name of names) if (failed.has(checks?.[name])) return 'failed';
  for (const name of names) if (checks?.[name] == null) return 'missing';
  for (const name of names) if (checks?.[name] !== 'SUCCESS') return 'pending';
  return 'success';
};

/** The injected port is a fake in tests and a bounded gh/git adapter in the CLI. */
export async function advance(request, port, ledger) {
  const r = validate(request);
  const key = keyFor(r);
  if (ledger.key && ledger.key !== key) return hold('round_identity_changed');
  if (ledger.head && ledger.head !== r.head) return hold('round_head_changed');
  if (ledger.profile && ledger.profile !== JSON.stringify(r.profile))
    return hold('round_profile_changed');
  if (ledger.done) return ledger.done;
  ledger.key = key;
  ledger.head = r.head;
  ledger.profile = JSON.stringify(r.profile);
  try {
    const local = await port.local();
    if (local.repo !== r.repo)
      return hold('changed_repo', { expectedRepo: r.repo, observedRepo: local.repo ?? null });
    if (local.branch !== r.branch)
      return hold('changed_branch', {
        expectedBranch: r.branch,
        observedBranch: local.branch ?? null,
      });
    if (local.head !== r.head)
      return hold('changed_head', { expectedHead: r.head, observedHead: local.head ?? null });
    if (!local.clean)
      return result(
        'held',
        'dirty_worktree',
        dirtyEvidence(local),
        'Commit or remove the listed worktree changes, then invoke the same request and reviewed round again.',
      );
    const remote = await port.remote();
    if (remote !== r.head) {
      if (ledger.pushed || remote !== (r.remoteBefore ?? null))
        return hold('changed_remote_head', { expectedHead: r.head, remoteHead: remote });
      const before = await port.pull();
      if (
        before.number !== r.pr ||
        before.branch !== r.branch ||
        before.base !== 'main' ||
        before.state !== 'OPEN' ||
        before.draft ||
        (remote && before.head !== remote)
      )
        return hold('pr_identity_changed', { head: before.head ?? null });
      if (ledger.pushAttempted && (!r.recovery || ledger.recoveryUsed))
        return hold('push_outcome_uncertain');
      if (remote && !(await port.remoteIsAncestor(remote, r.head)))
        return hold('non_fast_forward_push');
      if (ledger.pushAttempted) ledger.recoveryUsed = r.recovery;
      ledger.pushAttempted = true;
      try {
        await port.push(remote);
      } catch (error) {
        const now = await port.remote();
        if (now !== remote)
          return hold('changed_remote_head', { expectedRemote: remote, remoteHead: now });
        throw error;
      }
      if ((await port.remote()) !== r.head) return hold('push_not_observed');
      ledger.pushed = true;
      return wait('pushed', { head: r.head, reviewRound: r.reviewRound });
    }
    ledger.pushed = true;
    const pr = await port.pull();
    if (pr.number !== r.pr || pr.head !== r.head || pr.branch !== r.branch || pr.base !== 'main')
      return hold('pr_identity_changed', { head: pr.head ?? null });
    if (pr.draft) return hold('draft_pr');
    if (!['OPEN', 'MERGED'].includes(pr.state)) return hold('pr_closed');
    if (r.profile.kind === 'direct') return await direct(r, port, ledger, pr);
    return await mergify(r, port, ledger, pr);
  } catch (error) {
    if (error?.code === 'denied') return hold('denied_access');
    if (deliberateErrors.has(error?.message))
      return hold(error.message, { message: error.message });
    return hold('host_read_or_write_failed');
  }
}

async function mergify(r, port, ledger, pr) {
  const headChecks = await port.checks(r.head);
  const headState = statusOf(headChecks, r.profile.queueChecks);
  if (headState === 'failed')
    return hold('required_check_failed', { head: r.head, checks: headChecks });
  if (headState === 'missing')
    return hold('required_check_missing', { head: r.head, checks: headChecks });
  if (headState === 'pending')
    return wait('required_checks_pending', { head: r.head, checks: headChecks });
  if (!ledger.queued) {
    // A merge performed outside this ledger needs no queue command. It can
    // still be proved from the merged batch, exact checks and resulting tree.
    if (pr.state === 'MERGED') {
      ledger.queued = true;
      ledger.untrackedMerge = true;
    } else {
      const comment = await port.queueComment(keyFor(r));
      if (!comment) await port.enqueue(keyFor(r));
      ledger.queued = true;
      ledger.queuedAt = new Date().toISOString();
      return wait('queued', { head: r.head, checks: headChecks });
    }
  }
  const batch = await port.batch(ledger.queuedAt);
  if (!batch) {
    if (ledger.untrackedMerge) return hold('untracked_merge');
    if (ledger.batchHead || pr.state === 'MERGED') return hold('dequeued_or_batch_missing');
    const queueState = await port.queueState();
    if (queueState === 'dequeued')
      return recoverQueue(
        r,
        port,
        ledger,
        'dequeued_before_batch',
        { head: r.head, queueState },
        'before-batch',
        pr.state,
      );
    if (Date.now() - Date.parse(ledger.queuedAt ?? '') > 30 * 60_000)
      return hold('stale_queue_proof');
    return wait('awaiting_batch', { head: r.head, queueState });
  }
  if (!batch.included?.includes(r.pr) || batch.base !== 'main' || !SHA.test(batch.head ?? ''))
    return hold('uncertain_batch_identity');
  if (
    ledger.batchHead &&
    (ledger.batchHead !== batch.head || ledger.batchNumber !== batch.number)
  ) {
    const priorClosed = batch.closedAttempts?.some(
      (attempt) => attempt.number === ledger.batchNumber && attempt.head === ledger.batchHead,
    );
    if (
      !priorClosed ||
      batch.number <= ledger.batchNumber ||
      !['OPEN', 'MERGED'].includes(batch.state)
    )
      return hold('changed_batch_head');
    if (batch.state === 'OPEN' && !['queued', 'waiting'].includes(await port.queueState()))
      return hold('changed_batch_head');
    ledger.batchSeenAt = new Date().toISOString();
  }
  ledger.batchHead = batch.head;
  ledger.batchNumber = batch.number;
  ledger.batchSeenAt ??= new Date().toISOString();
  if (batch.state === 'CLOSED') {
    const checks = await port.checks(batch.head);
    const required = [...new Set([...r.profile.queueChecks, r.profile.mergeCheck])];
    const failedChecks = Object.fromEntries(
      required
        .filter((name) => checks?.[name] != null && !['SUCCESS', 'PENDING'].includes(checks[name]))
        .map((name) => [name, checks[name]]),
    );
    const missingChecks = required.filter((name) => checks?.[name] == null);
    return recoverQueue(
      r,
      port,
      ledger,
      'dequeued_or_batch_closed',
      {
        batchNumber: batch.number,
        batchHead: batch.head,
        failedChecks,
        missingChecks,
        checksUrl: checks?.url ?? null,
      },
      `${batch.number}:${batch.head}`,
      pr.state,
    );
  }
  if (pr.state === 'MERGED' && batch.state === 'OPEN') {
    if (Date.now() - Date.parse(ledger.batchSeenAt) >= 30 * 60_000)
      return hold('uncertain_merged_identity');
    return wait('awaiting_batch_merge', { batchHead: batch.head });
  }
  if (batch.state === 'MERGED' && !Number.isFinite(Date.parse(batch.mergedAt ?? '')))
    return hold('uncertain_batch_merge_time');
  const checks = await port.checks(
    batch.head,
    batch.state === 'MERGED' ? batch.mergedAt : undefined,
  );
  const required = [...new Set([...r.profile.queueChecks, r.profile.mergeCheck])];
  const terminal = required.find(
    (name) => checks?.[name] != null && !['SUCCESS', 'PENDING'].includes(checks[name]),
  );
  if (terminal)
    return hold(
      terminal === r.profile.mergeCheck ? 'combined_suite_failed' : 'batch_check_failed',
      {
        batchHead: batch.head,
        check: terminal,
        status: checks[terminal],
        checks,
      },
    );
  const incomplete = required.filter((name) => checks?.[name] !== 'SUCCESS');
  if (incomplete.length) {
    const evidence = { batchHead: batch.head, incomplete, checks };
    const elapsed = Date.now() - (Date.parse(ledger.batchSeenAt) || 0);
    if (elapsed >= 30 * 60_000) {
      const workflow = await port.batchWorkflow(batch.head);
      if (workflow) {
        if (elapsed >= 120 * 60_000)
          return result(
            'held',
            'batch_workflow_stuck',
            {
              ...evidence,
              workflowUrl: workflow.url,
              workflowStatus: workflow.status,
              unfinishedJobs: workflow.unfinishedJobs.slice(0, 10),
              unfinishedCount: workflow.unfinishedCount,
            },
            'Inspect the stuck run and its unfinished jobs before retrying the same reviewed round.',
          );
        return wait('batch_checks_pending', { ...evidence, workflowUrl: workflow.url });
      }
      return hold('batch_checks_incomplete', evidence);
    }
    return wait('batch_checks_pending', evidence);
  }
  if (
    batch.state === 'MERGED' &&
    pr.state !== 'MERGED' &&
    Date.now() - Date.parse(ledger.batchSeenAt) > 30 * 60_000
  )
    return hold('uncertain_merged_identity');
  if (batch.state !== 'MERGED' || pr.state !== 'MERGED')
    return wait('awaiting_merge', { batchHead: batch.head, checks });
  if (!SHA.test(batch.mergeCommit ?? '') || !SHA.test(pr.mergeCommit ?? ''))
    return hold('uncertain_merged_identity');
  const [main, draft, landed, onMain] = await Promise.all([
    port.main(),
    port.commit(batch.head),
    port.commit(batch.mergeCommit),
    port.isOnMain(batch.mergeCommit),
  ]);
  if (
    pr.mergeCommit !== batch.head &&
    !(await isBatchFirstParent(pr.mergeCommit, batch.head, landed, draft, port))
  )
    return hold('uncertain_merged_identity');
  if (
    !onMain ||
    !SHA.test(main.sha ?? '') ||
    landed.sha !== batch.mergeCommit ||
    draft.tree !== landed.tree ||
    (main.sha === landed.sha && main.tree !== landed.tree)
  )
    return hold('resulting_main_unproven', {
      batchHead: batch.head,
      mergeCommit: batch.mergeCommit,
    });
  ledger.done = result(
    'done',
    'merged',
    {
      repo: r.repo,
      task: r.task,
      pr: r.pr,
      head: r.head,
      reviewRound: r.reviewRound,
      prUrl: `https://github.com/${r.repo}/pull/${r.pr}`,
      batch: { number: batch.number, head: batch.head, tree: draft.tree, checks },
      main: { sha: landed.sha, tree: landed.tree, observedHead: main.sha },
    },
    'Record the merged PR and resulting main evidence in Docket.',
  );
  return ledger.done;
}

async function isBatchFirstParent(target, head, landed, draft, port) {
  // The landed merge's first parent is main before this batch; its second
  // parent identifies the exact batch head. Never accept the base itself.
  if (landed.parents?.length !== 2 || landed.parents[1] !== head) return false;
  const base = landed.parents[0];
  if (!SHA.test(base ?? '')) return false;
  let current = head;
  let commit = draft;
  const seen = new Set();
  for (let steps = 0; steps < 100 && current !== base; steps++) {
    if (!SHA.test(current ?? '') || seen.has(current)) return false;
    if (current === target) return true;
    seen.add(current);
    const parent = commit.parents?.[0];
    if (!SHA.test(parent ?? '')) return false;
    current = parent;
    if (current !== base) commit = await port.commit(current);
  }
  return false;
}

async function direct(r, port, ledger, pr) {
  const checks = await port.checks(r.head);
  const state = statusOf(checks, r.profile.requiredChecks);
  if (state === 'failed') return hold('required_check_failed', { head: r.head, checks });
  if (state === 'missing') return hold('required_check_missing', { head: r.head, checks });
  if (state === 'pending') return wait('required_checks_pending', { head: r.head, checks });
  const main = await port.main();
  if (pr.state === 'OPEN') {
    if (!SHA.test(r.profile.baseSha ?? '') || main.sha !== r.profile.baseSha)
      return hold('base_changed');
    if (!(await port.baseIsAncestor(r.profile.baseSha, r.head)))
      return hold('branch_not_based_on_main');
    const reviewed = await port.commit(r.head);
    if (reviewed.tree !== r.profile.combinedTree) return hold('combined_tree_unproven');
    if (!ledger.mergeAttempted) {
      ledger.mergeAttempted = true;
      await port.mergeDirect(r.head);
    } else return hold('merge_outcome_uncertain');
    return wait('merge_requested', { head: r.head, checks });
  }
  if (!ledger.mergeAttempted || !SHA.test(pr.mergeCommit ?? '')) return hold('untracked_merge');
  const [landed, onMain] = await Promise.all([
    port.commit(pr.mergeCommit),
    port.isOnMain(pr.mergeCommit),
  ]);
  if (!onMain || landed.tree !== r.profile.combinedTree) return hold('resulting_main_unproven');
  ledger.done = result(
    'done',
    'merged',
    {
      repo: r.repo,
      task: r.task,
      pr: r.pr,
      head: r.head,
      reviewRound: r.reviewRound,
      prUrl: `https://github.com/${r.repo}/pull/${r.pr}`,
      checks,
      main: { sha: landed.sha, tree: landed.tree, observedHead: main.sha },
    },
    'Record the merged PR and resulting main evidence in Docket.',
  );
  return ledger.done;
}

async function command(file, args, cwd, trim = true) {
  try {
    const executable = file === 'gh' ? findGh() : findGit();
    if (!executable) throw new Error('executable_missing');
    const { stdout } = await exec(executable, args, {
      cwd,
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 2_000_000,
      env: {
        PATH: process.env.PATH,
        Path: process.env.Path,
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        APPDATA: process.env.APPDATA,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        SYSTEMROOT: process.env.SYSTEMROOT,
        GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
        GH_PROMPT_DISABLED: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return trim ? stdout.trim() : stdout;
  } catch (e) {
    const error = new Error('command_failed');
    error.code = /403|permission|forbidden|not logged in|authentication/i.test(e.stderr ?? '')
      ? 'denied'
      : 'command_failed';
    throw error;
  }
}

export function docketProfileMatches(config, profile) {
  if (profile.kind !== 'mergify') return true;
  const queueBlock = /queue_conditions:([\s\S]*?)merge_conditions:/.exec(config)?.[1];
  const mergeBlock = /merge_conditions:([\s\S]*?)batch_size:/.exec(config)?.[1];
  if (!queueBlock || !mergeBlock || !/^\s*merge_method: merge-batch\s*$/m.test(config))
    return false;
  const names = (block) =>
    [...block.matchAll(/^\s+- check-success=([^\r\n]+)$/gm)].map((x) => x[1].trim());
  const queue = names(queueBlock);
  const merge = names(mergeBlock);
  return (
    queue.length === profile.queueChecks.length &&
    queue.every((x) => profile.queueChecks.includes(x)) &&
    merge.length === queue.length + 1 &&
    merge.includes(profile.mergeCheck) &&
    queue.every((x) => merge.includes(x))
  );
}

export function selectChecks(checkRuns, sha, repo, completedBefore) {
  const out = { url: `https://github.com/${repo}/commit/${sha}/checks`, proof: {} };
  const cutoff = completedBefore == null ? null : Date.parse(completedBefore);
  if (completedBefore != null && !Number.isFinite(cutoff)) throw new Error('invalid_merge_time');
  const eligible = checkRuns.filter(
    (check) => cutoff == null || Date.parse(check.completed_at ?? '') < cutoff,
  );
  const bySuite = new Map();
  for (const check of eligible) {
    const suite = check.check_suite?.id;
    if (suite == null) continue;
    const group = bySuite.get(suite) ?? [];
    group.push(check);
    bySuite.set(suite, group);
  }
  // GitHub may create an all-skipped duplicate suite on the merged batch SHA.
  // It cannot revoke an earlier completed check; a suite with any non-skip
  // result still participates, so a later failure cannot be hidden.
  const skippedSuites = new Set(
    cutoff == null
      ? []
      : [...bySuite]
          .filter(([, group]) =>
            group.every((check) => check.status === 'completed' && check.conclusion === 'skipped'),
          )
          .map(([suite]) => suite),
  );
  const byName = new Map();
  for (const check of eligible) {
    const group = byName.get(check.name) ?? [];
    group.push(check);
    byName.set(check.name, group);
  }
  for (const [name, group] of byName) {
    group.sort((a, b) => Number(b.id) - Number(a.id));
    const latest = group.find((check) => !skippedSuites.has(check.check_suite?.id)) ?? group[0];
    out[name] = latest.status === 'completed' ? String(latest.conclusion).toUpperCase() : 'PENDING';
    out.proof[name] = { id: latest.id, url: latest.details_url, completedAt: latest.completed_at };
  }
  return out;
}

export function pushArgs(r, expectedRemote) {
  return [
    'push',
    `--force-with-lease=refs/heads/${r.branch}:${expectedRemote ?? ''}`,
    'origin',
    `${r.head}:refs/heads/${r.branch}`,
  ];
}

export function queueStateFromChecks(checkRuns) {
  const check = checkRuns
    .filter((x) => x.name === 'Mergify Merge Queue')
    .sort((a, b) => Number(b.id) - Number(a.id))[0];
  if (!check) return 'unknown';
  if (['failure', 'cancelled', 'timed_out'].includes(check.conclusion)) return 'dequeued';
  const summary = String(check.output?.summary ?? '');
  const encoded = /itemprop="mergify\.v1\.([A-Za-z0-9_-]{1,8192})"/.exec(summary)?.[1];
  if (encoded) {
    try {
      const state = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')).state;
      if (['queued', 'waiting', 'merged', 'dequeued'].includes(state)) return state;
      if (['checking', 'waiting_for_bisection'].includes(state)) return 'queued';
    } catch {
      /* Unrecognized Mergify metadata is an unknown state. */
    }
  }
  const heading = /^### [^\n]+/m.exec(summary)?.[0] ?? '';
  if (/\b(?:Left the queue|Dequeued|Removed from the queue)\b/i.test(heading)) return 'dequeued';
  if (check.conclusion === 'success' || /\bMerged into\b/i.test(heading)) return 'merged';
  if (
    ['in_progress', 'queued'].includes(check.status) &&
    /\bWaiting for the failed checks\b/i.test(heading)
  )
    return 'waiting';
  if (['in_progress', 'queued'].includes(check.status) && /\*\*Entered the queue\*\*/.test(summary))
    return 'queued';
  return 'unknown';
}

export function selectBatch(pulls, prNumber, queuedAt) {
  const queuedTime = Date.parse(queuedAt ?? '');
  const matches = pulls.flatMap((p) => {
    if (
      !['mergify', 'app/mergify'].includes(p.author?.login) ||
      !/^mergify\/merge-queue\//.test(p.headRefName ?? '')
    )
      return [];
    // A stacked draft names earlier PRs after "stacked on"; only the leading
    // merged/checking list identifies PRs belonging to this batch.
    const title = p.title ?? '';
    const membership =
      /^merge queue:\s*(?:merged|checking)\s+(#\d+(?:\s*(?:,|\+)\s*#\d+)*)(?=:|\s+(?:together\s+)?on main\b)/i.exec(
        title,
      )?.[1];
    if (
      !membership &&
      /^merge queue\b/i.test(title) &&
      new RegExp(`#${prNumber}(?!\\d)`).test(title)
    )
      throw new Error('unrecognized_batch_title');
    if (!membership) return [];
    const included = [...membership.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    if (!included.includes(prNumber)) return [];
    // A closed draft from before this queue attempt is history. Waiting for
    // the retry draft must not pin the ledger to that earlier batch.
    if (
      p.state?.toUpperCase() === 'CLOSED' &&
      Number.isFinite(queuedTime) &&
      Number.isFinite(Date.parse(p.createdAt ?? '')) &&
      Date.parse(p.createdAt) < queuedTime
    )
      return [];
    return [{ p, included }];
  });
  const open = matches.filter(({ p }) => p.state?.toUpperCase() === 'OPEN');
  if (open.length > 1) throw new Error('ambiguous_batch');
  const match =
    open[0] ??
    matches.reduce(
      (newest, candidate) => (!newest || candidate.p.number > newest.p.number ? candidate : newest),
      null,
    );
  if (!match) return null;
  const { p, included } = match;
  return {
    number: p.number,
    head: p.headRefOid,
    base: p.baseRefName,
    state: p.state?.toUpperCase(),
    included,
    closedAttempts: matches
      .filter(({ p: candidate }) => candidate.state?.toUpperCase() === 'CLOSED')
      .map(({ p: candidate }) => ({ number: candidate.number, head: candidate.headRefOid })),
    mergeCommit: p.mergeCommit?.oid,
    mergedAt: p.mergedAt,
  };
}

/** The live adapter makes bounded exact-identity reads, never a repository-wide scan. */
export function livePort(r) {
  const gh = async (...args) => JSON.parse(await command('gh', args, r.worktree));
  const git = (...args) => command('git', args, r.worktree);
  const endpoint = (suffix) => `repos/${r.repo}/${suffix}`;
  return {
    local: async () => {
      const [repo, branch, head, dirty] = await Promise.all([
        git('remote', 'get-url', 'origin'),
        git('branch', '--show-current'),
        git('rev-parse', 'HEAD'),
        command('git', ['status', '--porcelain=v1', '--untracked-files=all'], r.worktree, false),
      ]);
      const identity = repo.match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i)?.[1];
      const dirtyPaths = dirty.split(/\r?\n/).filter(Boolean);
      return {
        repo: identity,
        branch,
        head,
        clean: dirtyPaths.length === 0,
        dirtyPaths,
        dirtyCount: dirtyPaths.length,
      };
    },
    remote: async () =>
      (await git('ls-remote', '--heads', 'origin', r.branch)).split(/\s/)[0] || null,
    remoteIsAncestor: async (before, head) => {
      return (await git('merge-base', before, head)) === before;
    },
    push: async (expectedRemote) => {
      await git(...pushArgs(r, expectedRemote));
    },
    pull: async () => {
      const x = await gh(
        'pr',
        'view',
        String(r.pr),
        '--repo',
        r.repo,
        '--json',
        'number,headRefOid,headRefName,baseRefName,state,isDraft,mergeCommit',
      );
      return {
        number: x.number,
        head: x.headRefOid,
        branch: x.headRefName,
        base: x.baseRefName,
        state: x.state?.toUpperCase(),
        draft: x.isDraft,
        mergeCommit: x.mergeCommit?.oid,
      };
    },
    checks: async (sha, completedBefore) => {
      const x = await gh('api', endpoint(`commits/${sha}/check-runs?per_page=100`));
      if (x.total_count > 100) throw new Error('checks_not_bounded');
      return selectChecks(x.check_runs ?? [], sha, r.repo, completedBefore);
    },
    queueComment: async (key) => {
      const x = await gh('api', endpoint(`issues/${r.pr}/comments?per_page=100`));
      if (x.length === 100) throw new Error('comments_not_bounded');
      return x.some((c) => c.body?.includes(`<!-- docket-deliver:${key} -->`));
    },
    queueState: async () => {
      const x = await gh('api', endpoint(`commits/${r.head}/check-runs?per_page=100`));
      if (x.total_count > 100) throw new Error('checks_not_bounded');
      return queueStateFromChecks(x.check_runs ?? []);
    },
    enqueue: async (key) => {
      await command(
        'gh',
        [
          'api',
          '-X',
          'POST',
          endpoint(`issues/${r.pr}/comments`),
          '-f',
          `body=@mergifyio queue\n<!-- docket-deliver:${key} -->`,
        ],
        r.worktree,
      );
    },
    batch: async (queuedAt) => {
      const x = await gh(
        'pr',
        'list',
        '--repo',
        r.repo,
        '--state',
        'all',
        '--search',
        `merge queue: #${r.pr}`,
        '--limit',
        '20',
        '--json',
        'number,title,headRefName,headRefOid,baseRefName,state,mergeCommit,mergedAt,createdAt,author',
      );
      return selectBatch(x, r.pr, queuedAt);
    },
    batchWorkflow: async (head) => {
      const x = await gh('api', endpoint(`actions/runs?head_sha=${head}&per_page=100`));
      if (x.total_count > 100) throw new Error('workflow_runs_not_bounded');
      const active = (x.workflow_runs ?? [])
        .filter(
          (run) =>
            run.head_sha === head &&
            ['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(run.status),
        )
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
      if (!active) return null;
      const jobs = await gh('api', endpoint(`actions/runs/${active.id}/jobs?per_page=100`));
      if (jobs.total_count > 100) throw new Error('workflow_jobs_not_bounded');
      const unfinished = (jobs.jobs ?? []).filter((job) => job.status !== 'completed');
      return {
        status: active.status,
        url: active.html_url,
        unfinishedJobs: unfinished.slice(0, 10).map((job) => job.name),
        unfinishedCount: unfinished.length,
      };
    },
    main: async () => {
      const ref = await gh('api', endpoint('git/ref/heads/main'));
      const c = await gh('api', endpoint(`git/commits/${ref.object.sha}`));
      return { sha: ref.object.sha, tree: c.tree.sha };
    },
    commit: async (sha) => {
      const c = await gh('api', endpoint(`git/commits/${sha}`));
      return { sha, tree: c.tree.sha, parents: c.parents?.map((parent) => parent.sha) };
    },
    isOnMain: async (sha) => {
      const x = await gh('api', endpoint(`compare/${sha}...main?per_page=1`));
      return ['ahead', 'identical'].includes(x.status);
    },
    baseIsAncestor: async (base, head) => {
      const x = await gh('api', endpoint(`compare/${base}...${head}?per_page=1`));
      return ['ahead', 'identical'].includes(x.status);
    },
    mergeDirect: async (sha) => {
      await command(
        'gh',
        [
          'api',
          '-X',
          'PUT',
          endpoint(`pulls/${r.pr}/merge`),
          '-f',
          `sha=${sha}`,
          '-f',
          `merge_method=${r.profile.method}`,
        ],
        r.worktree,
      );
    },
  };
}

async function main() {
  const file = process.argv[2];
  if (!file || process.argv.length !== 3)
    throw new Error('usage: node docket-deliver.mjs request.json');
  const r = validate(JSON.parse(await readFile(resolve(file), 'utf8')));
  if (
    r.profile.kind === 'mergify' &&
    !docketProfileMatches(await readFile(join(r.worktree, '.mergify.yml'), 'utf8'), r.profile)
  ) {
    console.log(JSON.stringify(hold('merge_profile_mismatch')));
    process.exitCode = 2;
    return;
  }
  const dir = join(process.env.LOCALAPPDATA ?? process.env.HOME ?? '.', 'docket-deliver');
  await mkdir(dir, { recursive: true });
  const stem = createHash('sha256').update(keyFor(r)).digest('hex');
  const ledgerPath = join(dir, `${stem}.json`);
  const lockPath = `${ledgerPath}.lock`;
  let lock;
  try {
    lock = await open(lockPath, 'wx');
  } catch {
    console.log(JSON.stringify(hold('ledger_locked')));
    return;
  }
  try {
    let ledger = {};
    try {
      ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    const output = await advance(r, livePort(r), ledger);
    const temporary = `${ledgerPath}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(ledger));
    await rename(temporary, ledgerPath);
    console.log(JSON.stringify(output));
    if (output.state === 'held') process.exitCode = 2;
  } finally {
    await lock.close();
    await rm(lockPath);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((e) => {
    console.log(
      JSON.stringify(
        hold(
          e.message === 'invalid_request' || e.message === 'invalid_profile'
            ? e.message
            : 'ledger_or_input_failure',
        ),
      ),
    );
    process.exitCode = 2;
  });
