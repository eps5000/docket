/** DKT-578: the saved facts and the ordered box decision table, design v6.9. */
const MIN = 60_000;
const HOUR = 60 * MIN;
const KEPT = 'Box kept: work may not be on origin';
const VANISHED = 'Box vanished with unpushed or unknown work';
const SLOW_DELETE = 'Box cannot be deleted after one hour';
const UNREADABLE = 'Box listing unreadable for more than one hour';
const safeText = (text) =>
  String(text || 'Box work stopped')
    .trim()
    .slice(0, 300) || 'Box work stopped';
const keyFor = (r, kind, seq) => `${r.dispatchId}:${r.claimAttempt}:${kind}:${seq}`;
const isGone = (r, now) =>
  r.seen === 'absent' &&
  r.absentSince !== null &&
  now - r.absentSince > (r.create === 'unclear' ? 30 : 1) * MIN &&
  r.seenAt > r.absentSince + (r.create === 'unclear' ? 30 : 1) * MIN;
const stoppedFor = (r) => !!r.launch && r.finish.launchId === r.launch && r.finish.stopped;
const safe = (r) => !r.launch || (stoppedFor(r) && r.finish.clean);
const stopped = (r, now) =>
  stoppedFor(r) || (r.lastContact !== null && now - r.lastContact >= 3 * MIN);

export function newBoxRecord({ dispatchId, claimAttempt, provider, boxName, givenUpCreates = [] }) {
  return {
    dispatchId,
    claimAttempt,
    provider,
    boxName,
    generation: 1,
    givenUpCreates: [...givenUpCreates],
    want: 'run',
    reason: '',
    by: '',
    run: 'none',
    runBound: false,
    custody: 'held',
    claim: 'not_sent',
    claimAt: null,
    reserved: false,
    create: 'not_sent',
    createAt: null,
    prepare: 'not_tried',
    deleteSent: null,
    strayDeleteAt: null,
    launch: null,
    agent: 'none',
    launches: 0,
    launchedEver: false,
    finished: false,
    finish: { launchId: null, stopped: false, clean: false, tries: 0 },
    lastContact: null,
    interruptedSinceStarting: false,
    seen: 'unknown',
    seenAt: null,
    absentSince: null,
    told: false,
    tellRefusals: 0,
    stopTried: false,
    acceptedState: 'none',
    acceptedParkReason: '',
    owed: {},
    step: null,
    pause: {},
    seq: 0,
    ended: false,
    parkRefusals: 0,
    releaseRefusals: 0,
    closed: false,
    beatDue: false,
    startingAt: null,
    deletedAccepted: false,
  };
}

function issue(r, row, kind, now, body, repeat = false) {
  const pause = r.pause[row];
  const blocks =
    pause?.kind === kind ||
    (pause?.kind === 'delete_cycle' && (kind === 'list' || kind === 'delete')) ||
    pause?.kind === 'all';
  if (pause && now < pause.until && blocks)
    return { record: r, action: null, row, next: pause.until };
  if (pause && now >= pause.until) delete r.pause[row];
  const saved = repeat && r.owed[kind];
  const key = saved?.key ?? keyFor(r, kind, ++r.seq);
  if (saved) body = saved.body;
  if (
    [
      'report_starting',
      'report_parked',
      'report_deleted',
      'end_dispatch',
      'requeue_dispatch',
    ].includes(kind)
  )
    r.owed[kind] = { key, body };
  if (kind === 'claim') r.owed.claim = { key, body };
  r.step = { kind, key, row, body: body ?? null, sentAt: now };
  return { record: r, action: { kind, key, ...(body !== undefined && { body }) }, row, next: null };
}
function wait(r, row, until = null) {
  return { record: r, action: null, row, next: until };
}
function report(r, row, kind, now, body) {
  return issue(r, row, kind, now, body, !!r.owed[kind]);
}
function stateBody(r, state, now, reason) {
  return {
    idempotency_key: keyFor(r, `report_${state}`, r.seq + 1),
    state,
    ...(reason ? { reason: safeText(reason) } : {}),
    observed_at: new Date(now).toISOString(),
  };
}
function settlement(r, now) {
  if (r.custody === 'lost') return null;
  if (r.run === 'parked' || (r.run === 'held' && !r.runBound)) {
    if (r.releaseRefusals < 3) return { kind: 'release_run' };
  }
  if (!r.ended) {
    const queue =
      r.deletedAccepted &&
      r.acceptedState === 'starting' &&
      r.run === 'none' &&
      ['refused_capacity', 'unclear'].includes(r.create) &&
      r.by !== 'owner' &&
      r.by !== 'ticket' &&
      !r.launch;
    if (queue) {
      const body = {
        idempotency_key: keyFor(r, 'requeue_dispatch', r.seq + 1),
        reason: safeText(r.reason),
      };
      return { kind: 'requeue_dispatch', body };
    }
    const outcome = r.finished ? 'ended' : 'failed';
    const releaseFailure =
      r.releaseRefusals >= 3 && (r.run === 'parked' || (r.run === 'held' && !r.runBound));
    const body = {
      idempotency_key: keyFor(r, 'end_dispatch', r.seq + 1),
      outcome,
      reason: safeText(
        `${r.reason || (outcome === 'ended' ? 'Worker finished' : 'Box work stopped')}${releaseFailure ? '; run could not be released' : ''}`,
      ),
      observed_at: new Date(now).toISOString(),
    };
    return { kind: 'end_dispatch', body };
  }
  return null;
}

