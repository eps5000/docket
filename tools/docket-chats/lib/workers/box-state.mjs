/** DKT-578: the saved facts and the ordered box decision table, design v7.15. */
export const BOX_RECORD_ENUMS = Object.freeze({
  want: ['run', 'park', 'end'],
  run: ['none', 'maybe', 'held', 'parking', 'parked', 'over'],
  custody: ['held', 'lost'],
  claim: ['not_sent', 'sent', 'accepted', 'refused'],
  create: ['not_sent', 'sent', 'done', 'refused_capacity', 'refused_other', 'unclear'],
  prepare: ['not_tried', 'done', 'failed'],
  agent: ['none', 'running', 'interrupted', 'ended'],
  seen: ['present', 'absent', 'unknown'],
  acceptedState: ['none', 'starting', 'parked', 'working'],
  noticeFact: [null, 'kept', 'work_lost', 'cant_delete', 'cant_list', 'record_unknown'],
});
const MIN = 60_000;
const HOUR = 60 * MIN;
const KEPT = 'Box kept: work may not be on origin';
const VANISHED = 'Box vanished with unpushed or unknown work';
const SLOW_DELETE = 'Box cannot be deleted after one hour';
const UNREADABLE = 'Box listing unreadable for more than one hour';
const RECORD_UNKNOWN = 'Box record not understood; box and slot kept';
/** DKT-701: Docket reads these at the start of a parked report's reason, so they are its contract. */
export const NOTICE_TEXT = {
  kept: KEPT,
  work_lost: VANISHED,
  cant_delete: SLOW_DELETE,
  cant_list: UNREADABLE,
  record_unknown: RECORD_UNKNOWN,
};
const REPORT_KINDS = new Set([
  'report_starting',
  'report_parked',
  'report_deleted',
  'end_dispatch',
  'requeue_dispatch',
]);
const DOCKET_KINDS = new Set([
  ...REPORT_KINDS,
  'claim',
  'heartbeat',
  'park_run',
  'release_run',
  'tell',
]);
const safeText = (text) =>
  String(text || 'Box work stopped')
    .trim()
    .slice(0, 300)
    .trim() || 'Box work stopped';
const reasonWithNotice = (r, own) => {
  const notice = NOTICE_TEXT[r.notice.fact];
  if (!notice) return safeText(own);
  return safeText(`${notice}; ${safeText(own)}`);
};
function setNotice(r, fact) {
  if (r.notice.fact === fact) return;
  if (r.notice.fact === 'work_lost' && !r.notice.accepted) return;
  r.notice = { fact, accepted: false };
  r.tellRefusals = {};
}
function clearNotice(r, fact) {
  if (r.notice.fact === fact) {
    r.notice = { fact: null, accepted: false };
    r.tellRefusals = {};
  }
}
const keyFor = (r, kind, seq) => `${r.dispatchId}:${r.claimAttempt}:${kind}:${seq}`;
const isGone = (r, now) =>
  r.seen === 'absent' &&
  r.absentSince !== null &&
  now - r.absentSince > (r.create === 'unclear' ? 30 : 1) * MIN &&
  r.seenAt > r.absentSince + (r.create === 'unclear' ? 30 : 1) * MIN;
const stoppedFor = (r) => !!r.launch && r.finish.launchId === r.launch && r.finish.stopped;
const safe = (r) => !r.launch || (stoppedFor(r) && r.finish.clean);
const parkRunOwed = (r) =>
  r.want === 'park' &&
  r.custody === 'held' &&
  ['held', 'maybe', 'parking'].includes(r.run) &&
  (r.run === 'parking' || r.agent === 'running' || stoppedFor(r) || r.finish.tries >= 3);
const stopped = (r, now) =>
  stoppedFor(r) || (r.lastContact !== null && now - r.lastContact >= 3 * MIN);
const setEnd = (r, reason, by = 'docket', force = false) => {
  if (r.want !== 'end' && (force || r.want === 'run')) {
    r.want = 'end';
    r.reason = reason;
    r.by = by;
    r.finish.tries = 0;
    if (r.pause['9']) delete r.pause['9'].finish;
  }
};
function runOver(r, finished) {
  if (finished === true && !r.ended && !r.owed.end_dispatch && !r.owed.requeue_dispatch)
    r.finished = true;
  r.run = 'over';
  setEnd(r, 'The run ended in Docket', 'docket', true);
}
function interrupt(r) {
  r.agent = 'interrupted';
  r.interruptedSinceStarting = true;
}
const limitEnd = (r) => r.by === 'docket' && r.reason === 'investigator_limit';
const requeuePossible = (r) =>
  r.run === 'none' &&
  ['refused_capacity', 'unclear'].includes(r.create) &&
  !limitEnd(r) &&
  r.by !== 'owner' &&
  r.by !== 'ticket' &&
  !r.launch;
