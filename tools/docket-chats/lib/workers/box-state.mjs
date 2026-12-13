// DKT-449: one deterministic decision point for the durable box record.
export const BOX_PHASES = [
  'claiming',
  'creating',
  'preparing',
  'running',
  'stopping',
  'kept',
  'deleting',
  'settling',
  'closed',
];
export const BOX_EVENT_TYPES = [
  'pulse',
  'result',
  'list',
  'exit',
  'work',
  'report',
  'wake',
  'park',
  'end',
  'requeue',
  'agent_exited',
  'custody_refused',
  'link_lost',
];

const safeToDelete = (r) => !r.mayWork || (r.remoteExit === 'confirmed' && r.origin === 'safe');
const nextKey = (r, kind) => `${r.dispatchId}:${r.generation ?? 0}:${kind}`;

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

  if (event.type === 'wake') {
    r.wakePending = true;
    r.want = 'running';
  } else if (event.type === 'park') {
    r.want = 'parked';
    if (r.phase === 'running' || r.phase === 'preparing') r.phase = 'stopping';
  } else if (event.type === 'end' || event.type === 'custody_refused') {
    r.want = 'ended';
    if (event.type === 'custody_refused') r.reason = 'Runner lost custody of this box';
    if (r.phase === 'running' || r.phase === 'preparing' || r.phase === 'kept')
      r.phase = 'stopping';
    if (r.phase === 'closed') r.phase = 'settling';
  } else if (event.type === 'requeue') {
    r.want = 'ended';
    r.finish = r.finish ?? {
      kind: 'requeue_dispatch',
      body: event.body,
      key: nextKey(r, 'requeue'),
    };
  } else if (event.type === 'agent_exited') {
    r.want = 'ended';
    r.phase = 'stopping';
    r.reason = 'Agent exited';
  } else if (event.type === 'link_lost') {
    r.reason = 'Agent unreachable; checking remote exit';
  } else if (event.type === 'exit') {
    r.remoteExit = event.state;
    if (event.state === 'confirmed') advance();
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
    if (r.phase === 'creating' && event.presence === 'absent') {
      if (!r.createOutcomeUnknown) r.phase = 'settling';
      else {
        r.firstAbsentAt ??= event.now;
        if (
          event.now &&
          r.createEndedAt &&
          r.firstAbsentAt &&
          event.now >= Math.max(r.createEndedAt, r.firstAbsentAt) + 30 * 60_000
        )
          r.phase = 'settling';
        else r.nextDueAt = event.now ? event.now + 60_000 : undefined;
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
          body: r.createdBody,
          key: nextKey(r, 'created'),
        };
      }
      if (kind === 'reach') r.reached = true;
      if (kind === 'setup') r.setupDone = true;
      if (kind === 'restore') r.credentialRestored = true;
      if (kind === 'launch') r.phase = 'running';
      if (kind === 'stop') r.stopDone = true;
      if (kind === 'delete') r.presence = 'unknown';
      if (kind === 'end_dispatch' || kind === 'requeue_dispatch') r.phase = 'closed';
    } else if (event.outcome === 'not_done') {
      if (kind === 'claim' && !r.createStarted) r.phase = 'closed';
      else if (kind === 'create') {
        r.presence = 'unknown';
        r.createOutcomeUnknown = false;
        r.createEndedAt = event.now ?? r.createEndedAt;
      } else if (kind === 'delete') r.reason = 'Box deletion was refused';
      else if (['stop', 'confirm_exit', 'prove_work'].includes(kind)) {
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
      ) {
        r.sshAttempts = (r.sshAttempts ?? 0) + 1;
        if (r.sshAttempts >= 3) {
          r.phase = 'kept';
          r.reason = `Box kept: ${kind} could not be confirmed after three tries`;
        } else {
          r.retryAction = kind;
          r.nextDueAt = (event.now ?? 0) + 1000 * 2 ** r.sshAttempts;
        }
      }
      if (kind === 'create') {
        r.createOutcomeUnknown = true;
        r.createEndedAt = event.now ?? r.createEndedAt;
      }
      if (kind === 'create' || kind === 'delete') r.presence = 'unknown';
    }
  }

  // A saved intent is replayed by its executor after reconciliation, not replaced.
  if (!r.action && !action) {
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
      else if (r.createOutcomeUnknown) {
        if (!r.nextDueAt || (event.now && event.now >= r.nextDueAt)) {
          r.nextDueAt = undefined;
          choose('list');
        }
      } else if (r.presence === 'unknown') choose('list');
      else {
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
        choose('launch');
      }
    }
    if (r.phase === 'running' && r.want !== 'running' && !action) r.phase = 'stopping';
    if (r.phase === 'stopping' && !action) {
      if (!r.mayWork) r.phase = 'deleting';
      else if (r.remoteExit !== 'confirmed') choose(r.stopDone ? 'confirm_exit' : 'stop');
      else if (r.origin !== 'safe') choose('prove_work');
      else r.phase = 'deleting';
    }
    if (r.phase === 'kept' && !action) {
      if (r.presence === 'absent') r.phase = 'settling';
      else if (r.want === 'running' && r.wakePending) {
        r.wakePending = false;
        r.phase = 'preparing';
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
        r.pendingReport ??= { kind: 'deleted', body: r.deletedBody, key: nextKey(r, 'deleted') };
        choose('report', { key: r.pendingReport.key });
      } else if (r.finish) choose(r.finish.kind, { key: r.finish.key });
      else if (r.want === 'ended') {
        r.finish = { kind: 'end_dispatch', body: r.endBody, key: nextKey(r, 'end') };
        choose('end_dispatch', { key: r.finish.key });
      } else r.phase = 'closed';
    }
    if (r.phase === 'closed' && r.wakePending && !action) {
      r.generation = (r.generation ?? 0) + 1;
      r.createStarted = false;
      r.mayWork = false;
      r.setupDone = false;
      r.credentialRestored = false;
      r.reached = false;
      r.stopDone = false;
      r.remoteExit = 'unknown';
      r.origin = 'unknown';
      r.presence = 'absent';
      r.createdReportAccepted = false;
      r.deletedReportAccepted = false;
      r.slotReleased = false;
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