function sendSettlement(r, row, now) {
  const due = settlement(r, now);
  if (!due) return null;
  return due.kind === 'release_run'
    ? issue(r, row, due.kind, now)
    : report(r, row, due.kind, now, due.body);
}

function keepAction(r, row, now) {
  if (r.launch && stopped(r, now) && !r.stopTried && r.create === 'done' && r.seen === 'present')
    return issue(r, row, 'stop_box', now);
  if (
    !r.told &&
    r.tellRefusals < 3 &&
    !r.ended &&
    !r.owed.end_dispatch &&
    !r.owed.requeue_dispatch &&
    r.custody === 'held' &&
    (r.pause[row]?.kind !== 'tell' || now >= r.pause[row].until)
  )
    return issue(r, row, 'tell', now, { reason: r.seen === 'absent' ? VANISHED : KEPT });
  if (r.want === 'end' && (!r.launch || stopped(r, now)) && !r.ended) {
    const settling = sendSettlement(r, row, now);
    if (settling) return settling;
  }
  if (r.seenAt === null || now - r.seenAt >= 10 * MIN) return issue(r, row, 'list', now);
  const listDue = r.seenAt + 10 * MIN;
  const stopDue =
    r.launch && !stopped(r, now) && r.lastContact !== null ? r.lastContact + 3 * MIN : listDue;
  return wait(r, row, Math.min(listDue, stopDue));
}

