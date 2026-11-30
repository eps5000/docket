// DKT-52 baseline and DKT-60 follow-up. Every invocation reads a temporary copy.
// Example: node tools/docket-measure/measure.cjs --from 2026-11-24 --to 2026-11-30 --project DKT
// For an already copied database in the OS temp directory, add --db <temp>/docket.db.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const Database = require('../../server/node_modules/better-sqlite3');

function fail(message) {
  console.error(message);
  process.exit(2);
}
const options = {};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--json') {
    options.json = true;
    continue;
  }
  if (!['--from', '--to', '--project', '--db', '--as-of'].includes(arg) || !process.argv[i + 1])
    fail(`Unknown or incomplete argument: ${arg}`);
  if (options[arg]) fail(`Repeated argument: ${arg}`);
  options[arg] = process.argv[++i];
}
if (!options['--from'] || !options['--to'] || !options['--project'])
  fail(
    'Usage: measure.cjs --from YYYY-MM-DD --to YYYY-MM-DD --project KEY [--db TEMP_COPY] [--json]',
  );
function timestamp(value) {
  if (
    !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    fail(`Invalid UTC timestamp: ${value}`);
  return value.length === 10 ? `${value}T00:00:00Z` : value;
}
const from = timestamp(options['--from']);
const to = timestamp(options['--to']);
if (from >= to) fail('--from must precede --to (exclusive)');
const asOf = options['--as-of'] ? timestamp(options['--as-of']) : to;
if (asOf < to) fail('--as-of must be at or after --to');
const project = options['--project'];
if (!/^[A-Z]{2,5}$/.test(project)) fail('--project must be a project key (2-5 uppercase letters)');
let copyDir;
let dbPath;
if (options['--db']) {
  try {
    dbPath = fs.realpathSync(options['--db']);
  } catch {
    fail('--db must name an existing temporary copy of docket.db');
  }
  const tempRoot = fs.realpathSync(os.tmpdir());
  const relative = path.relative(tempRoot, dbPath);
  if (
    !relative ||
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    path.basename(dbPath) !== 'docket.db'
  )
    fail('--db must name a docket.db copy inside the OS temp directory');
} else {
  copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-measure-'));
  process.on('exit', () => fs.rmSync(copyDir, { recursive: true, force: true }));
  for (const file of ['docket.db', 'docket.db-wal', 'docket.db-shm']) {
    const copied = spawnSync('docker', ['cp', `docket:/data/${file}`, path.join(copyDir, file)], {
      encoding: 'utf8',
    });
    if (copied.status !== 0) fail(`docker cp ${file} failed: ${copied.stderr.trim()}`);
  }
  dbPath = path.join(copyDir, 'docket.db');
}
const db = new Database(dbPath, { readonly: true, fileMustExist: true });

const PROJECTS = [project];
const NOW = asOf;
const WINDOWS = [{ name: `${project} ${from}..${to}`, project, from, to }];
const PROXIMITY_MS = 120_000; // inferred attribution window for bare-client events

const J = (s) => {
  if (s == null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const ms = (s) => Date.parse(s);
const hours = (a, b) => Math.max(0, (ms(b) - ms(a)) / 3.6e6);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const inWin = (at, w) => at >= w.from && at < w.to;

// ---------- load ----------
const items = new Map();
for (const it of db
  .prepare(
    'select id, project_key, type, status, epic_id, created_at, title, imported, producer, producer_at from items where project_key = ?',
  )
  .all(project))
  items.set(it.id, it);
const allEvents = db
  .prepare(
    'select seq, at, actor_kind, client, label, run_id, project_key, item_id, type, summary, data from events where project_key = ? order by seq',
  )
  .all(project)
  .map((e) => ({ ...e, d: J(e.data) }));
const events = allEvents.filter((e) => e.at < asOf);
const runs = new Map();
for (const r of db
  .prepare(
    'select r.*, i.project_key from runs r join items i on i.id = r.item_id where i.project_key = ? and r.created_at < ?',
  )
  .all(project, asOf))
  runs.set(r.id, r);

// ---------- actors ----------
const GENERIC = new Set(['codex', 'claude', 'codex-coordinator', null, undefined, '']);
function cleanName(s) {
  if (!s) return s;
  // "dkt-3-producer · dkt-3-producer", "codex·deck-558-producer"
  const parts = s.split(/\s*·\s*/).filter(Boolean);
  const pick = parts.find((p) => /producer/i.test(p)) || parts[parts.length - 1];
  return pick.trim();
}
function runOf(e) {
  const id = e.run_id || e.d?.run_id;
  return id ? runs.get(id) : undefined;
}
/** Strict identity: the most specific name the event carries. */
function ident(e) {
  if (e.actor_kind === 'owner') return 'owner';
  if (e.actor_kind === 'system') return 'system';
  const run = e.run_id ? runs.get(e.run_id) : undefined;
  const cands = [e.label, run?.label, e.client].map(cleanName);
  const specific = cands.find((c) => c && !GENERIC.has(c.toLowerCase()));
  return specific || `${e.client || 'agent'} (unlabelled)`;
}
const isProducerName = (n) => typeof n === 'string' && (/producer/i.test(n) || producerHome.has(n));
const isUnlabelled = (n) => /\(unlabelled\)$/.test(n);

// ---------- epic membership over time ----------
const epicChanges = new Map(); // item -> [{at, old, new}]
for (const e of allEvents) {
  if (e.type !== 'item.updated' || !e.item_id) continue;
  const c = e.d?.changed?.epic_id;
  if (!c) continue;
  if (!epicChanges.has(e.item_id)) epicChanges.set(e.item_id, []);
  epicChanges.get(e.item_id).push({ at: e.at, old: c.old ?? null, new: c.new ?? null });
}
function epicAt(id, at) {
  const it = items.get(id);
  if (!it) return null;
  if (it.type === 'Epic') return it.id;
  let ep = it.epic_id ?? null;
  const ch = epicChanges.get(id) || [];
  for (let i = ch.length - 1; i >= 0; i--) if (ch[i].at > at) ep = ch[i].old;
  return ep;
}
/** Epic at creation, else the first epic it was put in. */
function homeEpic(id) {
  const it = items.get(id);
  const at0 = epicAt(id, it.created_at);
  if (at0) return at0;
  const first = (epicChanges.get(id) || []).find((c) => c.new);
  return first ? first.new : (it.epic_id ?? null);
}

// ---------- epic start ----------
const epicStart = new Map();
for (const it of items.values()) {
  if (it.type !== 'Epic') continue;
  const moves = events.filter((e) => e.item_id === it.id && e.type === 'item.status_changed');
  const toProg = moves.find((e) => e.d?.status?.new === 'progress');
  const firstOld = moves[0]?.d?.status?.old;
  const importedStarted =
    it.imported &&
    (firstOld === 'progress' ||
      firstOld === 'done' ||
      (!moves.length && ['progress', 'done'].includes(it.status)));
  if (importedStarted && (!toProg || it.created_at < toProg.at))
    epicStart.set(it.id, { at: it.created_at, how: 'imported in progress' });
  else if (toProg) epicStart.set(it.id, { at: toProg.at, how: 'moved to progress' });
}

// ---------- producers ----------
// A producer identity is any actor name containing "producer" (event label, event client,
// run label or run.producer). Its home epic is the most common epic among the items its own
// lead runs sit on (runs.producer counts too), falling back to the items it acted on.
const producerHome = new Map();
{
  const tally = new Map();
  const bump = (name, ep, w = 1) => {
    if (!name || !ep) return;
    if (!tally.has(name)) tally.set(name, new Map());
    const m = tally.get(name);
    m.set(ep, (m.get(ep) || 0) + w);
  };
  for (const r of runs.values()) {
    const ep = epicAt(r.item_id, r.created_at);
    for (const n of [r.label, r.client, r.producer].map(cleanName))
      if (isProducerName(n)) bump(n, ep, 10);
  }
  for (const e of events) {
    const n = ident(e);
    if (isProducerName(n) && e.item_id) bump(n, epicAt(e.item_id, e.at), 1);
  }
  for (const [n, m] of tally)
    producerHome.set(n, [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  // The explicit epic producer is authoritative; inference only fills old records.
  for (const it of items.values()) {
    if (it.type !== 'Epic') continue;
    if (it.producer && it.producer_at < asOf) producerHome.set(cleanName(it.producer), it.id);
  }
}
const producersOf = (ep) => [...producerHome].filter(([, h]) => h === ep).map(([n]) => n);

// Inferred attribution for unlabelled agent events: the producer whose identified event (same
// client) is nearest within PROXIMITY_MS; "ambiguous" when two producers are that close.
const identified = events.filter((e) => e.actor_kind === 'agent' && isProducerName(ident(e)));
function inferProducer(e) {
  const n = ident(e);
  if (!isUnlabelled(n)) return isProducerName(n) ? n : null;
  const t = ms(e.at);
  const near = new Map();
  for (const x of identified) {
    if (x.client !== e.client && !(x.client && e.client && runs.get(x.run_id)?.client === e.client))
      continue;
    const dt = Math.abs(ms(x.at) - t);
    if (dt > PROXIMITY_MS) continue;
    const p = ident(x);
    near.set(p, Math.min(near.get(p) ?? Infinity, dt));
  }
  if (!near.size) return null;
  if (near.size > 1) return 'ambiguous';
  return [...near.keys()][0];
}

// ---------- park classification ----------
function parkCategory(d) {
  const w = d?.waiting_on || {};
  const reason = `${d?.reason || ''} ${w?.wake?.event || ''}`;
  if (w.person) return 'owner';
  if (Array.isArray(w.items) && w.items.length) return 'another item';
  if (
    /\bCI\b|github actions|\bchecks? (run|pass|fail|green|red)|pipeline|workflow run|merge queue|mergify/i.test(
      reason,
    )
  )
    return 'CI';
  if (w.orchestrator) return 'coordinator';
  return 'other';
}

// ---------- lead run timelines ----------
const runEvents = new Map();
for (const e of events) {
  const id = e.run_id || e.d?.run_id;
  if (!id || !runs.has(id)) continue;
  if (!runEvents.has(id)) runEvents.set(id, []);
  runEvents.get(id).push(e);
}
function runTimeline(r) {
  const evs = runEvents.get(r.id) || [];
  let end;
  const endEv = evs.find((e) => e.type === 'claim.released' || e.type === 'run.ended');
  if (endEv) end = endEv.at;
  else if (['open', 'parked', 'needs_input'].includes(r.state) || r.updated_at >= to) end = NOW;
  else end = r.updated_at;
  const segs = [];
  let cur = null;
  for (const e of evs) {
    if (e.at > end) break;
    if (e.type === 'run.parked') {
      if (cur) segs.push({ ...cur, to: e.at });
      cur = { from: e.at, cat: parkCategory(e.d) };
    } else if (e.type === 'run.resumed' && cur) {
      segs.push({ ...cur, to: e.at });
      cur = null;
    }
  }
  if (cur) segs.push({ ...cur, to: end });
  return { start: r.created_at, end, segs };
}
const clip = (a, b, w) => [a < w.from ? w.from : a, b > w.to ? w.to : b];

// ---------- per window ----------
function analyse(w) {
  const P = w.project;
  const evs = events.filter((e) => e.project_key === P && inWin(e.at, w));
  // Runs left parked after a project went quiet would otherwise accrue parked hours until the snapshot:
  // clip run timelines at the project's last owner or agent event when the window ends 12 h+ after it.
  const lastHuman = [...evs].reverse().find((e) => e.actor_kind !== 'system');
  const quiet = lastHuman && ms(w.to) - ms(lastHuman.at) > 12 * 3.6e6; // only a gap over 12 h counts as gone quiet
  const wEff = { ...w, to: quiet ? lastHuman.at : w.to };
  const created = evs.filter((e) => e.type === 'item.created' && items.get(e.item_id));
  const nonEpicCreated = created.filter(
    (e) => !['Epic', 'Release'].includes(items.get(e.item_id).type),
  );
  const epics = [...items.values()].filter((i) => i.project_key === P && i.type === 'Epic');
  const perEpic = new Map(
    epics.map((e) => [e.id, { epic: e.id, title: e.title, producers: producersOf(e.id) }]),
  );
  const pe = (id) => perEpic.get(id);

  // 1. added mid-epic
  const midEpic = [];
  for (const e of nonEpicCreated) {
    const ep = homeEpic(e.item_id);
    const st = ep && epicStart.get(ep);
    if (!st || e.at <= st.at) continue;
    const by = ident(e);
    const inf = inferProducer(e);
    midEpic.push({
      item: e.item_id,
      epic: ep,
      at: e.at,
      by,
      byInferred: inf,
      byOwnProducerStrict: producerHome.get(by) === ep,
      byOwnProducer: producerHome.get(by) === ep || producerHome.get(inf) === ep,
    });
  }

  // 2. created -> Ready by same actor
  const readyRows = [];
  for (const e of nonEpicCreated) {
    const toReady = events.find(
      (x) =>
        x.item_id === e.item_id &&
        x.type === 'item.status_changed' &&
        x.d?.status?.new === 'ready' &&
        x.at >= e.at,
    );
    if (!toReady) continue;
    const a = ident(e),
      b = ident(toReady);
    const same = a === b && !isUnlabelled(a) && a !== 'system' && a !== 'owner';
    const sameOwner = a === b && a === 'owner';
    const sameUnlabelled = a === b && isUnlabelled(a);
    readyRows.push({
      item: e.item_id,
      epic: homeEpic(e.item_id),
      creator: a,
      readier: b,
      same,
      sameOwner,
      sameUnlabelled,
      minutes: (ms(toReady.at) - ms(e.at)) / 60000,
    });
  }

  // 3. producer self-implementing: lead runs started in window on non-Epic items by a producer identity
  const selfClaims = [];
  for (const r of runs.values()) {
    if (r.project_key !== P || !r.is_lead || !inWin(r.created_at, w)) continue;
    const it = items.get(r.item_id);
    if (!it || it.type === 'Epic') continue;
    const name = [r.label, r.client].map(cleanName).find(isProducerName);
    if (!name) continue;
    const ep = epicAt(r.item_id, r.created_at);
    selfClaims.push({
      item: r.item_id,
      type: it.type,
      epic: ep,
      producer: name,
      home: producerHome.get(name),
      at: r.created_at,
      sameEpic: producerHome.get(name) === ep,
    });
  }

  // 4. producer actions on other epics
  const ACTION_TYPES =
    /^(note\.added|item\.status_changed|claim\.granted|run\.|item\.created|item\.updated|human_review\.|checks?\.updated|link\.added)/;
  const cross = [];
  for (const e of evs) {
    if (e.actor_kind !== 'agent' || !e.item_id) continue;
    const strict = ident(e);
    const p = isProducerName(strict) ? strict : null;
    const inf = p ? null : inferProducer(e);
    const who = p || (inf && inf !== 'ambiguous' ? inf : null);
    if (!who) continue;
    const home = producerHome.get(who);
    const target = epicAt(e.item_id, e.at);
    if (!home || target === home) continue;
    cross.push({
      producer: who,
      home,
      item: e.item_id,
      target: target || '(no epic)',
      type: e.type,
      at: e.at,
      strict: !!p,
    });
  }

  // 4b. labelled producer notes that name tickets of another epic (work reported on the own epic)
  const mentions = [];
  for (const e of evs) {
    if (e.type !== 'note.added' || e.actor_kind !== 'agent') continue;
    const who = ident(e);
    if (!isProducerName(who) || !e.item_id) continue;
    if (epicAt(e.item_id, e.at) !== producerHome.get(who)) continue; // only notes written on the own epic or its tickets
    const home = producerHome.get(who);
    const text = e.d?.text || e.summary;
    const ids = new Set();
    for (const m of text.matchAll(new RegExp(`\\b${P}-?(\\d+)\\b`, 'g'))) ids.add(`${P}-${m[1]}`);
    const other = [...ids].filter(
      (id) => items.has(id) && items.get(id).type !== 'Epic' && epicAt(id, e.at) !== home,
    );
    if (other.length) mentions.push({ producer: who, home, noteOn: e.item_id, at: e.at, other });
  }

  // 5. lead run parked vs live
  const park = {
    runs: 0,
    total: 0,
    parked: 0,
    cats: {},
    producerRuns: { total: 0, parked: 0 },
    workerRuns: { total: 0, parked: 0 },
  };
  const parkByEpic = new Map();
  for (const r of runs.values()) {
    if (r.project_key !== P || !r.is_lead) continue;
    const tl = runTimeline(r);
    const [a, b] = clip(tl.start, tl.end, wEff);
    if (a >= b) continue;
    const tot = hours(a, b);
    let pk = 0;
    for (const s of tl.segs) {
      const [sa, sb] = clip(s.from, s.to, wEff);
      if (sa >= sb) continue;
      const h = hours(sa, sb);
      pk += h;
      park.cats[s.cat] = (park.cats[s.cat] || 0) + h;
    }
    park.runs++;
    park.total += tot;
    park.parked += pk;
    const isProd = isProducerName(cleanName(r.label)) || isProducerName(cleanName(r.client));
    const bucket = isProd ? park.producerRuns : park.workerRuns;
    bucket.total += tot;
    bucket.parked += pk;
    const ep = epicAt(r.item_id, r.created_at) || '(no epic)';
    const pb = parkByEpic.get(ep) || { total: 0, parked: 0 };
    pb.total += tot;
    pb.parked += pk;
    parkByEpic.set(ep, pb);
  }

  // 6. human review removed
  const hrRemoved = evs
    .filter((e) => e.type === 'human_review.removed')
    .map((e) => ({
      item: e.item_id,
      epic: epicAt(e.item_id, e.at),
      at: e.at,
      by: ident(e),
      byInferred: inferProducer(e),
    }));
  const hrDeclared = evs.filter((e) => e.type === 'human_review.declared').length;

  // Refusal attempts are only countable when a refusal event persisted its code.
  // A zero here means no record, not proof that no call was refused.
  const refusalCodes = [
    'review_item_protected',
    'acceptance_protected',
    'producer_cannot_lead',
    'ready_owner_only',
    'readiness_unchecked',
  ];
  const refusals = Object.fromEntries(
    refusalCodes.map((code) => [code, evs.filter((e) => e.d?.code === code).length]),
  );
  const producerSessionClaims = evs.filter(
    (e) => e.type === 'claim.granted' && e.d?.producer_session === true,
  ).length;
  const selfReadiedMidflight = readyRows.filter(
    (r) => r.same && midEpic.some((m) => m.item === r.item),
  ).length;
  const relayedDecisions = db
    .prepare(
      'select count(*) n from decision_records where project_key = ? and provenance = ? and created_at >= ? and created_at < ?',
    )
    .get(P, 'relayed', w.from, w.to).n;
  const closedEpics = epics.filter((ep) =>
    evs.some(
      (e) => e.item_id === ep.id && e.type === 'item.status_changed' && e.d?.status?.new === 'done',
    ),
  );
  const lessonCount = db.prepare(
    'select count(*) n from epic_lessons where epic_id = ? and created_at < ?',
  );
  const lessonsPerClosedEpic = Object.fromEntries(
    closedEpics.map((ep) => [ep.id, lessonCount.get(ep.id, w.to).n]),
  );

  // 7/8. done items
  const doneEv = new Map();
  for (const e of evs)
    if (e.type === 'item.status_changed' && e.d?.status?.new === 'done' && !doneEv.has(e.item_id))
      doneEv.set(e.item_id, e);
  const doneItems = [...doneEv.entries()].filter(
    ([id]) => !['Epic', 'Release'].includes(items.get(id)?.type),
  );
  const noteStats = doneItems.map(([id]) => {
    const notes = events.filter((e) => e.item_id === id && e.type === 'note.added');
    return {
      item: id,
      epic: epicAt(id, doneEv.get(id).at),
      notes: notes.length,
      chars: notes.reduce((s, e) => s + (e.d?.text?.length || e.summary.length), 0),
    };
  });
  const perDay = {};
  for (const [, e] of doneItems) perDay[e.at.slice(0, 10)] = (perDay[e.at.slice(0, 10)] || 0) + 1;
  const doneByKind = {};
  for (const [, e] of doneItems) doneByKind[e.actor_kind] = (doneByKind[e.actor_kind] || 0) + 1;

  // 9. epic growth
  const growth = [];
  for (const ep of epics) {
    const kids = [...items.values()].filter(
      (i) => i.project_key === P && i.type !== 'Epic' && i.type !== 'Release',
    );
    const st = epicStart.get(ep.id);
    const at = (t) => kids.filter((k) => k.created_at <= t && epicAt(k.id, t) === ep.id).length;
    const now = kids.filter((k) => k.epic_id === ep.id).length;
    const atWinStart = at(w.from);
    const atStart = st ? at(st.at) : null;
    const atWinEnd = at(w.to);
    if (now === 0 && atWinStart === 0) continue;
    growth.push({
      epic: ep.id,
      status: ep.status,
      start: st?.at || null,
      startHow: st?.how || 'not started',
      atStart,
      atWinStart,
      atWinEnd,
      now,
    });
  }

  // per-epic rollup
  const add = (ep, k, n = 1) => {
    const x = pe(ep);
    if (x) x[k] = (x[k] || 0) + n;
  };
  midEpic.forEach((m) => add(m.epic, 'midEpic'));
  midEpic.filter((m) => m.byOwnProducer).forEach((m) => add(m.epic, 'midEpicByProducer'));
  readyRows.filter((r) => r.same).forEach((r) => add(r.epic, 'sameActorReady'));
  selfClaims.forEach((s) => add(s.epic, 'producerLeadRuns'));
  cross.forEach((c) => add(c.home, 'crossEpicActions'));
  hrRemoved.forEach((h) => add(h.epic, 'hrRemoved'));
  noteStats.forEach((n) => {
    add(n.epic, 'done');
    add(n.epic, 'doneNoteChars', n.chars);
  });
  for (const [ep, pb] of parkByEpic)
    if (pe(ep)) {
      pe(ep).leadHours = r1(pb.total);
      pe(ep).parkedPct = pb.total ? Math.round((100 * pb.parked) / pb.total) : null;
    }
  growth.forEach((g) => {
    if (pe(g.epic))
      Object.assign(pe(g.epic), { atWinStart: g.atWinStart, now: g.now, atStart: g.atStart });
  });
  const epicRows = [...perEpic.values()].filter((x) => Object.keys(x).length > 3);

  const days = Math.max(
    1,
    (ms(w.to) - ms(w.from > (created[0]?.at || w.from) ? w.from : w.from)) / 864e5,
  );
  const activeFrom = evs[0]?.at || w.from;
  const activeDays = Math.max(0.5, (ms(evs[evs.length - 1]?.at || w.to) - ms(activeFrom)) / 864e5);
  const sameReady = readyRows.filter((r) => r.same);
  return {
    window: w,
    parkClipEnd: wEff.to,
    activeSpan: { from: activeFrom, to: evs[evs.length - 1]?.at, days: r1(activeDays) },
    created: nonEpicCreated.length,
    createdBy: tallyBy(
      nonEpicCreated.map((e) =>
        isUnlabelled(ident(e))
          ? 'unlabelled agent'
          : ident(e) === 'owner'
            ? 'owner'
            : isProducerName(ident(e))
              ? 'producer'
              : ident(e) === 'system'
                ? 'system'
                : 'other labelled agent',
      ),
    ),
    midEpic: {
      n: midEpic.length,
      byOwnProducerStrict: midEpic.filter((m) => m.byOwnProducerStrict).length,
      byOwnProducer: midEpic.filter((m) => m.byOwnProducer).length,
      byOwner: midEpic.filter((m) => m.by === 'owner').length,
      byUnlabelled: midEpic.filter((m) => isUnlabelled(m.by)).length,
      rows: midEpic,
    },
    ready: {
      reachedReady: readyRows.length,
      sameOwner: readyRows.filter((r) => r.sameOwner).length,
      sameActor: sameReady.length,
      sameUnlabelledClient: readyRows.filter((r) => r.sameUnlabelled).length,
      medianMinSame: r1(median(sameReady.map((r) => r.minutes))),
      under10min: sameReady.filter((r) => r.minutes < 10).length,
      rows: readyRows,
    },
    selfClaims: {
      n: selfClaims.length,
      items: new Set(selfClaims.map((s) => s.item)).size,
      sameEpic: selfClaims.filter((s) => s.sameEpic).length,
      rows: selfClaims,
    },
    mentions: {
      notes: mentions.length,
      byProducer: tallyBy(mentions.map((m) => m.producer)),
      tickets: tallyBy(
        mentions.flatMap((m) => m.other.map((o) => `${o} (${epicAt(o, m.at) || 'no epic'})`)),
      ),
      rows: mentions,
    },
    cross: {
      n: cross.length,
      noEpic: cross.filter((c) => c.target === '(no epic)').length,
      strictNoEpic: cross.filter((c) => c.strict && c.target === '(no epic)').length,
      strict: cross.filter((c) => c.strict).length,
      byType: tallyBy(cross.map((c) => (c.type.split('.')[0] === 'run' ? 'run.*' : c.type))),
      byPair: tallyBy(cross.map((c) => `${c.producer} -> ${c.target}`)),
      rows: cross,
    },
    park: {
      ...park,
      total: r1(park.total),
      parked: r1(park.parked),
      live: r1(park.total - park.parked),
      pct: park.total ? Math.round((100 * park.parked) / park.total) : null,
      cats: Object.fromEntries(Object.entries(park.cats).map(([k, v]) => [k, r1(v)])),
      producerPct: park.producerRuns.total
        ? Math.round((100 * park.producerRuns.parked) / park.producerRuns.total)
        : null,
      workerPct: park.workerRuns.total
        ? Math.round((100 * park.workerRuns.parked) / park.workerRuns.total)
        : null,
      producerHours: r1(park.producerRuns.total),
      workerHours: r1(park.workerRuns.total),
    },
    hr: {
      declaredEvents: hrDeclared,
      removed: hrRemoved.length,
      byActor: tallyBy(
        hrRemoved.map(
          (h) =>
            `${h.by}${h.byInferred && h.byInferred !== h.by ? ` (inferred ${h.byInferred})` : ''}`,
        ),
      ),
      rows: hrRemoved,
    },
    refusals,
    producerSessionClaims,
    selfReadiedMidflight,
    relayedDecisions,
    lessonsPerClosedEpic,
    done: {
      n: doneItems.length,
      byActorKind: doneByKind,
      perDay,
      perActiveDay: r1(doneItems.length / activeDays),
      notesMean: r1(noteStats.reduce((s, n) => s + n.notes, 0) / (noteStats.length || 1)),
      notesMedian: median(noteStats.map((n) => n.notes)),
      charsMean: Math.round(noteStats.reduce((s, n) => s + n.chars, 0) / (noteStats.length || 1)),
      charsMedian: median(noteStats.map((n) => n.chars)),
      rows: noteStats,
    },
    growth,
    epicRows,
  };
}
function tallyBy(xs) {
  const m = {};
  for (const x of xs) m[x] = (m[x] || 0) + 1;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
}

const results = WINDOWS.map(analyse);
const report = {
  snapshot: NOW,
  producerHome: Object.fromEntries(producerHome),
  epicStart: Object.fromEntries(epicStart),
  results,
};
if (options.json) {
  console.log(JSON.stringify(report, null, 2));
  db.close();
  process.exit(0);
}

// ---------- markdown ----------
const L = [];
L.push(`# DKT-52 measurements (snapshot ${NOW})`, '');
L.push('## Producer identities -> home epic', '');
for (const [n, h] of producerHome) L.push(`- ${n} -> ${h}`);
L.push('');
const row = (label, f) => `| ${label} | ${results.map(f).join(' | ')} |`;
L.push(
  `| Metric | ${results.map((r) => r.window.name).join(' | ')} |`,
  `|---|${results.map(() => '---').join('|')}|`,
);
L.push(row('Active span (days)', (r) => r.activeSpan.days));
L.push(row('Tickets created (non-Epic/Release)', (r) => r.created));
L.push(
  row('Created by', (r) =>
    Object.entries(r.createdBy)
      .map(([k, v]) => `${k} ${v}`)
      .join(', '),
  ),
);
L.push(
  row(
    'Added mid-epic',
    (r) =>
      `${r.midEpic.n} (own producer ${r.midEpic.byOwnProducerStrict} labelled, ${r.midEpic.byOwnProducer} incl. inferred; owner ${r.midEpic.byOwner}, unlabelled ${r.midEpic.byUnlabelled})`,
  ),
);
L.push(row('Reached Ready', (r) => r.ready.reachedReady));
L.push(
  row(
    'Readied by own creator (labelled)',
    (r) =>
      `${r.ready.sameActor} (median ${r.ready.medianMinSame} min, ${r.ready.under10min} under 10 min)`,
  ),
);
L.push(
  row(
    'Readied by same unlabelled client / by owner',
    (r) => `${r.ready.sameUnlabelledClient} / ${r.ready.sameOwner}`,
  ),
);
L.push(
  row(
    'Producer-labelled lead runs on tickets',
    (r) =>
      `${r.selfClaims.n} runs on ${r.selfClaims.items} tickets (${r.selfClaims.sameEpic} own epic)`,
  ),
);
L.push(
  row(
    'Producer events on other epics, labelled (of which no-epic items)',
    (r) => `${r.cross.strict} (${r.cross.strictNoEpic})`,
  ),
);
L.push(row('...including inferred unlabelled events', (r) => `${r.cross.n} (${r.cross.noEpic})`));
L.push(
  row(
    'Labelled producer notes naming another epic tickets',
    (r) =>
      `${r.mentions.notes} (${Object.entries(r.mentions.byProducer)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')})`,
  ),
);
L.push(row('Lead-run hours / parked %', (r) => `${r.park.total} h / ${r.park.pct}%`));
L.push(
  row(
    'Parked % producer vs worker runs',
    (r) =>
      `${r.park.producerPct}% of ${r.park.producerHours} h vs ${r.park.workerPct}% of ${r.park.workerHours} h`,
  ),
);
L.push(
  row('Parked hours by reason', (r) =>
    Object.entries(r.park.cats)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${v}`)
      .join(', '),
  ),
);
L.push(
  row(
    'Human-review items declared / removed',
    (r) => `${r.hr.declaredEvents} declare events / ${r.hr.removed} removed`,
  ),
);
for (const code of [
  'review_item_protected',
  'acceptance_protected',
  'producer_cannot_lead',
  'ready_owner_only',
  'readiness_unchecked',
])
  L.push(row(`Recorded refusal ${code}`, (r) => r.refusals[code]));
L.push(row('Producer-session claims', (r) => r.producerSessionClaims));
L.push(row('Self-readied mid-flight tickets', (r) => r.selfReadiedMidflight));
L.push(row('Relayed decisions', (r) => r.relayedDecisions));
L.push(
  row(
    'Lessons per epic closed in window',
    (r) =>
      Object.entries(r.lessonsPerClosedEpic)
        .map(([id, n]) => `${id}: ${n}`)
        .join(', ') || '0 (no closed epic)',
  ),
);
L.push(row('Done (non-Epic/Release)', (r) => `${r.done.n} (${r.done.perActiveDay}/active day)`));
L.push(
  row('Done per day', (r) =>
    Object.entries(r.done.perDay)
      .map(([k, v]) => `${k.slice(5)}:${v}`)
      .join(' '),
  ),
);
L.push(
  row('Notes per Done item mean/median', (r) => `${r.done.notesMean} / ${r.done.notesMedian}`),
);
L.push(
  row('Note chars per Done item mean/median', (r) => `${r.done.charsMean} / ${r.done.charsMedian}`),
);
L.push('');
for (const r of results) {
  L.push(`## ${r.window.name}`, '');
  L.push(
    'Per epic: | epic | producers | mid-epic adds (by producer) | self-readied | producer lead runs | cross-epic actions | lead h | parked% | done | HR removed | kids at epic start / window start / now |',
  );
  L.push('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const e of r.epicRows)
    L.push(
      `| ${e.epic} | ${e.producers.join(', ') || '-'} | ${e.midEpic || 0} (${e.midEpicByProducer || 0}) | ${e.sameActorReady || 0} | ${e.producerLeadRuns || 0} | ${e.crossEpicActions || 0} | ${e.leadHours ?? '-'} | ${e.parkedPct ?? '-'} | ${e.done || 0} | ${e.hrRemoved || 0} | ${e.atStart ?? '-'} / ${e.atWinStart ?? '-'} / ${e.now ?? '-'} |`,
    );
  L.push(
    '',
    'Mid-epic adds:',
    ...r.midEpic.rows.map(
      (m) =>
        `- ${m.at.slice(5, 16)} ${m.item} into ${m.epic} by ${m.by}${m.byInferred && m.byInferred !== m.by ? ` (inferred ${m.byInferred})` : ''}`,
    ),
  );
  L.push(
    '',
    'Self-readied (labelled):',
    ...r.ready.rows
      .filter((x) => x.same)
      .map((x) => `- ${x.item} (${x.epic}) by ${x.creator} in ${r1(x.minutes)} min`),
  );
  L.push(
    '',
    'Producer lead runs:',
    ...r.selfClaims.rows.map(
      (s) =>
        `- ${s.at.slice(5, 16)} ${s.producer} (home ${s.home}) led ${s.item} ${s.type} in ${s.epic}`,
    ),
  );
  L.push(
    '',
    'Producer notes naming other epic tickets (ticket: notes):',
    ...Object.entries(r.mentions.tickets)
      .slice(0, 15)
      .map(([k, v]) => `- ${k}: ${v}`),
  );
  L.push(
    '',
    'Labelled cross-epic by pair:',
    ...Object.entries(
      tallyBy(r.cross.rows.filter((c) => c.strict).map((c) => `${c.producer} -> ${c.target}`)),
    ).map(([k, v]) => `- ${k}: ${v}`),
  );
  L.push(
    '',
    'Cross-epic by pair (incl inferred):',
    ...Object.entries(r.cross.byPair).map(([k, v]) => `- ${k}: ${v}`),
  );
  L.push(
    '',
    'Cross-epic by type:',
    ...Object.entries(r.cross.byType).map(([k, v]) => `- ${k}: ${v}`),
  );
  L.push(
    '',
    'HR removed:',
    ...r.hr.rows.map(
      (h) =>
        `- ${h.at.slice(5, 16)} ${h.item} (${h.epic}) by ${h.by}${h.byInferred ? ` (inferred ${h.byInferred})` : ''}`,
    ),
  );
  L.push('');
}
console.log(L.join('\n'));
db.close();
