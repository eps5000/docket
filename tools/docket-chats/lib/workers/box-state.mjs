// DKT-449: one deterministic decision point for the durable box record.
export const BOX_PHASES =
  'claiming creating preparing running stopping kept deleting settling closed'.split(' ');
export const BOX_EVENT_TYPES =
  'pulse result list exit work report wake park end requeue agent_exited custody_refused link_lost'.split(
    ' ',
  );

const safeToDelete = (r) => !r.mayWork || (r.remoteExit === 'confirmed' && r.origin === 'safe');
const nextKey = (r, kind) =>
  `${r.dispatchId}:${r.claimAttempt ?? 'legacy'}:${r.generation ?? 0}:${kind}`;
const finish = (r, kind, body) => {
  r.finish ??= { kind, body, key: nextKey(r, kind) };
};
const resetProof = (r) => {
  r.remoteExit = 'unknown';
  r.origin = 'unknown';
  r.stopDone = false;
};
function resetGeneration(r) {
  for (const key of [
    'createStartedAt',
    'createEndedAt',
    'startDeadlineAt',
    'firstAbsentAt',
    'launchId',
    'bootId',
    'createdBody',
    'deletedBody',
    'pendingReport',
    'finish',
    'outcome',
    'retryAction',
    'nextDueAt',
  ])
    r[key] = null;
  for (const key of [
    'createStarted',
    'createOutcomeUnknown',
    'mayWork',
    'setupDone',
    'credentialRestored',
    'reached',
    'createdReportAccepted',
    'deletedReportAccepted',
    'slotReleased',
    'pendingRunRelease',
  ])
    r[key] = false;
  r.sshAttempts = 0;
  r.createAttempt = 0;
  r.presence = 'absent';
  r.action = null;
  resetProof(r);
}
function unknownSsh(r, kind, now) {
  r.sshAttempts = (r.sshAttempts ?? 0) + 1;
  if (r.sshAttempts >= 3) {
    r.want = 'ended';
    r.pendingRunRelease = !r.custodyLost;
    r.phase = r.mayWork ? 'kept' : 'deleting';
    r.reason = `Box kept: ${kind} could not be confirmed after three tries`;
    if (!r.custodyLost) finish(r, 'end_dispatch', { outcome: 'failed', reason: r.reason });
  } else {
    r.retryAction = kind;
    r.nextDueAt = (now ?? 0) + 1000 * 2 ** r.sshAttempts;
  }
}