function applyAnswer(r, e, now) {
  const s = r.step;
  if (!s || e.key !== s.key) return;
  r.step = null;
  const done = e.result === 'done',
    refused = e.result === 'refused';
  if (!done) {
    r.pause[s.row] = { kind: s.kind, until: now + MIN };
    if (s.kind === 'report_deleted') r.pause['3a'] = { kind: s.kind, until: now + MIN };
    if (s.kind === 'report_starting') r.pause['4a'] = { kind: s.kind, until: now + MIN };
  }
  if (e.over) {
    r.run = 'over';
    if (r.want !== 'end') {
      r.want = 'end';
      r.reason = 'Run is over';
      r.by = 'docket';
    }
  }
  if (
    [
      'report_starting',
      'report_parked',
      'report_deleted',
      'end_dispatch',
      'requeue_dispatch',
    ].includes(s.kind)
  ) {
    if (done) delete r.owed[s.kind];
  }
  switch (s.kind) {
    case 'claim':
      r.claim = done ? 'accepted' : refused ? 'refused' : 'sent';
      if (done || refused) delete r.owed.claim;
      if (done) {
        r.reserved = true;
        r.acceptedState = 'starting';
        r.startingAt = now;
        r.claimAt ??= now;
        r.interruptedSinceStarting = false;
      }
      if (refused) {
        r.want = 'end';
        r.reason = 'Claim refused';
        r.by = 'docket';
      }
      break;
    case 'heartbeat':
      if (refused) {
        r.custody = 'lost';
        r.want = 'end';
        r.by = 'docket';
        r.beatDue = false;
      } else if (done) r.beatDue = false;
      break;
    case 'report_starting':
      if (done) {
        r.reserved = true;
        r.acceptedState = 'starting';
        r.startingAt = now;
        r.interruptedSinceStarting = false;
      }
      if (refused) {
        delete r.owed.report_starting;
        r.reserved = false;
        r.deletedAccepted = true;
        r.pause['4c'] = { kind: 'report_starting', until: now + 10 * MIN };
      }
      break;
    case 'report_parked':
      if (done) {
        r.acceptedState = 'parked';
        r.acceptedParkReason = s.body?.reason ?? '';
      }
      break;
    case 'report_deleted':
      if (done) {
        r.reserved = false;
        r.deletedAccepted = true;
        r.createAt = null;
      }
      break;
    case 'park_run':
      if (done) r.run = 'parked';
      else if (e.over) {
        r.run = 'over';
        if (r.want !== 'end') {
          r.want = 'end';
          r.reason = 'Run is over';
          r.by = 'docket';
        }
      } else if (refused) r.parkRefusals++;
      break;
    case 'release_run':
      if (done || e.over) {
        r.run = 'over';
      } else if (refused) {
        r.releaseRefusals++;
      }
      break;
    case 'end_dispatch':
    case 'requeue_dispatch':
      if (done) r.ended = true;
      break;
    case 'list':
      if (done) {
        const wasPresent = r.seen === 'present';
        r.seen = e.present ? 'present' : 'absent';
        r.seenAt = now;
        if (s.row !== '5' && !(r.pause[s.row]?.kind === 'tell' && now < r.pause[s.row].until))
          r.pause[s.row] = { kind: 'list', until: now + MIN };
        if (s.row === '5' && r.strayDeleteAt !== null)
          r.pause['5'] = {
            kind: 'delete_cycle',
            until: now + (now - r.strayDeleteAt < 5 * MIN ? 5 : 10) * MIN,
          };
        if (!e.present && wasPresent && !safe(r)) r.told = false;
        if (e.present) r.absentSince = null;
        else if (r.absentSince === null) r.absentSince = now;
        if (
          !e.present &&
          r.create === 'unclear' &&
          now - r.absentSince > 30 * MIN &&
          !r.givenUpCreates.includes(r.boxName)
        )
          r.givenUpCreates.push(r.boxName);
      }
      break;
    case 'create':
      if (done) {
        r.create = 'done';
        r.seen = 'present';
        r.seenAt = now;
        r.told = false;
      } else {
        r.create = refused ? (e.capacity ? 'refused_capacity' : 'refused_other') : 'unclear';
        if (r.want === 'run' && r.run === 'parked' && refused && e.capacity) {
          r.pause['11'] = { kind: 'delete_cycle', until: now + 10 * MIN };
        } else if (r.want === 'run' && r.launches === 0) {
          r.want = 'end';
          r.reason = refused
            ? e.capacity
              ? 'No box capacity'
              : 'Box create refused'
            : 'Box create unclear';
        }
      }
      break;
    case 'prepare':
      r.prepare = done ? 'done' : 'failed';
      if (!done && r.want === 'run') {
        r.want = 'end';
        r.reason = 'Box prepare failed';
      }
      break;
    case 'launch':
      r.agent = done ? 'running' : 'interrupted';
      r.lastContact = now;
      if (!done) r.interruptedSinceStarting = true;
      if (done) {
        r.launches = 0;
        r.run = e.run === 'open' ? 'held' : r.run;
        r.runBound = e.run === 'open';
        r.acceptedState = 'working';
      }
      if (e.over) {
        r.run = 'over';
        r.want = 'end';
      }
      break;
    case 'finish':
      if (done && e.launch_id === r.launch && e.stopped) {
        r.finish = { launchId: r.launch, stopped: true, clean: !!e.clean, tries: r.finish.tries };
        if (r.agent !== 'ended') r.agent = 'interrupted';
        if (e.run === 'open') r.run = 'held';
        if (e.run === 'parked') r.run = 'parked';
        if (e.run === 'over') {
          r.run = 'over';
          r.want = 'end';
        }
        r.pause['9'] = { kind: 'finish', until: now + MIN };
      } else {
        r.finish.tries++;
        r.pause['9'] = {
          kind: 'finish',
          until: now + [0, 1, 4][Math.min(r.finish.tries, 2)] * MIN,
        };
      }
      break;
    case 'delete':
      r.seen = 'unknown';
      r.absentSince = null;
      if (s.row === '5')
        r.pause['5'] = {
          kind: 'delete_cycle',
          until: now + (now - r.strayDeleteAt < MIN ? 1 : 10) * MIN,
        };
      if (s.row === '11')
        r.pause['11'] = {
          kind: 'delete_cycle',
          until: now + (now - r.deleteSent < MIN ? 1 : now - r.deleteSent < 6 * MIN ? 5 : 10) * MIN,
        };
      break;
    case 'tell':
      if (done) r.told = true;
      if (refused) r.tellRefusals++;
      break;
    case 'stop_box':
      r.stopTried = true;
      break;
  }
  if (s.kind === 'list' && s.row === '11')
    r.pause['11'] = {
      kind: 'delete_cycle',
      until:
        now +
        (r.create === 'unclear' ? 10 : r.deleteSent ? (now - r.deleteSent < 6 * MIN ? 5 : 10) : 5) *
          MIN,
    };
}