const shouldRenewStarting = (r) => r.want === 'run' || (r.want === 'end' && requeuePossible(r));
const startingRefreshDue = (r, now) =>
  r.want !== 'park' &&
  r.custody === 'held' &&
  r.acceptedState === 'starting' &&
  r.reserved &&
  r.startingAt !== null &&
  !r.ended &&
  !r.owed.end_dispatch &&
  !r.owed.requeue_dispatch &&
  !(r.create !== 'not_sent' && isGone(r, now));
const startingMayRenew = (r, now) => shouldRenewStarting(r) && startingRefreshDue(r, now);
const pauseUntil = (r, row, kind) => r.pause[row]?.[kind] ?? null;
const callPause = (r, row, kind, savedRow) =>
  Math.max(
    pauseUntil(r, row, kind) ?? 0,
    pauseUntil(r, savedRow, kind) ?? 0,
    DOCKET_KINDS.has(kind) ? (pauseUntil(r, 'docket', kind) ?? 0) : 0,
    ['create', 'prepare', 'launch'].includes(kind) ? (pauseUntil(r, '16', 'all') ?? 0) : 0,
  );
const firstDeleteAt = (r, row) =>
  row === '5' ? r.strayDeleteAt : (r.strayDeleteAt ?? r.deleteSent);
function setPause(r, row, kind, until) {
  const pauses = (r.pause[row] ??= {});
  pauses[kind] = Math.max(pauses[kind] ?? 0, until);
}
const listPauseMinutes = (r, row, at) => {
  if (['2', '8', '10'].includes(row)) return 10;
  const began = firstDeleteAt(r, row) ?? r.listAskedAt;
  const elapsed = at - (began ?? at);
  return elapsed < MIN ? 1 : elapsed < 6 * MIN ? 5 : 10;
};
function pauseAfterListingOrDelete(r, row, now) {
  const until = now + listPauseMinutes(r, row, now) * MIN;
  setPause(r, row, 'list', until);
  if (row === '11' || (row === '5' && r.strayDeleteAt !== null)) setPause(r, row, 'delete', until);
}
function nextDeadline(r, row, now, until) {
  if (until === null) return null;
  if (parkRunOwed(r) && r.parkRefusals >= 3) {
    const due = callPause(r, '4b', 'park_run');
    if (due > now) until = Math.min(until, due);
  }
  if (startingRefreshDue(r, now)) {
    const due = r.startingAt + 15 * MIN;
    if (due > now) until = Math.min(until, due);
  }
  if (row === '5' || row === '11') {
    const deleteAt = firstDeleteAt(r, row);
    const fact = deleteAt !== null ? 'cant_delete' : 'cant_list';
    const began = deleteAt ?? r.unreadableSince;
    if (
      began !== null &&
      (!r.notice.accepted || r.notice.fact !== fact) &&
      !r.ended &&
      !r.owed.end_dispatch &&
      !r.owed.requeue_dispatch &&
      r.custody === 'held'
    ) {
      const due = Math.max(began + HOUR, callPause(r, row, 'tell'));
      if (due > now) until = Math.min(until, due);
    }
  }
  const fact = ['2', '4d', '10'].includes(row) ? r.notice.fact : null;
  if (fact && tellEligible(r, fact)) {
    const due = callPause(r, row, 'tell');
    if (due > now) until = Math.min(until, due);
  }
  return until;
}
const tellEligible = (r, fact) =>
  r.notice.fact === fact &&
  !r.notice.accepted &&
  !r.ended &&
  !r.owed.end_dispatch &&
  !r.owed.requeue_dispatch &&
  r.custody === 'held';