export function decideBox(before, event) {
  if (!BOX_PHASES.includes(before.phase) || !BOX_EVENT_TYPES.includes(event.type))
    throw new Error('Unknown box phase or event');
  const r = structuredClone(before);
  let action;
  const choose = (kind, details = {}) => {
    action = { kind, ...details };
    r.action = action;
  };
  const advance = () => {
    r.action = null;
  };

  if (
    event.type === 'pulse' &&
    r.startDeadlineAt &&
    event.now >= r.startDeadlineAt &&
    r.want === 'running' &&
    ['creating', 'preparing'].includes(r.phase)
  ) {
    r.want = 'ended';
    r.reason = 'Box start deadline reached';
    finish(r, r.phase === 'creating' ? 'requeue_dispatch' : 'end_dispatch', {
      reason: r.reason,
      outcome: 'failed',
    });
  }

  if (event.type === 'wake') {
    if (r.want !== 'ended' && !r.custodyLost) {
      r.wakePending = true;
      r.want = 'running';
    }
  } else if (event.type === 'park') {
    r.wakePending = false;
    if (r.want !== 'ended') {
      r.want = 'parked';
      if (r.phase === 'running' || r.phase === 'preparing') r.phase = 'stopping';
    }
  } else if (event.type === 'end' || event.type === 'custody_refused') {
    r.want = 'ended';
    r.wakePending = false;
    if (event.type === 'custody_refused') {
      r.custodyLost = true;
      r.reason = 'Runner lost custody of this box';
    }
    if (r.phase === 'running' || r.phase === 'preparing' || r.phase === 'kept')
      r.phase = 'stopping';
    if (r.phase === 'closed' && !r.dispatchEnded) r.phase = 'settling';
  } else if (event.type === 'requeue') {
    r.want = 'ended';
    r.finish = r.finish ?? {
      kind: 'requeue_dispatch',
      body: event.body,
      key: nextKey(r, 'requeue'),
    };
  } else if (event.type === 'agent_exited') {
    if (r.phase === 'running' || r.phase === 'preparing') {
      r.want = 'ended';
      r.phase = 'stopping';
      r.reason = 'Agent exited';
    } else if (r.phase === 'kept') r.phase = 'stopping';
  } else if (event.type === 'link_lost') {
    r.reason = 'Agent unreachable; checking remote exit';
  } else if (event.type === 'exit') {
    r.remoteExit = event.state;
    if (r.phase === 'running') {
      r.want = 'ended';
      r.phase = 'stopping';
    }
    if (event.state === 'confirmed') advance();
    else if (event.state === 'unknown' && r.action?.kind === 'confirm_exit') {
      advance();
      unknownSsh(r, 'confirm_exit', event.now);
    }
  } else if (event.type === 'work') {
    r.origin = event.state;
    advance();
    if (event.state === 'unsafe') {
      r.phase = 'kept';
      r.reason = 'Box kept: work is not confirmed on origin';
    } else if (event.state === 'unknown') {
      r.phase = 'kept';
      r.reason = 'Box kept: work could not be read';
    } else if (event.state === 'safe' && r.remoteExit === 'confirmed') {
      r.phase = r.want === 'running' ? 'preparing' : 'deleting';
    }
  } else if (event.type === 'list') {
    r.presence = event.presence;
    advance();
    if (event.presence === 'unknown' && event.now) r.nextDueAt = event.now + 60_000;
    if (r.phase === 'creating' && event.presence === 'absent') {
      if (!r.createOutcomeUnknown) {
        r.phase = 'settling';
        if (r.want === 'running') {
          r.want = 'ended';
          finish(r, 'end_dispatch', { outcome: 'failed', reason: r.reason ?? 'Box create failed' });
        }
      } else {
        r.firstAbsentAt ??= event.now;
        if (
          event.now &&
          r.createEndedAt &&
          r.firstAbsentAt &&
          event.now >= Math.max(r.createEndedAt, r.firstAbsentAt) + 30 * 60_000
        ) {
          r.phase = 'settling';
          r.givenUpCreate = {
            provider: r.provider,
            name: r.name,
            generation: r.generation,
            attempt: r.createAttempt,
            at: event.now,
          };
          if (r.want === 'running') {
            r.want = 'ended';
            finish(r, 'requeue_dispatch', { reason: 'Box create timed out' });
          }
        } else r.nextDueAt = event.now ? event.now + 60_000 : undefined;
      }
    }
    if (event.presence === 'absent' && (r.phase === 'deleting' || r.phase === 'kept'))
      r.phase = 'settling';
    if (event.presence === 'present' && r.phase === 'creating') {
      r.firstAbsentAt = undefined;
      r.phase = r.want === 'running' ? 'preparing' : 'deleting';
    }
  } else if (event.type === 'report') {
    if (event.status === 'accepted' && r.pendingReport) {
      if (r.pendingReport.kind === 'created') r.createdReportAccepted = true;
      if (r.pendingReport.kind === 'deleted' && r.presence === 'absent') {
        r.deletedReportAccepted = true;
        r.slotReleased = true;
      }
      r.pendingReport = null;
      advance();
    }
  } else if (event.type === 'result' && r.action) {
    const kind = r.action.kind;
    advance();
    if (event.outcome === 'done') {
      r.sshAttempts = 0;
      r.retryAction = undefined;
      r.nextDueAt = undefined;
      if (kind === 'claim') {
        r.phase = 'creating';
        r.wakePending = false;
      }
      if (kind === 'create') {
        r.createOutcomeUnknown = false;
        r.createEndedAt = event.now ?? r.createEndedAt;
        r.phase = r.want === 'running' ? 'preparing' : 'deleting';
        r.presence = 'present';
        r.pendingReport ??= {
          kind: 'created',
          body: r.createdBody ?? {
            dispatch_id: r.dispatchId,
            event: 'created',
            box_name: r.name,
            provider: r.provider,
          },
          key: nextKey(r, 'created'),
        };
      }
      if (kind === 'reach') r.reached = true;
      if (kind === 'setup') r.setupDone = true;
      if (kind === 'restore') r.credentialRestored = true;
      if (kind === 'launch') {
        r.phase = 'running';
        r.wakePending = false;
      }
      if (kind === 'stop') r.stopDone = true;
      if (kind === 'release_run') r.pendingRunRelease = false;
      if (kind === 'delete') r.presence = 'unknown';
      if (kind === 'end_dispatch' || kind === 'requeue_dispatch') {
        r.phase = 'closed';
        r.dispatchEnded = true;
      }
    } else if (event.outcome === 'not_done') {
      if (kind === 'claim' && !r.createStarted) r.phase = 'closed';
      else if (kind === 'create') {
        r.presence = 'unknown';
        r.createOutcomeUnknown = false;
        r.createEndedAt = event.now ?? r.createEndedAt;
        r.reason = event.reason ?? 'Box create failed';
      } else if (kind === 'delete') {
        r.reason = 'Box deletion was refused';
        r.nextDueAt = event.now ? event.now + 60_000 : undefined;
      } else if (['stop', 'confirm_exit', 'prove_work'].includes(kind)) {
        r.phase = 'kept';
        r.reason = `Box kept: ${kind} could not be confirmed`;
      } else if (['reach', 'setup', 'restore', 'launch'].includes(kind)) {
        r.want = 'ended';
        r.phase = r.mayWork ? 'stopping' : 'deleting';
        r.reason = `Box ${kind} failed`;
      }
    } else if (event.outcome === 'unknown') {
      r.reason = `Box ${kind} result is unknown`;
      if (
        ['reach', 'setup', 'restore', 'launch', 'stop', 'confirm_exit', 'prove_work'].includes(kind)
      )
        unknownSsh(r, kind, event.now);
      if (kind === 'create') {
        r.createOutcomeUnknown = true;
        r.createEndedAt = event.now ?? r.createEndedAt;
      }
      if (kind === 'create' || kind === 'delete') r.presence = 'unknown';
      if (['claim', 'delete'].includes(kind) && event.now) r.nextDueAt = event.now + 60_000;
    }
  }

  if (
    ['park', 'end', 'custody_refused'].includes(event.type) &&
    (r.action?.kind === 'launch' ||
      (r.action?.kind === 'report' && r.pendingReport?.kind === 'created'))
  )
    advance();

  // A saved intent is replayed by its executor after reconciliation, not replaced.
  if (!r.action && !action) {
    if (r.nextDueAt && (event.type !== 'pulse' || event.now < r.nextDueAt)) {
      r.awaits = ['pulse'];
      return { record: r, action: undefined };
    }
    if (event.type === 'pulse' && r.nextDueAt && event.now >= r.nextDueAt && !r.retryAction)
      r.nextDueAt = undefined;
    if (r.retryAction) {
      if (event.type === 'pulse' && event.now >= r.nextDueAt) {
        const retry = r.retryAction;
        r.retryAction = undefined;
        r.nextDueAt = undefined;
        choose(retry);
      } else {
        r.awaits = ['pulse'];
        return { record: r, action: undefined };
      }
    }
    if (r.phase === 'claiming') choose('claim');
    else if (r.phase === 'creating') {
      if (r.want !== 'running' && !r.createStarted) r.phase = 'deleting';
      else if (r.want !== 'running' && !r.createOutcomeUnknown) choose('list');
      else if (r.createOutcomeUnknown) {
        if (!r.nextDueAt || (event.now && event.now >= r.nextDueAt)) {
          r.nextDueAt = undefined;
          choose('list');
        }
      } else if (r.presence === 'unknown') choose('list');
      else {
        r.createStartedAt ??= event.now;
        r.startDeadlineAt ??= event.now ? event.now + 39 * 60_000 : null;
        r.createAttempt = (r.createAttempt ?? 0) + 1;
        r.createStarted = true;
        choose('create');
      }
    }
    if (r.phase === 'preparing' && !action) {
      if (r.want !== 'running') r.phase = r.mayWork ? 'stopping' : 'deleting';
      else if (r.pendingReport) choose('report', { key: r.pendingReport.key });
      else if (!r.reached) choose('reach');
      else if (!r.setupDone) choose('setup');
      else if (!r.credentialRestored) choose('restore');
      else if (!r.createdReportAccepted) {
        r.pendingReport ??= {
          kind: 'created',
          body: r.createdBody ?? {
            dispatch_id: r.dispatchId,
            event: 'created',
            box_name: r.name,
            provider: r.provider,
          },
          key: nextKey(r, 'created'),
        };
        choose('report', { key: r.pendingReport.key });
      } else {
        r.mayWork = true;
        resetProof(r);
        choose('launch');
      }
    }
    if (r.phase === 'running' && r.want !== 'running' && !action) r.phase = 'stopping';
    if (r.phase === 'stopping' && !action) {
      if (!r.mayWork) r.phase = 'deleting';
      else if (r.remoteExit !== 'confirmed') choose(r.stopDone ? 'confirm_exit' : 'stop');
      else if (r.want === 'running' && r.wakePending) r.phase = 'preparing';
      else if (r.origin !== 'safe') choose('prove_work');
      else r.phase = 'deleting';
    }
    if (r.phase === 'kept' && !action) {
      if (r.presence === 'absent') r.phase = 'settling';
      else if (r.want === 'running' && r.wakePending) {
        r.phase = 'stopping';
        if (r.remoteExit !== 'confirmed') choose(r.stopDone ? 'confirm_exit' : 'stop');
        else r.phase = 'preparing';
      } else if (r.pendingRunRelease) choose('release_run');
      else if (r.want === 'ended' && !r.custodyLost) {
        finish(r, 'end_dispatch', { outcome: 'failed', reason: r.reason });
        choose('end_dispatch', { key: r.finish.key });
      } else if (r.origin === 'safe' && safeToDelete(r) && r.want !== 'running')
        r.phase = 'deleting';
      else if (event.type === 'end' || event.type === 'park') r.phase = 'stopping';
      else if (event.type === 'pulse') choose('list');
    }
    if (r.phase === 'deleting' && !action) {
      if (!safeToDelete(r)) {
        r.phase = 'kept';
        r.reason = 'Box kept: delete proof is incomplete';
      } else if (r.presence === 'absent') r.phase = 'settling';
      else if (r.presence === 'unknown') choose('list');
      else choose('delete');
    }
    if (r.phase === 'settling' && !action) {
      if (r.presence !== 'absent') choose('list');
      else if (!r.deletedReportAccepted) {
        if (r.custodyLost && r.pendingReport?.kind === 'created') r.pendingReport = null;
        r.pendingReport ??= {
          kind: 'deleted',
          body: r.deletedBody ?? {
            dispatch_id: r.dispatchId,
            event: 'deleted',
            box_name: r.name,
            provider: r.provider,
            box_hours: 0,
          },
          key: nextKey(r, 'deleted'),
        };
        choose('report', { key: r.pendingReport.key });
      } else if (r.pendingRunRelease) choose('release_run');
      else if (r.custodyLost) r.phase = 'closed';
      else if (r.finish) choose(r.finish.kind, { key: r.finish.key });
      else if (r.want === 'ended') {
        r.finish = { kind: 'end_dispatch', body: r.endBody, key: nextKey(r, 'end') };
        choose('end_dispatch', { key: r.finish.key });
      } else r.phase = 'closed';
    }
    if (r.phase === 'closed' && r.wakePending && r.want !== 'ended' && !r.custodyLost && !action) {
      r.generation = (r.generation ?? 0) + 1;
      resetGeneration(r);
      r.phase = 'claiming';
      choose('claim');
    }
  }
  if (r.action?.kind === 'delete' && !safeToDelete(r)) {
    r.action = null;
    action = undefined;
    r.phase = 'kept';
    r.reason = 'Box kept: delete proof is incomplete';
  }
  if (r.phase !== 'closed' && !r.action && !action) r.awaits = ['pulse'];
  return { record: r, action: action ?? r.action ?? undefined };
}
