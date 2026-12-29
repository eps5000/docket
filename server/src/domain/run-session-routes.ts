import { ToolError } from '@docket/shared';
import type { Config } from '../config.js';
import type { ReadContext, RunSessionRoute } from './contracts.js';
import { epicProducer } from './epic-producer.js';
import { assertTicketStartAllowed } from './epic-readiness.js';
import { getRun, isRunOpen, leaseExpired, requireItem } from './model.js';
import { openPacketOf } from './packets.js';
import { projectPause } from './project-pause.js';

export function computeRunSessionRoutes(
  { db, now }: ReadContext,
  runId: string,
  config: Config,
  hasStream: (sessionId: string) => boolean,
): RunSessionRoute[] {
  const run = getRun(db, runId);
  if (!run || !isRunOpen(run.state) || leaseExpired(run, now)) return [{ kind: 'ended' }];
  if (run.session_id && hasStream(run.session_id)) return [{ kind: 'live' }];
  const routes: RunSessionRoute[] = [{ kind: 'recover' }];
  if (!run.is_lead) return [...routes, { kind: 'replaceChild' }];

  const item = requireItem(db, run.item_id);
  const parked = run.state === 'parked';
  let childAllowed = !parked || !projectPause(db, item.project_key);
  if (item.type !== 'Epic') {
    try {
      assertTicketStartAllowed(db, item, config, now);
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      childAllowed = false;
    }
  }
  if (childAllowed) routes.push({ kind: 'child', itemId: item.id });

  const epicId = item.type === 'Epic' ? item.id : item.epic_id;
  const producer = !!epicId && epicProducer(db, epicId)?.source === 'recorded';
  const claimant = producer ? 'the recorded producer' : 'the coordinator';
  if (!parked && run.lease_expires_at)
    routes.push({
      kind: 'claim',
      claimant,
      expires: run.lease_expires_at,
      sameProducer: !!run.producer,
    });

  // These are conditional handoffs. The takeover transaction checks fresh worktree facts.
  const packet = openPacketOf(db, item.id);
  const review = item.status === 'review' || !!packet;
  const epic = item.type === 'Epic';
  if (producer && epic) {
    if (parked && (!review || (item.status === 'review' && packet)))
      routes.push({ kind: 'takeover' });
    routes.push({ kind: 'replaceProducer', itemId: item.id });
  } else if (!review && (!epic || parked)) {
    routes.push({ kind: 'release', itemId: item.id, producer });
  } else if (parked) {
    routes.push({ kind: 'review', claimant });
  }
  return routes;
}
