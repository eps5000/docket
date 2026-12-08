/** Host-capability coordinator replacement of a stale epic producer (DKT-315). */
import { ToolError } from '@docket/shared';
import { lastSignalOf, orcaSaysGone } from './claim-takeover.js';
import { normaliseLabel, producerPresence, sessionFingerprint } from './epic-producer.js';
import { leaseExpired, ms, OPEN_STORED_SQL, requireItem, type RunRow } from './model.js';
import type { WriteContext } from './write.js';

export function replaceEpicProducer(
  w: WriteContext,
  input: { epic: string; producer: string },
  takeoverAfterMs: number,
) {
  const epic = requireItem(w.db, input.epic);
  if (epic.type !== 'Epic')
    throw new ToolError('validation', 'Producer replacement requires an Epic.');
  const current = w.db.sqlite
    .prepare('SELECT producer, producer_session FROM items WHERE id = ?')
    .get(input.epic) as {
    producer: string | null;
    producer_session: string | null;
  };
  if (!current.producer)
    throw new ToolError('conflict', `${input.epic} has no recorded producer to replace.`);
  const next = input.producer.trim();
  if (!next) throw new ToolError('validation', 'Supply a producer label.');
  if (normaliseLabel(current.producer) === normaliseLabel(next)) {
    return {
      epic: input.epic,
      old_producer: current.producer,
      producer: current.producer,
      replayed: true,
    };
  }
  const runs = w.db.sqlite
    .prepare(
      `SELECT r.* FROM runs r JOIN items i ON i.id = r.item_id
       WHERE (i.id = ? OR i.epic_id = ?) AND r.state IN ${OPEN_STORED_SQL}
       ORDER BY r.created_at, r.id`,
    )
    .all(input.epic, input.epic) as RunRow[];
  const producerRuns = runs.filter(
    (run) =>
      normaliseLabel(run.label ?? '') === normaliseLabel(current.producer!) ||
      (!!current.producer_session &&
        !!run.session_id &&
        sessionFingerprint(run.session_id) === current.producer_session),
  );
  const checked: {
    run_id: string | null;
    holder: string;
    last_signal_at: string;
    orca_gone: boolean;
    failed: string[];
  }[] = producerRuns.map((run) => {
    const lastSignal = lastSignalOf(w, run);
    const gone = orcaSaysGone(run, w.now);
    const failed = [
      ...(run.state !== 'parked' && !leaseExpired(run, w.now) ? ['live_holder'] : []),
      ...(!gone && ms(w.now) - ms(lastSignal) < takeoverAfterMs ? ['recent_activity'] : []),
    ];
    return {
      run_id: run.id,
      holder: run.label ?? current.producer!,
      last_signal_at: lastSignal,
      orca_gone: gone,
      failed,
    };
  });
  // Labelled events, the recorded timestamp and signals from ended runs count too.
  // A fresh exact Orca loss waives only activity covered by those lost runs.
  const seen = producerPresence(w.db, input.epic, w.now, takeoverAfterMs)?.last_seen;
  const newestRunSignal = checked.reduce(
    (latest, check) => (check.last_signal_at > latest ? check.last_signal_at : latest),
    '',
  );
  // Run-specific checks already account for a signal they cover, including Orca loss.
  if (seen && ms(w.now) - ms(seen) < takeoverAfterMs && seen > newestRunSignal)
    checked.push({
      run_id: null,
      holder: current.producer,
      last_signal_at: seen,
      orca_gone: false,
      failed: ['recent_activity'],
    });
  const blockers = checked.filter((check) => check.failed.length);
  if (blockers.length) {
    const failed = [...new Set(blockers.flatMap((check) => check.failed))];
    throw new ToolError(
      'conflict',
      `${input.epic}'s producer is ${current.producer}; replacement refused: ${blockers.map((check) => `${check.holder} (${check.failed.join(', ')})`).join('; ')}. Wait for every producer run to be parked or lease-expired and silent, or verify Orca lost it.`,
      { details: { holder: blockers[0]!.holder, failed, holders: blockers } },
    );
  }
  w.update('items', input.epic, {
    producer: next,
    producer_at: w.now,
    producer_session: null,
  });
  const checks = checked.map(({ run_id, last_signal_at, orca_gone }) => ({
    run_id,
    last_signal_at,
    orca_gone,
    state: orca_gone ? 'orca_lost' : 'parked_or_lease_expired_and_silent',
  }));
  w.event({
    type: 'item.producer_recorded',
    summary: `Host coordinator replaced ${input.epic}'s producer ${current.producer} with ${next}`,
    item_id: input.epic,
    project_key: epic.project_key,
    data: { producer: { old: current.producer, new: next }, how: 'host_replaced', checks },
  });
  const text = `Host coordinator replaced ${input.epic}'s producer ${current.producer} with ${next}: ${producerRuns.length} open producer run(s) checked; ${checks.map((check) => `${check.run_id ?? 'record'} ${check.state} (last signal ${check.last_signal_at})`).join('; ') || 'no open producer runs and no recent activity'}.`;
  w.event({
    type: 'note.added',
    summary: text,
    item_id: input.epic,
    project_key: epic.project_key,
    data: { text, producer: { old: current.producer, new: next }, checks },
  });
  return { epic: input.epic, old_producer: current.producer, producer: next, replayed: false };
}
