/**
 * The run census, read from the Docket container's database (read-only), and the
 * runs-in-flight rule applied to it.
 *
 * Rule `quiet` (default) holds on any open run, a parked set that changed, a live
 * part lease or an agent write in the last window. Rule `live` (the owner-approved
 * variant for a project mid-work) allows all of those. Both hold if a run was ended
 * by the restart, and both prove the caller's own run (`--own-run`) survived.
 */
import { dbQuery } from './proc.mjs';

const CENSUS_JS = `
const D=require('better-sqlite3');const db=new D('/data/docket.db',{readonly:true,fileMustExist:true});
const since=new Date(Date.now()-Number(process.argv[1])*1000).toISOString();const own=process.argv[2]||'';
console.log(JSON.stringify({
 open:db.prepare("select item_id,id,is_lead,state from runs where state in ('open','needs_input')").all(),
 parked:db.prepare("select item_id,id,is_lead,version from runs where state='parked' order by item_id").all(),
 leases:db.prepare('select part_key,item_id,run_id,expires_at from part_leases where ended_at is null').all(),
 writes:db.prepare("select at,type,item_id,run_id from events where at>=? and actor_kind='agent' order by seq desc limit 5").all(since),
 restarted:db.prepare("select item_id,id from runs where end_reason='service_restart'").all(),
 own:own?db.prepare('select id,item_id,state,end_reason from runs where id=?').get(own)||null:null,
 migrations:db.prepare('select count(*) n from __drizzle_migrations').get().n,
 items:db.prepare('select count(*) n from items').get().n
}));`;

export function readCensus(sys, container, { windowS = 30, ownRun = '' } = {}) {
  return dbQuery(sys, container, CENSUS_JS, [windowS, ownRun || '']);
}

/** Counts only, for the dev-copy smoke. */
export const COUNTS_JS = `
const D=require('better-sqlite3');const d=new D('/data/docket.db',{readonly:true});
console.log(JSON.stringify({migrations:d.prepare('select count(*) n from __drizzle_migrations').get().n,
items:d.prepare('select count(*) n from items').get().n}));`;

const LIVE_STATES = new Set(['open', 'needs_input', 'parked']);

/** What the census fixes at the start; later stages compare against it. */
export function baselineOf(census) {
  return {
    parked: Object.fromEntries(
      census.parked.map((r) => [r.item_id, { id: r.id, version: r.version }]),
    ),
    parkedIds: census.parked.map((r) => r.id).sort(),
    restarted: census.restarted.map((r) => r.id),
  };
}

/**
 * Reasons to hold, from one census. `baseline` is absent for the first read;
 * `phase` is 'readback' after the swap (versions may move then).
 */
export function censusHolds(
  census,
  {
    rule,
    ownRun,
    baseline,
    phase,
    now,
    allowEndedRuns = false,
    requireParked = false,
    skipParked = false,
    skipOpenRuns = false,
    skipLeases = false,
    skipAgentWrites = false,
  },
) {
  const holds = [];
  const quiet = rule !== 'live';
  if (ownRun) {
    const own = census.own;
    if (!own) holds.push(`own run ${ownRun} not found`);
    else if (!LIVE_STATES.has(own.state)) {
      holds.push(
        `own run ${ownRun} is ${own.state}${own.end_reason ? ` (${own.end_reason})` : ''}`,
      );
    }
  }
  if (quiet || requireParked) {
    const open = census.open.filter((r) => r.id !== ownRun);
    if (quiet && !skipOpenRuns && open.length)
      holds.push(`open runs ${open.map((r) => r.item_id).join(', ')}`);
    if (!skipParked && !baseline) {
      const items = new Set(census.parked.map((r) => r.item_id));
      if (
        items.size !== census.parked.length ||
        census.parked.some((r) => Number(r.is_lead) !== 1)
      ) {
        holds.push('parked set is not one lead per item');
      }
    } else if (!skipParked) {
      const ids = Object.fromEntries(census.parked.map((r) => [r.item_id, r]));
      const was = Object.keys(baseline.parked).sort().join(',');
      const is = Object.keys(ids).sort().join(',');
      if (was !== is) holds.push(`parked set changed: was [${was}], now [${is}]`);
      else if (Object.entries(baseline.parked).some(([k, v]) => ids[k].id !== v.id)) {
        holds.push('parked run IDs changed');
      } else if (
        phase !== 'readback' &&
        Object.entries(baseline.parked).some(([k, v]) => ids[k].version !== v.version)
      ) {
        holds.push('parked run versions changed');
      }
    }
    const live = census.leases.filter((l) => Date.parse(l.expires_at) > now && l.run_id !== ownRun);
    if (quiet && !skipLeases && live.length)
      holds.push(`live part leases ${live.map((l) => `${l.part_key}@${l.item_id}`).join(', ')}`);
    const writes = census.writes.filter((w) => w.run_id !== ownRun);
    if (quiet && !skipAgentWrites && writes.length)
      holds.push(`agent writes in the last window (${writes.map((w) => w.type).join(', ')})`);
  }
  if (baseline) {
    const ended = census.restarted.filter((r) => !baseline.restarted.includes(r.id));
    if (ended.length && !allowEndedRuns)
      holds.push(`runs ended by the restart: ${ended.map((r) => r.item_id).join(', ')}`);
  }
  return holds;
}
