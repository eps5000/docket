#!/usr/bin/env node
/** DKT-461: a synthetic data directory at production scale, built with a given checkout's schema.
 * Counts come from aggregate reads of production on 2026-12-12 (no production text or records):
 * 880 items (2 projects), 750 links, about 178k events, about 1,000 runs, 900 PRs.
 * Usage: node seed.mjs <built-checkout> <out-data-dir>
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2]);
const out = resolve(process.argv[3]);
mkdirSync(out, { recursive: true });
const { createRuntime } = await import(pathToFileURL(join(root, 'server/dist/runtime.js')).href);
const rt = createRuntime({ dataDir: out, env: {}, log: () => {} });
const db = rt.db.sqlite;
void createRequire;

let a = 461;
const rnd = () => {
  a = (a + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (list) => list[Math.floor(rnd() * list.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const WORDS =
  'event lease review packet branch merge queue worker owner epic ticket plan check record link project shared change state update request cache index page board route model table query deploy run test note'.split(
    ' ',
  );
const prose = (chars) => {
  let s = '';
  while (s.length < chars) s += `${pick(WORDS)} `;
  return s.slice(0, chars);
};
let n = 0;
const id = (prefix) => {
  const h = createHash('sha256').update(`dkt461-${++n}`).digest('hex').toUpperCase();
  return `${prefix}_01M${h.replace(/[^0-9A-F]/g, '').slice(0, 23)}`;
};
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const DAY = 86_400_000;
const start = now - 35 * DAY;
const columns = new Map();
const insert = (table, row) => {
  const keys = Object.keys(row);
  const sig = `${table}:${keys.join()}`;
  if (!columns.has(sig))
    columns.set(
      sig,
      db.prepare(
        `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
      ),
    );
  return columns
    .get(sig)
    .run(
      ...keys.map((k) =>
        row[k] !== null && typeof row[k] === 'object' ? JSON.stringify(row[k]) : row[k],
      ),
    );
};
const stamps = (at) => ({ created_at: iso(at), updated_at: iso(at) });

// [type, status, count], from the aggregate read.
const SHAPE = {
  DKT: {
    epics: { done: 17, progress: 2, review: 1, inbox: 6, planning: 1 },
    tickets: [
      ['Release', 'done', 11],
      ['Exploration', 'done', 16],
      ['Implementation', 'done', 169],
      ['Bug', 'done', 114],
      ['Design', 'done', 19],
      ['Implementation', 'canceled', 18],
      ['Bug', 'canceled', 6],
      ['Design', 'canceled', 1],
      ['Implementation', 'progress', 2],
      ['Implementation', 'ready', 12],
      ['Exploration', 'planning', 3],
      ['Design', 'planning', 1],
      ['Implementation', 'inbox', 18],
      ['Design', 'inbox', 1],
      ['Exploration', 'ready', 1],
      ['Bug', 'inbox', 24],
      ['Exploration', 'inbox', 7],
      ['Exploration', 'canceled', 7],
      ['Bug', 'ready', 1],
      ['Bug', 'planning', 4],
      ['Implementation', 'planning', 1],
      ['Bug', 'progress', 2],
    ],
  },
  GF: {
    epics: { progress: 3, planning: 13, done: 10, ready: 8, inbox: 25 },
    tickets: [
      ['Implementation', 'inbox', 17],
      ['Implementation', 'ready', 101],
      ['Implementation', 'progress', 2],
      ['Implementation', 'done', 50],
      ['Implementation', 'planning', 61],
      ['Implementation', 'canceled', 20],
      ['Bug', 'done', 31],
      ['Bug', 'progress', 2],
      ['Exploration', 'done', 5],
      ['Design', 'done', 1],
      ['Bug', 'planning', 2],
      ['Design', 'canceled', 1],
      ['Exploration', 'planning', 1],
      ['Bug', 'canceled', 7],
      ['Exploration', 'inbox', 10],
      ['Design', 'inbox', 3],
      ['Release', 'ready', 6],
      ['Release', 'done', 1],
      ['Bug', 'ready', 8],
      ['Release', 'planning', 7],
      ['Design', 'planning', 3],
      ['Design', 'ready', 1],
      ['Release', 'inbox', 2],
      ['Exploration', 'ready', 2],
      ['Bug', 'inbox', 12],
    ],
  },
};
const all = [];
const prs = [];
db.transaction(() => {
  for (const [key, shape] of Object.entries(SHAPE)) {
    insert('projects', {
      id: `prj_${key}`,
      key,
      name: `Synthetic ${key}`,
      short_name: key,
      color: '#3b5bdb',
      next_seq: 1000,
      default_satisfied_when: 'done',
      version: 1,
      ...stamps(start),
    });
    insert('project_workflows', {
      id: id('pwf'),
      project_key: key,
      version_no: 1,
      content_md: prose(6000),
      author: 'owner',
      ...stamps(start),
    });
    const labels = Array.from({ length: 26 }, (_, i) => {
      const lid = id('lbl');
      insert('labels', {
        id: lid,
        project_key: key,
        name: `area-${i}`,
        brief_md: i % 4 ? '' : prose(800),
        version: 1,
        ...stamps(start),
      });
      return lid;
    });
    const parts = Array.from({ length: 220 }, (_, i) => {
      const pk = `file:src/area-${i}.ts`;
      insert('shared_parts', {
        id: id('spt'),
        project_key: key,
        key: pk,
        kind: 'file',
        paths: [`src/area-${i}.ts`],
        single_writer: i % 20 ? 0 : 1,
        created_by: 'codex',
        version: 1,
        ...stamps(start),
      });
      return pk;
    });
    const list = [];
    for (const [status, count] of Object.entries(shape.epics))
      for (let i = 0; i < count; i++) list.push({ type: 'Epic', status });
    const tickets = shape.tickets.flatMap(([type, status, count]) =>
      Array.from({ length: count }, () => ({ type, status })),
    );
    // Shuffle so each epic gets a mix; GF-1 and DKT-60 exist for get_context.
    for (let i = tickets.length - 1; i > 0; i--) {
      const j = int(0, i);
      [tickets[i], tickets[j]] = [tickets[j], tickets[i]];
    }
    list.push(...tickets);
    const epics = [];
    list.forEach((row, i) => {
      row.id = `${key}-${i + 1}`;
      row.key = key;
      row.at = start + Math.floor((i / list.length) * 30 * DAY);
      row.done = row.status === 'done' || row.status === 'canceled';
      if (row.type === 'Epic') epics.push(row);
      else {
        const open = epics.filter((e) => (row.done ? true : e.status !== 'done'));
        row.epic = rnd() < 0.85 ? pick(open).id : null;
      }
      const closed = row.done ? iso(row.at + int(1, 4) * DAY) : null;
      insert('items', {
        id: row.id,
        project_key: key,
        type: row.type,
        title: `${row.type} ${row.id}: ${prose(60)}`,
        description_md: prose(int(400, 3000)),
        outcome_md: prose(int(120, 400)),
        status: row.status,
        priority: int(1, 3),
        epic_id: row.epic ?? null,
        closed_by: closed ? 'agent' : null,
        closed_at: closed,
        archived_at: row.done && rnd() < 0.45 ? closed : null,
        branch: row.type === 'Epic' ? null : `eps5000/${row.id.toLowerCase()}-work`,
        known_gaps:
          rnd() < 0.15 ? [{ gap: prose(80), reason: prose(120), settled: prose(60) }] : null,
        version: int(2, 14),
        created_at: iso(row.at),
        updated_at: closed ?? iso(now - int(1, 5) * DAY),
      });
      for (let p = 0; p < int(2, 6); p++)
        insert('acceptance_criteria', {
          id: id('acc'),
          item_id: row.id,
          position: p,
          text: prose(int(80, 300)),
          ...stamps(row.at),
        });
      if (rnd() < 0.15)
        insert('item_labels', {
          id: id('ilb'),
          item_id: row.id,
          label_id: pick(labels),
          ...stamps(row.at),
        });
      if (row.type !== 'Epic')
        for (const part of new Set(Array.from({ length: int(0, 6) }, () => pick(parts))))
          insert('item_shared_changes', {
            id: id('isc'),
            item_id: row.id,
            part_key: part,
            change: 'change',
            declared_by: 'codex',
            declared_at: iso(row.at),
            ...stamps(row.at),
          });
      all.push(row);
    });
    for (let i = 0; i < 110; i++)
      insert('decision_records', {
        id: id('dec'),
        project_key: key,
        ...(i % 3
          ? { scope_kind: 'epic', scope_id: pick(epics).id }
          : { scope_kind: 'project', scope_id: null }),
        title: prose(70),
        decision_md: prose(int(200, 900)),
        rationale_md: prose(300),
        authority: i % 2 ? 'agent' : 'owner',
        author: i % 2 ? 'codex' : 'owner',
        status: 'active',
        version: 1,
        ...stamps(start + i * 6 * 3_600_000),
      });
    const seen = new Set();
    const items = all.filter((r) => r.key === key);
    for (let i = 0; i < 375;) {
      const x = int(0, items.length - 2);
      const y = Math.min(items.length - 1, x + int(1, 40));
      const sig = `${x}-${y}`;
      if (x === y || seen.has(sig) || items[y].epic === items[x].id) continue;
      seen.add(sig);
      insert('links', {
        id: id('lnk'),
        from_id: items[x].id,
        to_id: items[y].id,
        type: i % 6 ? 'blocks' : 'relates',
        satisfied_when: i % 6 ? pick(['done', 'done', 'merged']) : null,
        created_by: 'codex',
        version: 1,
        ...stamps(items[y].at),
      });
      i++;
    }
  }
})();

const insertEvent = db.prepare(
  `INSERT INTO events (at, actor_kind, client, label, run_id, project_key, item_id, type, summary, data, mutation_id)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
const events = [];
const ev = (at, row, run, type, summary, data, actor = 'agent') =>
  events.push([
    iso(at),
    actor,
    actor === 'agent' ? 'codex' : null,
    actor === 'agent' ? 'worker' : null,
    run,
    row.key,
    row.id,
    type,
    summary,
    JSON.stringify(data),
  ]);
let prNumber = 1;
let openRuns = 0;
db.transaction(() => {
  for (const row of all) {
    ev(row.at, row, null, 'item.created', `Created ${row.id}`, { item: row.id, type: row.type });
    const started = ['progress', 'review', 'done'].includes(row.status);
    const runs = started ? (row.type === 'Epic' ? int(2, 8) : int(1, 4)) : rnd() < 0.2 ? 1 : 0;
    const dvId = id('dv');
    const docId = id('doc');
    if (started || rnd() < 0.3) {
      const body = prose(4000);
      const sha = createHash('sha256').update(body).digest('hex');
      const path = `${row.key}/${docId}/${dvId}.md`;
      mkdirSync(join(out, 'docs', row.key, docId), { recursive: true });
      writeFileSync(join(out, 'docs', path), body);
      insert('documents', {
        id: docId,
        project_key: row.key,
        item_id: row.id,
        name: 'plan.md',
        kind: 'planning',
        ...stamps(row.at),
      });
      insert('document_versions', {
        id: dvId,
        document_id: docId,
        version_no: 1,
        mime: 'text/markdown',
        size: body.length,
        sha256: sha,
        path,
        created_by: 'codex',
        ...stamps(row.at),
      });
      ev(row.at + 1000, row, null, 'document.added', 'Added plan.md', {
        document: docId,
        version: dvId,
      });
    }
    if (started)
      insert('plan_versions', {
        id: id('plv'),
        item_id: row.id,
        version_no: 1,
        created_by: 'codex',
        ...stamps(row.at),
      });
    for (let p = 0; started && p < int(4, 8); p++) {
      insert('work_steps', {
        id: id('wst'),
        item_id: row.id,
        plan_version_no: 1,
        position: p,
        text: prose(90),
        state: row.done ? 'done' : p === 0 ? 'current' : 'todo',
        added_by: 'codex',
        version: 2,
        ...stamps(row.at),
      });
      insert('agent_checks', {
        id: id('chk'),
        item_id: row.id,
        position: p,
        text: prose(110),
        state: row.done ? 'pass' : 'todo',
        evidence: row.done ? prose(160) : null,
        added_by: 'codex',
        version: 2,
        ...stamps(row.at),
      });
    }
    for (let r = 0; r < runs; r++) {
      const runId = id('run');
      const begin = row.at + r * 5 * 3_600_000 + 60_000;
      const live = r === runs - 1 && !row.done && started && openRuns < 13;
      if (live) openRuns++;
      const last = live ? now - int(1, 20) * 60_000 : begin + int(1, 4) * 3_600_000;
      insert('runs', {
        id: runId,
        item_id: row.id,
        client: 'codex',
        label: `${row.id.toLowerCase()}-worker`,
        session_id: `sess-${runId}`,
        is_lead: 1,
        state: live ? (openRuns % 2 ? 'parked' : 'open') : 'finished',
        last_signal_at: iso(last),
        last_signal_kind: 'report',
        lease_expires_at: live ? iso(now + 3_600_000) : null,
        summary: live ? null : prose(140),
        end_reason: live ? null : 'finished',
        parked_reason: live && openRuns % 2 ? prose(60) : null,
        parked_at: live && openRuns % 2 ? iso(last) : null,
        workspace: {
          host: 'host',
          repo: `C:/repo/${row.key}`,
          path: `C:/ws/${row.id.toLowerCase()}-${r}`,
          branch: `eps5000/${row.id.toLowerCase()}-work`,
          base_ref: 'origin/main',
          head_sha: createHash('sha1').update(runId).digest('hex'),
          dirty: false,
          // About 7 worktrees with unpushed work in production; the rest are pushed.
          pushed_sha: rnd() < 0.01 ? null : createHash('sha1').update(runId).digest('hex'),
        },
        version: 3,
        created_at: iso(begin),
        updated_at: iso(last),
      });
      ev(begin, row, runId, 'claim.granted', `Claimed ${row.id}`, { run_id: runId });
      ev(begin, row, runId, 'run.started', `Run started on ${row.id}`, { run_id: runId });
      for (let k = 0; k < (rnd() < 0.35 ? 1 : 0); k++) {
        const rsc = id('rsc');
        insert('run_resources', {
          id: rsc,
          run_id: runId,
          kind: pick(['process', 'dev_server', 'container', 'session', 'other']),
          label: prose(30),
          locator: `res-${rsc}`,
          started_at: iso(begin),
          released_at: rnd() < 0.85 ? iso(last) : null,
          ...stamps(begin),
        });
        ev(begin, row, runId, 'resource.declared', 'Declared a resource', {
          resource_id: rsc,
          run_id: runId,
        });
        ev(last, row, runId, 'resource.released', 'Released a resource', {
          resource_id: rsc,
          run_id: runId,
        });
      }
      for (let c = 0; c < int(1, 5); c++) {
        const sha = createHash('sha1').update(`${runId}${c}`).digest('hex');
        insert('commits', {
          id: id('cmt'),
          item_id: row.id,
          sha,
          branch: `eps5000/${row.id.toLowerCase()}-work`,
          message: prose(60),
          reported_by: 'codex',
          reported_at: iso(begin + c * 600_000),
          run_id: runId,
          pushed: 1,
          ...stamps(begin + c * 600_000),
        });
        ev(begin + c * 600_000, row, runId, 'commit.reported', `Reported ${sha.slice(0, 7)}`, {
          sha,
          pushed: true,
        });
      }
      if (!live)
        ev(last, row, runId, 'run.ended', 'Run ended', { run_id: runId, state: 'finished' });
      row.lastRun = runId;
    }
    if (started && row.type !== 'Epic')
      for (let p = 0; p < int(1, 2); p++) {
        const number = prNumber++;
        const prId = id('ghp');
        const merged = row.status === 'done';
        const at = row.at + DAY;
        insert('github_prs', {
          id: prId,
          repo: `eps5000/${row.key === 'GF' ? 'gameflow' : 'docket'}`,
          number,
          title: `${row.id}: ${prose(50)}`,
          head_branch: `eps5000/${row.id.toLowerCase()}-work`,
          state: merged ? 'merged' : 'open',
          draft: 0,
          head_sha: createHash('sha1').update(prId).digest('hex'),
          merged_at: merged ? iso(at) : null,
          ci: 'passed',
          opened_at: iso(at - 3_600_000),
          remote_updated_at: iso(at),
          merged_sha: merged ? createHash('sha1').update(`m${prId}`).digest('hex') : null,
          base_branch: 'main',
          default_branch: 'main',
          additions: int(5, 900),
          deletions: int(1, 300),
          ...stamps(at),
        });
        insert('github_pr_links', {
          id: id('gpl'),
          pr_id: prId,
          item_id: row.id,
          kind: 'reported',
          run_id: row.lastRun ?? null,
          ...stamps(at),
        });
        insert('artifacts', {
          id: id('art'),
          item_id: row.id,
          kind: 'pr',
          label: `PR #${number}`,
          url: `https://github.com/eps5000/docket/pull/${number}`,
          state: merged ? 'merged' : 'open',
          ...stamps(at),
          run_id: row.lastRun ?? null,
        });
        ev(at, row, row.lastRun ?? null, 'artifact.linked', `Linked PR #${number}`, { number });
        prs.push(prId);
      }
    if (started)
      ev(
        row.at + 120_000,
        row,
        row.lastRun ?? null,
        'item.status_changed',
        `${row.id} moved to progress`,
        { status: { old: 'ready', new: 'progress' } },
      );
    if (row.done)
      ev(row.at + 2 * DAY, row, null, 'item.status_changed', `${row.id} moved to ${row.status}`, {
        status: { old: 'progress', new: row.status },
      });
  }
  // Pad to the production event count: most events are run signals and edits on worked items.
  const worked = all.filter((r) => r.lastRun);
  const PAD = [
    ['run.status_updated', 0.3],
    ['run.activity', 0.2],
    ['step.updated', 0.15],
    ['checks.updated', 0.1],
    ['item.updated', 0.1],
    ['resource.register_changed', 0.08],
    ['note.added', 0.07],
  ];
  while (events.length < 177_900) {
    const row = pick(worked);
    let x = rnd();
    let type = 'note.added';
    for (const [t, p] of PAD) {
      if (x < p) {
        type = t;
        break;
      }
      x -= p;
    }
    const data =
      type === 'item.updated'
        ? { changed: { description_md: { old: prose(700), new: prose(700) } } }
        : { run_id: row.lastRun, note: prose(int(80, 700)) };
    ev(
      Math.min(now - 60_000, row.at + int(1, 5 * DAY)),
      row,
      row.lastRun,
      type,
      `${type} ${row.id} ${prose(40)}`,
      data,
    );
  }
  events.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  events.forEach((e, i) => insertEvent.run(...e, `mut_dkt461_${i}`));
})();
// OVERLAPS=<n>: sequenced overlaps per project, each fenced by a `blocks` link on merge (what DKT-409 reads).
db.transaction(() => {
  for (const key of Object.keys(SHAPE)) {
    const rows = db
      .prepare(
        `SELECT l.id, l.from_id, l.to_id FROM links l JOIN items a ON a.id = l.from_id JOIN items b ON b.id = l.to_id
         WHERE l.type = 'blocks' AND a.project_key = ? AND a.type <> 'Epic' AND b.type <> 'Epic' LIMIT ?`,
      )
      .all(key, Number(process.env.OVERLAPS ?? 0));
    for (const l of rows) {
      db.prepare("UPDATE links SET satisfied_when = 'merged' WHERE id = ?").run(l.id);
      const [x, y] = [l.from_id, l.to_id].sort();
      insert('part_overlaps', {
        id: id('pov'),
        project_key: key,
        item_a: x,
        item_b: y,
        claimed_first: l.from_id,
        parts: ['file:src/area-1.ts'],
        state: 'sequenced',
        link_id: l.id,
        raised_at: iso(now - DAY),
        decided_by: 'codex',
        decided_at: iso(now - DAY),
        version: 1,
        ...stamps(now - DAY),
      });
    }
  }
})();
// Production has the Orca audit marker, so first boot must not take its one-off pre-cutover backup.
const cut = insertEvent.run(
  iso(now - 30_000),
  'system',
  null,
  null,
  null,
  null,
  null,
  'sync.ingested',
  'Audit cutover',
  JSON.stringify({ source: 'orca-audit', action: 'cutover' }),
  'mut_dkt461_cut',
);
insert('settings', {
  key: 'orca_audit_lifecycle_v1',
  value: {
    cutover_seq: Number(cut.lastInsertRowid),
    cutover_at: iso(now - 30_000),
    pruned_through_seq: 0,
    last_compacted_at: null,
  },
  ...stamps(now - 30_000),
});
const count = (t) => db.prepare(`SELECT count(*) n FROM ${t}`).get().n;
const summary = Object.fromEntries(
  [
    'items',
    'links',
    'runs',
    'events',
    'github_prs',
    'commits',
    'work_steps',
    'run_resources',
    'item_shared_changes',
  ].map((t) => [t, count(t)]),
);
await rt.close();
console.log(JSON.stringify(summary));