const mayTell = (r, row, now, fact) => tellEligible(r, fact) && now >= callPause(r, row, 'tell');
function sendTell(r, row, now, fact) {
  const sent = issue(r, row, 'tell', now, { reason: reasonWithNotice(r, r.reason) });
  if (sent.action) r.step.fact = fact;
  return sent;
}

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
    reserved: false,
    create: 'not_sent',
    createAt: null,
    prepare: 'not_tried',
    deleteSent: null,
    strayDeleteAt: null,
    launch: null,
    agent: 'none',
    launches: 0,
    prepares: 0,
    lostWork: false,
    listedPresent: false,
    listAskedAt: null,
    unreadableSince: null,
    finished: false,
    finish: { launchId: null, stopped: false, clean: false, tries: 0 },
    lastContact: null,
    interruptedSinceStarting: false,
    seen: 'unknown',
    seenAt: null,
    absentSince: null,
    notice: { fact: null, accepted: false },
    tellRefusals: {},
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
  const saved = repeat ? r.owed[kind] : undefined;
  const until = callPause(r, row, kind, saved?.row);
  if (now < until) return { record: r, action: null, row, next: nextDeadline(r, row, now, until) };
  const key = saved?.key ?? keyFor(r, kind, ++r.seq);
  if (saved) body = saved.body;
  if (REPORT_KINDS.has(kind)) r.owed[kind] = saved ?? { key, body, row };
  if (kind === 'claim') r.owed.claim = { key, body };
  if (
    (kind === 'claim' && !saved) ||
    (kind === 'report_starting' &&
      (!saved || (saved.row === '4a' && r.startingAt < Date.parse(saved.body?.observed_at))))
  )
    r.startingAt = now;
  r.step = { kind, key, row, body: body ?? null, sentAt: now };
  if (saved?.takesSlot !== undefined) r.step.takesSlot = saved.takesSlot;
  return { record: r, action: { kind, key, ...(body !== undefined && { body }) }, row, next: null };
}
function wait(r, row, until = null) {
  return { record: r, action: null, row, next: until };
}
function report(r, row, kind, now, body, ownReason) {
  const sent = issue(r, row, kind, now, body, !!r.owed[kind]);
  if (sent.action && kind === 'report_parked') {
    r.owed[kind].ownReason ??= safeText(ownReason);
    r.step.ownReason = r.owed[kind].ownReason;
  }
  if (
    sent.action &&
    (kind === 'report_parked' || kind === 'report_starting') &&
    r.notice.fact &&
    sent.action.body?.reason?.includes(NOTICE_TEXT[r.notice.fact])
  )
    r.step.fact = r.notice.fact;
  return sent;
}
function stateBody(r, state, now, reason) {
  return {
    idempotency_key: keyFor(r, `report_${state}`, r.seq + 1),
    state,
    ...(reason || r.notice.fact ? { reason: reasonWithNotice(r, reason) } : {}),
    observed_at: new Date(now).toISOString(),
  };
}
function settlement(r, now) {
  if (r.custody === 'lost') return null;
  if (r.owed.end_dispatch) return { kind: 'end_dispatch', body: r.owed.end_dispatch.body };
  if (r.owed.requeue_dispatch)
    return { kind: 'requeue_dispatch', body: r.owed.requeue_dispatch.body };
  if (r.run === 'parked' || r.run === 'parking' || (r.run === 'held' && !r.runBound)) {
    if (r.releaseRefusals < 3) return { kind: 'release_run' };
  }
  if (!r.ended) {
    const queue = r.deletedAccepted && r.acceptedState === 'starting' && requeuePossible(r);
    if (queue) {
      const body = {
        idempotency_key: keyFor(r, 'requeue_dispatch', r.seq + 1),
        reason: safeText(r.reason),
      };
      return { kind: 'requeue_dispatch', body };
    }
    const stoppedBy = ['owner', 'ticket'].includes(r.by);
    const outcome = limitEnd(r)
      ? 'interrupted'
      : r.finished
        ? 'ended'
        : stoppedBy
          ? 'interrupted'
          : 'failed';
    const releaseFailure =
      r.releaseRefusals >= 3 &&
      (r.run === 'parked' || r.run === 'parking' || (r.run === 'held' && !r.runBound));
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

function keepAction(r, row, now, fact = 'kept') {
  let pendingDue = Infinity;
  if (row === '2' || r.launch || r.listedPresent) setNotice(r, fact);
  if (
    r.want === 'run' &&
    (r.launches >= 3 || row === '2' || (r.listedPresent && r.create !== 'done'))
  )
    setEnd(r, 'Box cannot be safely continued');
  if (r.want === 'park' && r.run === 'none') {
    setEnd(r, r.reason, r.by, true);
  }
  if (r.launch && stopped(r, now) && !r.stopTried && r.create === 'done') {
    const stopping = issue(r, row, 'stop_box', now);
    if (stopping.action) {
      r.stopTried = true;
      return stopping;
    }
    pendingDue = Math.min(pendingDue, stopping.next ?? Infinity);
  }
  if (r.notice.fact && mayTell(r, row, now, r.notice.fact))
    return sendTell(r, row, now, r.notice.fact);
  if (r.want === 'end' && (!r.launch || stopped(r, now)) && !r.ended) {
    const settling = sendSettlement(r, row, now);
    if (settling?.action) return settling;
    pendingDue = Math.min(pendingDue, settling?.next ?? Infinity);
  }
  if (r.seenAt === null || now - r.seenAt >= 10 * MIN) {
    const listing = issue(r, row, 'list', now);
    if (listing.action) return listing;
    return wait(r, row, Math.min(listing.next ?? Infinity, pendingDue));
  }
  const listDue = r.seenAt + 10 * MIN;
  const stopDue =
    r.launch && !stopped(r, now) && r.lastContact !== null ? r.lastContact + 3 * MIN : listDue;
  return wait(r, row, nextDeadline(r, row, now, Math.min(listDue, stopDue, pendingDue)));
}

function applyAnswer(r, e, now) {
  const s = r.step;
  if (!s || e.key !== s.key) return;
  r.step = null;
  const done = e.result === 'done',
    refused = e.result === 'refused';
  if (['launch', 'finish', 'park_run'].includes(s.kind) && !e.over) {
    if (e.run === 'open') r.run = 'held';
    if (e.run === 'parked') r.run = 'parked';
    if (e.run === 'none') r.run = 'none';
  }
  if (done && r.notice.fact) {
    if (s.kind === 'report_parked' || s.kind === 'report_starting')
      r.notice.accepted = !!s.body?.reason?.includes(NOTICE_TEXT[r.notice.fact]);
    if (s.kind === 'tell' && s.fact === r.notice.fact) r.notice.accepted = true;
  }
  if (!done) {
    setPause(r, DOCKET_KINDS.has(s.kind) ? 'docket' : s.row, s.kind, now + MIN);
  }
  if (e.over) runOver(r, e.finished);
  if (done && REPORT_KINDS.has(s.kind)) delete r.owed[s.kind];
  switch (s.kind) {
    case 'claim':
      r.claim = done ? 'accepted' : refused ? 'refused' : 'sent';
      if (done || refused) delete r.owed.claim;
      if (done) {
        r.reserved = true;
        r.acceptedState = 'starting';
        r.startingAt ??= s.sentAt;
        r.interruptedSinceStarting = false;
      }
      if (refused) {
        setEnd(r, 'Claim refused', 'docket', true);
      }
      break;
    case 'heartbeat':
      if (refused) {
        r.custody = 'lost';
        setEnd(r, 'Custody lost', 'docket', true);
        r.beatDue = false;
      } else if (done) r.beatDue = false;
      break;
    case 'report_starting':
      if (done) {
        r.reserved = true;
        r.acceptedState = 'starting';
        r.startingAt ??= s.sentAt;
        r.interruptedSinceStarting = false;
      }
      if (refused) {
        delete r.owed.report_starting;
        if (s.takesSlot) {
          r.reserved = false;
          r.deletedAccepted = true;
        }
        setPause(r, '4c', 'report_starting', now + 10 * MIN);
      }
      break;
    case 'report_parked':
      if (done) {
        r.acceptedState = 'parked';
        r.acceptedParkReason = s.ownReason ?? s.body?.reason ?? '';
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
      if (done && e.run !== 'none') r.run = 'parked';
      else if (refused && !e.over) {
        r.parkRefusals = Math.min(3, r.parkRefusals + 1);
        if (r.parkRefusals >= 3) setPause(r, '4b', 'park_run', now + 10 * MIN);
      }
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
        r.unreadableSince = null;
        r.seen = e.present ? 'present' : 'absent';
        r.seenAt = now;
        if (e.present) r.listedPresent = true;
        if (e.present) r.absentSince = null;
        else if (r.absentSince === null) r.absentSince = now;
        if (firstDeleteAt(r, '11') !== null) r.listAskedAt = null;
        if (
          !e.present &&
          r.create === 'unclear' &&
          now - r.absentSince > 30 * MIN &&
          !r.givenUpCreates.includes(r.boxName)
        )
          r.givenUpCreates.push(r.boxName);
      } else r.unreadableSince ??= now;
      break;
    case 'create':
      if (done) {
        r.create = 'done';
        r.seen = 'present';
        r.seenAt = now;
      } else {
        r.create = refused ? (e.capacity ? 'refused_capacity' : 'refused_other') : 'unclear';
        if (r.want === 'run' && ['parked', 'parking'].includes(r.run) && refused && e.capacity) {
          setPause(r, '16', 'all', now + 10 * MIN);
        } else if (r.want === 'run' && r.launches === 0) {
          setEnd(
            r,
            refused
              ? e.capacity
                ? 'No box capacity'
                : 'Box create refused'
              : 'Box create unclear',
          );
        }
      }
      break;
    case 'prepare':
      r.prepare = done ? 'done' : 'failed';
      if (done) {
        r.prepares = 0;
        r.absentSince = null;
        r.seen = 'unknown';
      }
      if (!done) setEnd(r, 'Box prepare failed');
      break;
    case 'launch':
      r.agent = done ? 'running' : 'interrupted';
      r.lastContact = now;
      r.absentSince = null;
      r.seen = 'unknown';
      if (!done) r.interruptedSinceStarting = true;
      if (done) {
        r.launches = 0;
        r.prepares = 0;
        r.notice = { fact: null, accepted: false };
        r.tellRefusals = {};
        r.runBound = e.run === 'open';
        r.acceptedState = 'working';
      }
      break;
    case 'finish':
      if (done) {
        r.absentSince = null;
        r.seen = 'unknown';
        r.stopTried = false;
      }
      if (done && e.launch_id === r.launch && e.stopped) {
        r.finish = { launchId: r.launch, stopped: true, clean: !!e.clean, tries: 3 };
        r.lastContact = null;
        if (r.agent !== 'ended') r.agent = 'interrupted';
        if (e.run === 'over') runOver(r, e.finished);
        setPause(r, '9', 'finish', now + MIN);
      } else {
        r.finish.tries++;
        setPause(r, '9', 'finish', now + [0, 1, 4][Math.min(r.finish.tries, 2)] * MIN);
      }
      break;
    case 'delete':
      r.seen = 'unknown';
      r.absentSince = null;
      break;
    case 'tell':
      if (!done && s.fact === r.notice.fact) {
        r.tellRefusals[s.fact] = Math.min(3, (r.tellRefusals[s.fact] ?? 0) + 1);
        if (r.tellRefusals[s.fact] >= 3) {
          setPause(r, 'docket', 'tell', now + 10 * MIN);
        }
      }
      break;
    case 'stop_box':
      r.stopTried = true;
      break;
  }
  if (s.kind === 'list' || s.kind === 'delete') pauseAfterListingOrDelete(r, s.row, now);
}

export function decideBox(record, event, now) {
  const r = structuredClone(record);
  for (const [row, kinds] of Object.entries(r.pause)) {
    if (!kinds || typeof kinds !== 'object') continue;
    for (const [kind, due] of Object.entries(kinds)) if (due <= now) delete kinds[kind];
    if (Object.keys(kinds).length === 0) delete r.pause[row];
  }
  // Events change facts only. The table below is the only action selection.
  if (event.type === 'restarted') {
    if (r.step) {
      if (r.step.kind === 'list')
        setPause(
          r,
          r.step.row,
          'list',
          r.step.sentAt + listPauseMinutes(r, r.step.row, r.step.sentAt) * MIN,
        );
      if (r.step.kind === 'create') {
        r.create = 'unclear';
      }
      if (r.step.kind === 'prepare') {
        r.prepare = 'failed';
        r.prepares++;
      }
      if (r.step.kind === 'launch') {
        interrupt(r);
        r.lastContact = now;
      }
      r.step = null;
    }
    for (const row of Object.keys(r.pause)) {
      delete r.pause[row].report_parked;
      delete r.pause[row].report_starting;
    }
    if (r.agent === 'running') {
      interrupt(r);
    }
    if (r.claim === 'accepted') r.beatDue = true;
    if (['parked', 'parking'].includes(r.run) && r.want === 'run')
      setPause(r, '16', 'all', now + 10 * MIN);
  } else if (event.type === 'answer') applyAnswer(r, event, now);
  else if (event.type === 'custody_lost') {
    r.custody = 'lost';
    setEnd(r, 'Custody lost', 'docket', true);
  } else if (event.type === 'run_over') {
    runOver(r, event.finished);
  } else if (event.type === 'agent') {
    if (event.state === 'heard') {
      r.lastContact = now;
      if (r.agent === 'running') {
        r.seen = 'unknown';
        r.absentSince = null;
      }
    } else if (event.state === 'link_lost' && r.agent === 'running') {
      interrupt(r);
    } else if (event.state === 'ended' && r.agent === 'running') {
      r.agent = 'ended';
      setEnd(r, 'Agent ended');
    }
  } else if (event.type === 'want') {
    if (event.want === 'park' && event.by === 'worker') r.run = 'parked';
    const replacement =
      r.want === 'end' &&
      (event.want === 'end' || (event.want === 'park' && event.by === 'owner')) &&
      (event.by === 'owner' || event.by === 'ticket' || limitEnd(event)) &&
      !limitEnd(r) &&
      r.by !== 'owner' &&
      r.by !== 'ticket' &&
      !r.ended &&
      !r.owed.end_dispatch &&
      !r.owed.requeue_dispatch;
    if (r.want !== 'end' || replacement) {
      const previousWant = r.want;
      r.want = event.want === 'park' && (replacement || r.run === 'none') ? 'end' : event.want;
      r.reason = safeText(event.reason);
      r.by = event.by;
      if (event.want === 'park' && previousWant !== 'park') r.parkRefusals = 0;
      if (event.want === 'run' && previousWant === 'park') {
        r.launches = 0;
        r.parkRefusals = 0;
        if (r.notice.fact !== 'work_lost') clearNotice(r, r.notice.fact);
      }
      if (event.want === 'park' && r.owed.report_parked?.body?.reason !== r.reason)
        delete r.owed.report_parked;
      if (event.want === 'run' && r.agent === 'running') {
        interrupt(r);
      }
      if (event.want === 'end' && r.agent === 'running') {
        interrupt(r);
      }
      if (event.want === 'run' || (r.want === 'end' && previousWant !== 'end')) r.finish.tries = 0;
    }
  }
  const gone = isGone(r, now);
  // 0 Closed.
  if (r.closed) return wait(r, '0');
  // 1 One call, or the required heartbeat after a restart.
  if (r.step) return wait(r, '1');
  if (r.beatDue && r.claim === 'accepted') return issue(r, '1', 'heartbeat', now);
  // 2 Unknown saved values are never trusted to prove absence.
  const unknown =
    !BOX_RECORD_ENUMS.want.includes(r.want) ||
    !BOX_RECORD_ENUMS.run.includes(r.run) ||
    !BOX_RECORD_ENUMS.custody.includes(r.custody) ||
    !BOX_RECORD_ENUMS.claim.includes(r.claim) ||
    !BOX_RECORD_ENUMS.create.includes(r.create) ||
    !BOX_RECORD_ENUMS.prepare.includes(r.prepare) ||
    !BOX_RECORD_ENUMS.agent.includes(r.agent) ||
    !BOX_RECORD_ENUMS.seen.includes(r.seen) ||
    !BOX_RECORD_ENUMS.acceptedState.includes(r.acceptedState);
  const contradicts =
    (r.finish.stopped && r.finish.launchId !== r.launch) ||
    (typeof r.create === 'string' &&
      r.create.startsWith('refused') &&
      r.seen === 'present' &&
      !r.givenUpCreates.includes(r.boxName));
  if (unknown) return keepAction(r, '2', now, 'record_unknown');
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
  if (r.owed.report_starting && !shouldRenewStarting(r)) {
    delete r.owed.report_starting;
    r.acceptedState = 'starting';
  }
  const refreshStarting = startingMayRenew(r, now) && now - r.startingAt >= 15 * MIN;
  const parkOnly =
    !shouldRenewStarting(r) && startingRefreshDue(r, now) && now - r.startingAt >= 15 * MIN;
  const finishRefresh =
    shouldRenewStarting(r) &&
    r.custody === 'held' &&
    r.owed.report_starting &&
    r.acceptedState === 'parked' &&
    !r.ended &&
    !r.owed.end_dispatch &&
    !r.owed.requeue_dispatch;
  if (refreshStarting || parkOnly || finishRefresh) {
    if (finishRefresh) return report(r, r.owed.report_starting.row ?? '4a', 'report_starting', now);
    if (parkOnly)
      return report(r, '4a', 'report_parked', now, stateBody(r, 'parked', now, r.reason), r.reason);
    if (!r.owed.report_starting) {
      const body = stateBody(r, 'starting', now, 'Preparing box');
      r.owed.report_starting = { key: body.idempotency_key, body, row: '4a', takesSlot: false };
      r.seq++;
    }
    const ownReason = r.want === 'park' ? r.reason : 'Preparing box';
    return report(r, '4a', 'report_parked', now, stateBody(r, 'parked', now, ownReason), ownReason);
  }
  // 4b Park is reported before finish; park the run after the worker can stop.
  if (r.want === 'park' && r.custody === 'held') {
    if (r.acceptedState !== 'parked' || r.acceptedParkReason !== safeText(r.reason))
      return report(r, '4b', 'report_parked', now, stateBody(r, 'parked', now, r.reason), r.reason);
    if (parkRunOwed(r) && (r.parkRefusals < 3 || now >= callPause(r, '4b', 'park_run'))) {
      const parking = issue(r, '4b', 'park_run', now);
      if (parking.action) r.run = 'parking';
      return parking;
    }
  }
  // 4c Restore the slot and working state before launching again.
  if (
    r.want === 'run' &&
    r.custody === 'held' &&
    !(r.create !== 'not_sent' && gone) &&
    (!r.reserved || r.interruptedSinceStarting)
  ) {
    if (r.acceptedState !== 'parked')
      return report(
        r,
        '4c',
        'report_parked',
        now,
        stateBody(r, 'parked', now, r.reason || 'Agent interrupted'),
        r.reason || 'Agent interrupted',
      );
    const starting = report(
      r,
      '4c',
      'report_starting',
      now,
      stateBody(r, 'starting', now, 'Preparing box'),
    );
    if (starting.action) {
      const takesSlot = r.owed.report_starting.takesSlot ?? r.deletedAccepted;
      r.step.takesSlot = takesSlot;
      r.owed.report_starting.takesSlot = takesSlot;
      if (takesSlot) {
        r.reserved = true;
        r.deletedAccepted = false;
      }
    }
    return starting;
  }
  // 4d Contradictions keep the box after the owner-facing state reports.
  if (!gone && contradicts) return keepAction(r, '4d', now);
  // 5 List before first create and dispose of a given-up name.
  if (r.want === 'run' && r.create === 'not_sent') {
    const slowDelete = r.strayDeleteAt !== null && now - r.strayDeleteAt >= HOUR;
    const unreadable = r.unreadableSince !== null && now - r.unreadableSince >= HOUR;
    if (slowDelete) setNotice(r, 'cant_delete');
    else if (unreadable) setNotice(r, 'cant_list');
    if (slowDelete && mayTell(r, '5', now, 'cant_delete'))
      return sendTell(r, '5', now, 'cant_delete');
    if (!slowDelete && unreadable && mayTell(r, '5', now, 'cant_list'))
      return sendTell(r, '5', now, 'cant_list');
    if (r.strayDeleteAt !== null && gone) {
      r.strayDeleteAt = null;
      clearNotice(r, 'cant_delete');
      clearNotice(r, 'cant_list');
      clearNotice(r, 'kept');
      if (r.pause['5']) {
        delete r.pause['5'].list;
        delete r.pause['5'].delete;
      }
    }
    if (
      r.seen === 'present' &&
      !r.lostWork &&
      (r.strayDeleteAt !== null || r.givenUpCreates.includes(r.boxName))
    ) {
      const deleting = issue(r, '5', 'delete', now);
      if (deleting.action) r.strayDeleteAt ??= now;
      return deleting;
    }
    if (r.seen === 'present') {
      setEnd(r, 'Box name belongs to an unknown box');
    } else if (r.seen === 'unknown' || (r.strayDeleteAt !== null && !gone)) {
      const listing = issue(r, '5', 'list', now);
      if (listing.action) r.listAskedAt ??= now;
      return listing;
    } else {
      const creating = issue(r, '5', 'create', now);
      if (creating.action) {
        r.create = 'sent';
        r.createAt = now;
        r.strayDeleteAt = null;
        r.listAskedAt = null;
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
      continue_run: ['maybe', 'held', 'parked', 'parking'].includes(r.run),
    });
    if (launched.action) {
      r.launch = launched.action.key;
      if (r.run === 'none') r.run = 'maybe';
      r.launches++;
      r.stopTried = false;
      r.lastContact = now;
      r.finish = { launchId: null, stopped: false, clean: false, tries: 0 };
    }
    return launched;
  }
  // 7b Three real launches used.
  if (r.want === 'run' && r.launches >= 3 && stoppedFor(r)) {
    setEnd(r, 'Three launches used');
    return { ...decideBox(r, { type: 'tick' }, now), row: '7b' };
  }
  // 8 A working agent is observed periodically.
  if (r.want === 'run' && r.agent === 'running') {
    if (!r.seenAt || now - r.seenAt >= 10 * MIN) return issue(r, '8', 'list', now);
    return wait(r, '8', r.seenAt + 10 * MIN);
  }
  // 9 Finish an uncertain or stopped agent, up to three unreachable checks.
  if (r.launch && !gone && !safe(r) && (r.agent !== 'running' || r.want !== 'run')) {
    if (r.finish.tries >= 3) {
      if (r.want === 'run') {
        setEnd(r, 'Box cannot be safely continued');
        return { ...decideBox(r, { type: 'tick' }, now), row: '9' };
      }
    } else {
      if (r.agent === 'running') {
        interrupt(r);
      }
      return issue(r, '9', 'finish', now, { launch_id: r.launch });
    }
  }
  // 10 Keep unsafe or foreign boxes, stop safely if possible, and tell.
  if (
    !gone &&
    (!safe(r) ||
      (r.listedPresent && r.create === 'not_sent' && !r.givenUpCreates.includes(r.boxName)) ||
      (r.lostWork && r.create !== 'done' && (r.create !== 'not_sent' || r.listedPresent)))
  ) {
    return keepAction(r, '10', now);
  }
  // 11 Delete only a safe box, after settling a run or agent that existed.
  if (
    !gone &&
    safe(r) &&
    (r.create !== 'not_sent' || r.givenUpCreates.includes(r.boxName)) &&
    (!r.lostWork || r.create === 'done')
  ) {
    if (r.prepares >= 3 && r.want === 'run') setEnd(r, 'Three prepares interrupted');
    if (r.want === 'end' && (r.launch || r.run !== 'none') && !r.ended) {
      const settling = sendSettlement(r, '11', now);
      if (settling) return settling;
    }
    const deleteAt = firstDeleteAt(r, '11');
    const slowDelete = deleteAt !== null && now - deleteAt >= HOUR;
    const unreadable =
      deleteAt === null && r.unreadableSince !== null && now - r.unreadableSince >= HOUR;
    if (slowDelete) setNotice(r, 'cant_delete');
    else if (unreadable) setNotice(r, 'cant_list');
    if (slowDelete && mayTell(r, '11', now, 'cant_delete'))
      return sendTell(r, '11', now, 'cant_delete');
    if (unreadable && mayTell(r, '11', now, 'cant_list'))
      return sendTell(r, '11', now, 'cant_list');
    if (r.seen !== 'present') {
      if (r.seenAt !== null && now - r.seenAt < MIN)
        return wait(r, '11', nextDeadline(r, '11', now, r.seenAt + MIN));
      const listing = issue(r, '11', 'list', now);
      if (listing.action) r.listAskedAt ??= now;
      return listing;
    }
    const deleting = issue(r, '11', 'delete', now);
    if (deleting.action) r.deleteSent ??= now;
    return deleting;
  }
  // 12 Only confirmed absence can release a box slot.
  if (
    (gone || (r.create === 'not_sent' && !r.listedPresent && r.seen !== 'present')) &&
    r.reserved &&
    !r.deletedAccepted
  ) {
    if (gone) {
      clearNotice(r, 'kept');
      clearNotice(r, 'cant_delete');
      clearNotice(r, 'cant_list');
    }
    if (gone && !safe(r) && r.notice.fact !== 'work_lost') {
      r.lostWork = true;
      setNotice(r, 'work_lost');
      if (mayTell(r, '12', now, 'work_lost')) return sendTell(r, '12', now, 'work_lost');
    }
    const hours =
      r.createAt === null || r.create.startsWith('refused')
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
      setEnd(r, r.reason, r.by, true);
      return { ...decideBox(r, { type: 'tick' }, now), row: '15' };
    }
    if (mayTell(r, '15', now, 'work_lost')) return sendTell(r, '15', now, 'work_lost');
    if (tellEligible(r, 'work_lost')) {
      const due = callPause(r, '15', 'tell');
      if (due > now) return wait(r, '15', due);
    }
    if (parkRunOwed(r) && r.parkRefusals >= 3) {
      const due = callPause(r, '4b', 'park_run');
      if (due > now) return wait(r, '15', due);
    }
    return wait(r, '15');
  }
  // 16 A wake after confirmed deletion begins a new generation.
  if (r.want === 'run' && gone) {
    if (!safe(r) && r.notice.fact !== 'work_lost') {
      r.lostWork = true;
      setNotice(r, 'work_lost');
    }
    const wakePause = pauseUntil(r, '16', 'all');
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
      lostWork: r.lostWork,
      notice: r.notice.fact === 'work_lost' ? r.notice : fresh.notice,
      prepares: r.prepares,
    });
    if (wakePause !== null) setPause(r, '16', 'all', wakePause);
    return { ...decideBox(r, { type: 'tick' }, now), row: '16' };
  }
  // 17 The default is nondestructive and visible.
  setNotice(r, 'record_unknown');
  if (mayTell(r, '17', now, 'record_unknown')) return sendTell(r, '17', now, 'record_unknown');
  return wait(r, '17', now + 10 * MIN);
}