export function decideBox(record, event, now) {
  const r = structuredClone(record);
  // Events change facts only. The table below is the only action selection.
  if (event.type === 'restarted') {
    if (r.step) {
      if (r.step.kind === 'create') {
        r.create = 'unclear';
      }
      if (r.step.kind === 'prepare') r.prepare = 'failed';
      if (r.step.kind === 'launch') {
        r.agent = 'interrupted';
        r.interruptedSinceStarting = true;
        r.lastContact = now;
      }
      r.step = null;
    }
    if (r.agent === 'running') {
      r.agent = 'interrupted';
      r.interruptedSinceStarting = true;
    }
    if (r.claim === 'accepted') r.beatDue = true;
    if (r.run === 'parked' && r.want === 'park')
      r.pause['7a'] = { kind: 'launch', until: now + 10 * MIN };
  } else if (event.type === 'answer') applyAnswer(r, event, now);
  else if (event.type === 'custody_lost') {
    r.custody = 'lost';
    if (r.want !== 'end') {
      r.want = 'end';
      r.reason = 'Custody lost';
      r.by = 'docket';
    }
  } else if (event.type === 'run_over') {
    r.run = 'over';
    if (r.want !== 'end') {
      r.want = 'end';
      r.reason = 'Run is over';
      r.by = 'docket';
    }
  } else if (event.type === 'agent') {
    if (event.state === 'heard') {
      r.lastContact = now;
      if (r.agent === 'running') {
        r.seen = 'unknown';
        r.absentSince = null;
      }
    } else if (event.state === 'link_lost' && r.agent === 'running') {
      r.agent = 'interrupted';
      r.interruptedSinceStarting = true;
    } else if (
      event.state === 'ended' &&
      (r.agent === 'running' || (r.agent === 'interrupted' && r.run === 'over' && !stoppedFor(r)))
    ) {
      const workerFinished = r.run === 'over';
      r.agent = 'ended';
      if (workerFinished) r.finished = true;
      if (r.want === 'run') {
        r.want = 'end';
        r.reason = 'Agent ended';
      }
    }
  } else if (event.type === 'want') {
    const replacement =
      r.want === 'end' &&
      event.want === 'end' &&
      (event.by === 'owner' || event.by === 'ticket') &&
      r.by !== 'owner' &&
      r.by !== 'ticket' &&
      !r.ended &&
      !r.owed.end_dispatch &&
      !r.owed.requeue_dispatch;
    if (r.want !== 'end' || replacement) {
      const previousWant = r.want;
      r.want = event.want;
      r.reason = safeText(event.reason);
      r.by = event.by;
      if (event.want === 'park' && event.by === 'worker') r.run = 'parked';
      if (event.want === 'park' && previousWant !== 'park') r.parkRefusals = 0;
      if (event.want === 'run' && previousWant === 'park') {
        r.launches = 0;
        r.parkRefusals = 0;
      }
      if (event.want === 'park' && r.owed.report_parked?.body?.reason !== r.reason)
        delete r.owed.report_parked;
      if (event.want === 'run' && r.agent === 'running') {
        r.agent = 'interrupted';
        r.interruptedSinceStarting = true;
      }
      if (event.want === 'end' && r.agent === 'running') {
        r.agent = 'interrupted';
        r.interruptedSinceStarting = true;
      }
      if (event.want === 'run' || (event.want === 'end' && previousWant !== 'end'))
        r.finish.tries = 0;
    }
  }
  const gone = isGone(r, now);
  // 0 Closed.
  if (r.closed) return wait(r, '0');
  // 1 One call, or the required heartbeat after a restart.
  if (r.step) return wait(r, '1');
  if (r.beatDue && r.claim === 'accepted') return issue(r, '1', 'heartbeat', now);
  // 2 Contradictory or unknown saved facts are kept and told by row 10.
  const invalid =
    !['run', 'park', 'end'].includes(r.want) ||
    !['none', 'held', 'parked', 'over'].includes(r.run) ||
    !['held', 'lost'].includes(r.custody) ||
    !['not_sent', 'sent', 'accepted', 'refused'].includes(r.claim) ||
    !['not_sent', 'done', 'refused_capacity', 'refused_other', 'unclear'].includes(r.create) ||
    !['not_tried', 'done', 'failed'].includes(r.prepare) ||
    !['none', 'running', 'interrupted', 'ended'].includes(r.agent) ||
    !['present', 'absent', 'unknown'].includes(r.seen) ||
    (r.finish.stopped && r.finish.launchId !== r.launch) ||
    (r.create.startsWith('refused') &&
      r.seen === 'present' &&
      (!r.givenUpCreates.includes(r.boxName) || r.launchedEver));
  if (!gone && invalid) {
    if (r.want === 'run') {
      r.want = 'end';
      r.reason = 'Box facts contradict each other';
    }
    if (r.want === 'park' && r.run === 'none') {
      r.want = 'end';
      r.reason = 'Park has no run';
    }
    return keepAction(r, '2', now);
  }
  // 3 Claim first; an unanswered claim is replayed even after want changes.
  if (r.claim === 'sent') return issue(r, '3', 'claim', now, undefined, true);
  if (r.claim === 'not_sent' && r.want === 'run') {
    r.claim = 'sent';
    return issue(r, '3', 'claim', now);
  }
  if (r.claim === 'not_sent' || r.claim === 'refused') {
    r.closed = true;
    return wait(r, '0');
  }
  // 3a Repeat an unaccepted deletion report before any later row.
  if (r.owed.report_deleted) return report(r, '3a', 'report_deleted', now);
  // 4a Renew an old starting slot through a parked report.
  const refreshStarting =
    r.custody === 'held' &&
    r.acceptedState === 'starting' &&
    r.reserved &&
    r.startingAt &&
    now - r.startingAt >= 15 * MIN &&
    !r.ended &&
    !r.owed.end_dispatch &&
    !r.owed.requeue_dispatch &&
    !(r.create !== 'not_sent' && gone);
  const finishRefresh =
    r.custody === 'held' &&
    r.owed.report_starting &&
    r.acceptedState === 'parked' &&
    !r.ended &&
    !r.owed.end_dispatch &&
    !r.owed.requeue_dispatch;
  if (refreshStarting || finishRefresh) {
    if (finishRefresh) return report(r, '4a', 'report_starting', now);
    if (!r.owed.report_starting) {
      const body = stateBody(r, 'starting', now);
      r.owed.report_starting = { key: body.idempotency_key, body };
      r.seq++;
    }
    return report(
      r,
      '4a',
      'report_parked',
      now,
      stateBody(r, 'parked', now, r.want === 'park' ? r.reason : 'Preparing box'),
    );
  }
  // 4b Park is reported before finish; park the run after the worker can stop.
  if (r.want === 'park' && r.custody === 'held') {
    if (r.acceptedState !== 'parked' || r.acceptedParkReason !== r.reason)
      return report(r, '4b', 'report_parked', now, stateBody(r, 'parked', now, r.reason));
    if (r.run === 'held' && r.parkRefusals < 3 && (r.agent === 'running' || stoppedFor(r)))
      return issue(r, '4b', 'park_run', now);
  }
  // 4c Restore the slot and working state before launching again.
  if (
    r.want === 'run' &&
    r.custody === 'held' &&
    !(r.create !== 'not_sent' && gone && r.deletedAccepted) &&
    (!r.reserved || r.interruptedSinceStarting)
  ) {
    if (r.acceptedState !== 'parked')
      return report(
        r,
        '4c',
        'report_parked',
        now,
        stateBody(r, 'parked', now, r.reason || 'Agent interrupted'),
      );
    const starting = report(r, '4c', 'report_starting', now, stateBody(r, 'starting', now));
    if (starting.action && !r.reserved) {
      r.reserved = true;
      r.deletedAccepted = false;
    }
    return starting;
  }
  // 5 List before first create and dispose of a given-up name.
  if (r.want === 'run' && r.create === 'not_sent') {
    if (
      !r.told &&
      r.tellRefusals < 3 &&
      (r.pause['5']?.kind !== 'tell' || now >= r.pause['5'].until) &&
      ((r.strayDeleteAt !== null && now - r.strayDeleteAt >= HOUR) ||
        (r.seen === 'unknown' && r.claimAt !== null && now - r.claimAt >= HOUR))
    ) {
      return issue(r, '5', 'tell', now, {
        reason: r.strayDeleteAt !== null ? SLOW_DELETE : UNREADABLE,
      });
    }
    if (r.strayDeleteAt !== null && gone) {
      r.strayDeleteAt = null;
      r.told = false;
      delete r.pause['5'];
    }
    if (r.seen === 'unknown' || (r.strayDeleteAt !== null && !gone)) {
      if (r.seen === 'present') {
        const deleting = issue(r, '5', 'delete', now);
        if (deleting.action) r.strayDeleteAt ??= now;
        return deleting;
      }
      return issue(r, '5', 'list', now);
    }
    if (r.seen === 'present' && r.givenUpCreates.includes(r.boxName) && !r.launchedEver) {
      const deleting = issue(r, '5', 'delete', now);
      if (deleting.action) r.strayDeleteAt ??= now;
      return deleting;
    }
    if (r.seen === 'present') {
      r.want = 'end';
      r.reason = 'Box name belongs to an unknown box';
    } else {
      const creating = issue(r, '5', 'create', now);
      if (creating.action) {
        r.create = 'sent';
        r.createAt = now;
        r.seen = 'unknown';
        r.absentSince = null;
      }
      return creating;
    }
  }
  // 6 One prepare step per created generation.
  if (
    r.want === 'run' &&
    r.create === 'done' &&
    !gone &&
    !r.deleteSent &&
    r.prepare === 'not_tried'
  )
    return issue(r, '6', 'prepare', now);
  // 7a Launch only after the previous launch is proven stopped.
  if (
    r.want === 'run' &&
    r.prepare === 'done' &&
    !gone &&
    !r.deleteSent &&
    r.agent !== 'running' &&
    (!r.launch || stoppedFor(r)) &&
    r.launches < 3
  ) {
    const launched = issue(r, '7a', 'launch', now, {
      continue_run: r.run === 'held' || r.run === 'parked',
    });
    if (launched.action) {
      r.launch = launched.action.key;
      r.launches++;
      r.launchedEver = true;
      r.told = false;
      r.tellRefusals = 0;
      r.stopTried = false;
      r.lastContact = now;
      r.finish = { launchId: null, stopped: false, clean: false, tries: 0 };
    }
    return launched;
  }
  // 7b Three real launches used.
  if (r.want === 'run' && r.launches >= 3 && stoppedFor(r)) {
    r.want = 'end';
    r.reason = 'Three launches used';
    r.pause['7b'] = { kind: 'all', until: now + 1 };
    return wait(r, '7b', now + 1);
  }
  // 8 A working agent is observed periodically.
  if (r.want === 'run' && r.agent === 'running') {
    if (!r.seenAt || now - r.seenAt >= 10 * MIN) return issue(r, '8', 'list', now);
    return wait(r, '8', r.seenAt + 10 * MIN);
  }
  // 9 Finish an uncertain or stopped agent, up to three unreachable checks.
  if (
    r.launch &&
    !gone &&
    !stoppedFor(r) &&
    r.finish.tries < 3 &&
    (r.agent !== 'running' || r.want !== 'run')
  ) {
    if (r.agent === 'running') {
      r.agent = 'interrupted';
      r.interruptedSinceStarting = true;
    }
    return issue(r, '9', 'finish', now, { launch_id: r.launch });
  }
  // 10 Keep unsafe or foreign boxes, stop safely if possible, and tell.
  if (!gone && (!safe(r) || (r.seen === 'present' && r.create === 'not_sent') || invalid)) {
    if (r.want === 'run' && (r.finish.tries >= 3 || r.launches >= 3 || invalid)) {
      r.want = 'end';
      r.reason = 'Box cannot be safely continued';
    }
    if (r.want === 'park' && r.run === 'none') {
      r.want = 'end';
      r.reason = 'Park has no run';
    }
    return keepAction(r, '10', now);
  }
  // 11 Delete only a safe box, after settling a run or agent that existed.
  if (
    !gone &&
    safe(r) &&
    (r.create !== 'not_sent' || (r.givenUpCreates.includes(r.boxName) && !r.launchedEver))
  ) {
    if (r.want === 'end' && (r.launch || r.run !== 'none') && !r.ended) {
      const settling = sendSettlement(r, '11', now);
      if (settling) return settling;
    }
    if (
      !r.told &&
      r.tellRefusals < 3 &&
      !r.ended &&
      !r.owed.end_dispatch &&
      !r.owed.requeue_dispatch &&
      r.custody === 'held' &&
      (r.pause['11']?.kind !== 'tell' || now >= r.pause['11'].until) &&
      ((r.deleteSent !== null && now - r.deleteSent >= HOUR) ||
        (r.seen === 'unknown' && r.createAt !== null && now - r.createAt >= HOUR))
    )
      return issue(r, '11', 'tell', now, {
        reason: r.deleteSent !== null ? SLOW_DELETE : UNREADABLE,
      });
    if (r.seen !== 'present') {
      if (r.pause['11']?.kind === 'delete_cycle' && now < r.pause['11'].until)
        return wait(r, '11', r.pause['11'].until);
      if (r.seenAt !== null && now - r.seenAt < MIN) return wait(r, '11', r.seenAt + MIN);
      return issue(r, '11', 'list', now);
    }
    const deleting = issue(r, '11', 'delete', now);
    if (deleting.action) r.deleteSent ??= now;
    return deleting;
  }
  // 12 Only confirmed absence can release a box slot.
  if (
    (gone || (r.create === 'not_sent' && r.seen !== 'present')) &&
    r.reserved &&
    !r.deletedAccepted
  ) {
    const hours =
      r.createAt === null
        ? 0
        : Math.min(8760, Math.max(0, ((r.seenAt ?? now) - r.createAt) / HOUR));
    const body = {
      idempotency_key: keyFor(r, 'report_deleted', r.seq + 1),
      dispatch_id: r.dispatchId,
      event: 'deleted',
      box_name: r.boxName,
      provider: r.provider,
      observed_at: new Date(now).toISOString(),
      box_hours: hours,
    };
    return report(r, '12', 'report_deleted', now, body);
  }
  // 13 Lost custody closes after physical cleanup and the permitted deletion report.
  if (r.custody === 'lost') {
    r.closed = true;
    return wait(r, '13');
  }
  // 14 End or requeue after deletion is accepted.
  if (r.want === 'end') {
    const settling = sendSettlement(r, '14', now);
    if (settling) return settling;
    r.closed = true;
    return wait(r, '0');
  }
  // 15 A parked run waits for its wake while checking it is still held.
  if (r.want === 'park') {
    if (r.run === 'none') {
      r.want = 'end';
      r.reason = 'Park has no run';
      r.pause['15'] = { kind: 'all', until: now + 1 };
      return wait(r, '15', now + 1);
    }
    return wait(r, '15');
  }
  // 16 A wake after confirmed deletion begins a new generation.
  if (r.want === 'run' && gone) {
    const identity = {
      dispatchId: r.dispatchId,
      claimAttempt: r.claimAttempt,
      provider: r.provider,
      boxName: r.boxName,
      givenUpCreates: r.givenUpCreates,
    };
    const fresh = newBoxRecord(identity);
    Object.assign(r, fresh, {
      generation: r.generation + 1,
      seq: r.seq,
      claim: r.claim,
      want: r.want,
      reason: r.reason,
      by: r.by,
      run: r.run,
      custody: r.custody,
      reserved: r.reserved,
      acceptedState: r.acceptedState,
      deletedAccepted: r.deletedAccepted,
      launchedEver: r.launchedEver,
      claimAt: now,
    });
    r.pause['16'] = { kind: 'all', until: now + 1 };
    return wait(r, '16', now + 1);
  }
  // 17 The default is nondestructive and visible.
  if (
    !r.told &&
    r.tellRefusals < 3 &&
    !r.ended &&
    !r.owed.end_dispatch &&
    !r.owed.requeue_dispatch &&
    r.custody === 'held'
  )
    return issue(r, '17', 'tell', now, { reason: 'Box state needs attention' });
  return wait(r, '17', now + 10 * MIN);
}
