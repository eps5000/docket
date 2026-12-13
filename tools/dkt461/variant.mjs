/** DKT-461: patch a bench build's dist to price candidate fixes. Never product code. variant.mjs <checkout> <name> */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [root, name] = process.argv.slice(2);
const edit = (file, pairs) => {
  const path = join(root, 'server/dist/domain', file);
  let s = readFileSync(path, 'utf8');
  for (const [from, to] of pairs) {
    if (s.split(from).length !== 2)
      throw new Error(`${name}: expected one match in ${file}: ${from}`);
    s = s.replace(from, () => to);
  }
  writeFileSync(path, s);
};
const memo = () =>
  edit('workflow/page-states.js', [
    ['export function pageWorkflowStates(', 'function pageWorkflowStatesOnce('],
    [
      'export function primeParentOwnerPage(',
      `const reads = new WeakMap();
/** One evaluation per item per read (a read has one now). */
export function pageWorkflowStates(db, ids, now, config) {
  let read = reads.get(db);
  if (read?.now !== now) reads.set(db, (read = { now, states: new Map() }));
  const missing = ids.filter((id) => !read.states.has(id));
  if (missing.length) for (const [id, state] of pageWorkflowStatesOnce(db, missing, now, config)) read.states.set(id, state);
  return new Map([...new Set(ids)].map((id) => [id, read.states.get(id)]));
}
export function primeParentOwnerPage(`,
    ],
  ]);
const cache = () => {
  edit('epic-rollup.js', [
    [
      'export function stalledEpics(',
      `const stalls = new WeakMap();
/** The stalled set for one scope, until the next committed event or 30 s. */
export function stalledEpics(db, config, now, epicIds, edges, known, observedAt) {
  const seq = db.sqlite.prepare('SELECT max(seq) AS n FROM events').get().n;
  let held = stalls.get(db);
  if (held?.seq !== seq || Date.now() - held.at > 30000) stalls.set(db, (held = { seq, at: Date.now(), sets: new Map() }));
  const key = epicIds.join();
  let hit = held.sets.get(key);
  if (!hit) {
    const onsets = new Map();
    hit = { result: stalledEpicsNow(db, config, now, epicIds, edges, known, onsets), onsets };
    held.sets.set(key, hit);
  }
  if (observedAt) for (const [id, at] of hit.onsets) observedAt.set(id, at);
  return new Map(hit.result);
}
function stalledEpicsNow(`,
    ],
  ]);
};
const variants = {
  nostall: () =>
    edit('views.js', [
      ['problemSet(r, scope, undefined, true)', 'problemSet(r, scope, undefined, false)'],
    ]),
  memo,
  cache,
  both: () => {
    memo();
    cache();
  },
};
variants[name]();
