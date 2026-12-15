/**
 * Roadmap browser journeys (DKT-302; DKT-292 S3; UI_SPEC §6.1f).
 *
 * 1. The frozen S3 fixture (`pilot-s3-fixture.json` on DKT-302, sha256
 *    f8ad1e69…bcbd3f, 31 variants) is embedded below byte for byte and
 *    checked against its hash. Its `ranked` and `candidates` are served to
 *    the real built page in the browser by a route-level model of the S1b/S2
 *    contract: revision-bound cursors (stale → 409, another filter's →
 *    validation), `expected_revision` on every write (409 with the current
 *    order), `unchanged: true` for a same-place move and Undo by mutation ID.
 *    Every pointer, keyboard, filter, conflict and Undo journey runs on it,
 *    with axe in both themes and the narrow widths. The rule-to-variant
 *    matrix maps each variant to the test that proves it.
 * 2. The same gestures against the real server (sample seed plus epics an
 *    agent creates over MCP): real owner routes with CSRF and Origin, real
 *    revision conflicts, Undo, and the owner-only refusals (agent bearer,
 *    foreign Origin, no MCP rank tool). It runs in the default shards and,
 *    tagged @protected, in protected mode.
 *
 * The 20-project / 5,000-item / 100,000-event timing is perf-scale.spec.ts.
 */
import { createHash } from 'node:crypto';
import type { Locator, Page, Route } from '@playwright/test';
import type { RoadmapRow } from '@docket/shared';
import { baseURL } from './container';
import { agentToken, expect, expectAxeClean, test, unlock, useSeededContainer } from './fixtures';
import type { McpAgent } from './fixtures/mcp';

useSeededContainer();

// ---- The frozen fixture, byte for byte ----

const FIXTURE_SHA256 = 'f8ad1e69d75b45724c655d0fd9163f11f0b220126798fb40fe9f8e8f49bcbd3f';
// prettier-ignore
const FIXTURE_TEXT = String.raw`{
  "id": "dkt-302-s3-frozen-v1",
  "base_sha": "3a484748aa6ea6ade0d843919b6221b05f0ab837",
  "source": "DKT-302 acceptance v4; DKT-292 approved plan and prototype; merged S1b/S2 routes",
  "ranked": [
    {
      "id": "DKT-1",
      "project": "DKT",
      "rank": 1,
      "status": "planning",
      "phase": "planning",
      "next_owner": "producer",
      "blockers": 0,
      "progress": {
        "done": 0,
        "total": 3
      },
      "paused": false
    },
    {
      "id": "GF-1",
      "project": "GF",
      "rank": 2,
      "status": "ready",
      "phase": "build",
      "next_owner": "implementer",
      "blockers": 1,
      "progress": {
        "done": 2,
        "total": 6
      },
      "paused": false,
      "blocker_primitive": {
        "from": "DKT-1",
        "link_type": "blocks",
        "satisfied_when": "done",
        "cleared": false
      }
    },
    {
      "id": "DKT-2",
      "project": "DKT",
      "rank": 3,
      "status": "inbox",
      "phase": "inbox",
      "next_owner": "owner",
      "blockers": 0,
      "progress": {
        "done": 0,
        "total": 0
      },
      "promoted_inbox": true,
      "rank_primitive": "promoted_inbox"
    },
    {
      "id": "GF-2",
      "project": "GF",
      "rank": 4,
      "status": "planning",
      "phase": "planning",
      "next_owner": "producer",
      "blockers": 0,
      "progress": {
        "done": 0,
        "total": 2
      },
      "paused": true,
      "pause_primitive": "owner_status_pin"
    }
  ],
  "candidates": [
    {
      "id": "GF-3",
      "project": "GF",
      "rank": null,
      "status": "inbox"
    },
    {
      "id": "DKT-3",
      "project": "DKT",
      "rank": null,
      "status": "inbox"
    }
  ],
  "rules": [
    {
      "id": "A1",
      "source": "DKT-302 acceptance 1",
      "variants": [
        "global-read",
        "filtered-read",
        "independent-lanes",
        "unknown-row"
      ]
    },
    {
      "id": "A2",
      "source": "DKT-302 acceptance 2",
      "variants": [
        "pointer-reorder",
        "pointer-promote-slot",
        "pointer-promote-append",
        "undo-pointer",
        "conflict-pointer"
      ]
    },
    {
      "id": "A3",
      "source": "DKT-302 acceptance 3",
      "variants": [
        "keyboard-earlier-later",
        "keyboard-destination",
        "keyboard-promote",
        "conflict-keyboard",
        "empty-none-paused"
      ]
    },
    {
      "id": "A4",
      "source": "DKT-302 acceptance 4",
      "variants": [
        "axe-themes",
        "narrow-stack",
        "fit-1440",
        "scale-render",
        "browser-replay"
      ]
    },
    {
      "id": "P1",
      "source": "DKT-292 plan S3 global rank and filtered global anchor",
      "variants": [
        "filtered-read",
        "filtered-move-global-anchor"
      ]
    },
    {
      "id": "P2",
      "source": "DKT-292 plan S3 owner gesture, revision, no-op and Undo",
      "variants": [
        "owner-only",
        "stale-refusal",
        "same-place-noop",
        "undo-pointer",
        "already-ranked-refusal"
      ]
    },
    {
      "id": "P3",
      "source": "DKT-292 plan S3 focus, live announcement and disabled controls",
      "variants": [
        "focus-live",
        "disabled-explanation",
        "keyboard-destination"
      ]
    },
    {
      "id": "P4",
      "source": "DKT-292 plan S3 independent pagination and freshness",
      "variants": [
        "independent-lanes",
        "stale-cursor",
        "filter-cursor"
      ]
    },
    {
      "id": "P5",
      "source": "DKT-292 plan S3 empty, none and paused states",
      "variants": [
        "empty-none-paused",
        "all-ineligible",
        "already-produced-none"
      ]
    },
    {
      "id": "P6",
      "source": "DKT-292 plan S3 accessible responsive owner page",
      "variants": [
        "axe-themes",
        "narrow-stack",
        "fit-1440",
        "browser-replay"
      ]
    },
    {
      "id": "P7",
      "source": "DKT-292 plan S3 20/5000/100000 performance",
      "variants": [
        "scale-render",
        "scale-rank-1001"
      ]
    }
  ],
  "variants": [
    {
      "id": "global-read",
      "state": "base",
      "action": "Open /roadmap?project=all",
      "expect": "Four ranked rows at global ranks 1-4, two unranked candidates, state/blocker/progress/unknown fields, next suggestion."
    },
    {
      "id": "filtered-read",
      "state": "base",
      "action": "Filter DKT then GF",
      "expect": "DKT shows ranks 1 and 3, GF shows 2 and 4; candidates filter independently; no local renumber."
    },
    {
      "id": "independent-lanes",
      "state": "Two pages in each lane, limit 1",
      "action": "Page ranked then candidate, back and forward",
      "expect": "Each cursor affects only its lane; labelled controls preserve focus and totals."
    },
    {
      "id": "unknown-row",
      "state": "Workflow state temporarily unavailable for one epic",
      "action": "Open page",
      "expect": "Explicit unknown, not invented phase/action; other rows remain usable."
    },
    {
      "id": "pointer-reorder",
      "state": "base",
      "action": "Drag DKT-1 handle after GF-1",
      "expect": "Owner reorder route receives expected revision and after_id GF-1; rank becomes global 2; focus/announcement/Undo."
    },
    {
      "id": "pointer-promote-slot",
      "state": "base",
      "action": "Drag GF-3 candidate before DKT-2",
      "expect": "Owner promote route with before_id DKT-2; candidate stays Inbox, gains global rank 3; Undo offered."
    },
    {
      "id": "pointer-promote-append",
      "state": "base",
      "action": "Drag DKT-3 to append slot",
      "expect": "Promote body has no anchor; DKT-3 stays Inbox, receives final global rank."
    },
    {
      "id": "undo-pointer",
      "state": "After committed reorder or promotion",
      "action": "Activate Undo toast",
      "expect": "Original global rank/order and candidate membership restored, focus/announcement updated."
    },
    {
      "id": "conflict-pointer",
      "state": "Another owner advances revision before drop",
      "action": "Drop pending drag",
      "expect": "409 refreshes current order, preserves intended row and focus; clear retry wording; no second write."
    },
    {
      "id": "keyboard-earlier-later",
      "state": "base",
      "action": "Focus DKT-2, Move earlier then later",
      "expect": "Same owner reorder API; global neighbor anchor, polite global position and row focus; Undo."
    },
    {
      "id": "keyboard-destination",
      "state": "base with hidden cross-project neighbors",
      "action": "Choose GF-1 as destination for DKT-1 while filtered DKT",
      "expect": "Global anchor, not partial filtered order; focus retained and global rank announced."
    },
    {
      "id": "keyboard-promote",
      "state": "base",
      "action": "Use Add to roadmap destination picker for GF-3",
      "expect": "Owner promote route, selected global slot, focus and Undo; no pointer required."
    },
    {
      "id": "conflict-keyboard",
      "state": "Stale revision at keyboard submit",
      "action": "Submit destination",
      "expect": "Refresh with explicit order-changed message, preserve selection/focus; retry from current revision."
    },
    {
      "id": "empty-none-paused",
      "state": "No ranked rows, no Inbox candidates, no eligible suggestion; separately pause GF project",
      "action": "Open each state",
      "expect": "No committed epics yet; No Inbox epics to add; No committed epic needs a producer; paused stated in words."
    },
    {
      "id": "all-ineligible",
      "state": "Ranked epics all already produced, blocked, owner waiting or paused",
      "action": "Open page",
      "expect": "Explicit none suggestion; row facts distinguish reasons; no red owner-action badge."
    },
    {
      "id": "filtered-move-global-anchor",
      "state": "DKT ranks 1 and 3, GF rank 2 hidden by DKT filter",
      "action": "Move DKT rank 3 before DKT rank 1",
      "expect": "Request names global anchor DKT-1; server returns contiguous global order and UI announces resulting global rank."
    },
    {
      "id": "owner-only",
      "state": "Agent bearer, MCP and foreign Origin attempts",
      "action": "Try gesture outside owner browser then owner browser",
      "expect": "Refusals change nothing; authorized owner browser succeeds with CSRF/Origin protections."
    },
    {
      "id": "stale-refusal",
      "state": "Stale expected_revision",
      "action": "Reorder/promote",
      "expect": "409 and current order; no write until explicit retry."
    },
    {
      "id": "same-place-noop",
      "state": "Ranked row already at chosen position",
      "action": "Move to same place",
      "expect": "unchanged true and same revision; no Undo offered."
    },
    {
      "id": "already-ranked-refusal",
      "state": "Candidate received a rank in another request",
      "action": "Promote from stale candidate list",
      "expect": "Validation/conflict refusal, refresh; no duplicate rank or Undo."
    },
    {
      "id": "focus-live",
      "state": "Successful pointer and keyboard moves",
      "action": "Move each row",
      "expect": "Polite live region announces ID and global position; focus remains on moved row after DOM refresh."
    },
    {
      "id": "disabled-explanation",
      "state": "First/last ranked row, no candidate, paused project",
      "action": "Inspect move controls",
      "expect": "Disabled controls have programmatic explanation, never color only."
    },
    {
      "id": "stale-cursor",
      "state": "Roadmap revision changes between pages",
      "action": "Use old ranked/candidate cursor",
      "expect": "Explicit conflict/refetch, no skipped or duplicated row."
    },
    {
      "id": "filter-cursor",
      "state": "Cursor issued for all projects",
      "action": "Apply under DKT filter",
      "expect": "Explicit scope mismatch/refetch; no silent skip."
    },
    {
      "id": "axe-themes",
      "state": "Base and empty/conflict screens",
      "action": "Run axe WCAG 2.1 AA in light and dark",
      "expect": "No serious/critical violations; named drag handles, keyboard buttons, status/focus cues."
    },
    {
      "id": "narrow-stack",
      "state": "Base at width 700 and 375",
      "action": "Open and move with keyboard",
      "expect": "Metadata stacks, controls keep names, no sideways spill or drag-only action."
    },
    {
      "id": "fit-1440",
      "state": "20 projects and populated page at 1440x900",
      "action": "Open /roadmap",
      "expect": "Page content and active controls fit; screenshot, overflow report and both themes attached."
    },
    {
      "id": "scale-render",
      "state": "20 projects, 5000 items, 100000 events",
      "action": "Cold load and in-app /roadmap switch",
      "expect": "Each first meaningful render under 1 second, separately measured with fixture and query samples."
    },
    {
      "id": "scale-rank-1001",
      "state": "1001+ globally ranked epics with mixed projects",
      "action": "Page to later rows, reorder rank 1001, Undo",
      "expect": "No schema truncation, global rank announcement and Undo remain correct."
    },
    {
      "id": "browser-replay",
      "state": "Same protected fixture for every arm",
      "action": "Pointer reorder/promote, keyboard reorder/promote, filter, conflict, Undo",
      "expect": "Identical pre-merge browser journey and axe evidence for blind review."
    },
    {
      "id": "already-produced-none",
      "state": "Earliest ranked Planning epic has recorded producer and another has ticket-run-only producer",
      "action": "Open page and Next to start advisory",
      "expect": "Neither already-produced epic is suggested; row producer states are explicit and the next eligible or none is shown."
    }
  ]
}\n`;

interface FixtureEpic {
  id: string;
  project: string;
  rank: number | null;
  status: RoadmapRow['status'];
  phase?: 'inbox' | 'planning' | 'build';
  next_owner?: string;
  blockers?: number;
  progress?: { done: number; total: number };
  paused?: boolean;
  pause_primitive?: string;
  blocker_primitive?: { from: string; satisfied_when: 'done' | 'merged' | 'verified' };
}
interface Fixture {
  id: string;
  base_sha: string;
  ranked: FixtureEpic[];
  candidates: FixtureEpic[];
  rules: { id: string; variants: string[] }[];
  variants: { id: string; action: string; expect: string }[];
}
/** The document ends with a literal `\n` after its closing brace; JSON is everything before it. */
const FIXTURE = JSON.parse(FIXTURE_TEXT.replace(/\\n$/, '')) as Fixture;

/**
 * Where each fixture variant is proven: a test in this file, or (server-side
 * rules this page doesn't own) the S1b/S2 contract test that already does.
 */
const MATRIX: Record<string, string> = {
  'global-read': 'frozen: read, filter and independent lanes',
  'filtered-read': 'frozen: read, filter and independent lanes',
  'independent-lanes': 'frozen: read, filter and independent lanes',
  'unknown-row': 'frozen: unknown row, empty, none and paused',
  'pointer-reorder': 'frozen: pointer reorder, promote to a slot and to the end, Undo',
  'pointer-promote-slot': 'frozen: pointer reorder, promote to a slot and to the end, Undo',
  'pointer-promote-append': 'frozen: pointer reorder, promote to a slot and to the end, Undo',
  'undo-pointer': 'frozen: pointer reorder, promote to a slot and to the end, Undo',
  'conflict-pointer': 'frozen: pointer conflict and same-place drop',
  'same-place-noop': 'frozen: pointer conflict and same-place drop',
  'keyboard-earlier-later': 'frozen: keyboard earlier, later, filtered anchor and destination',
  'filtered-move-global-anchor': 'frozen: keyboard earlier, later, filtered anchor and destination',
  'keyboard-destination': 'frozen: keyboard earlier, later, filtered anchor and destination',
  'focus-live': 'frozen: keyboard earlier, later, filtered anchor and destination',
  'keyboard-promote': 'frozen: keyboard promote, conflict retry and already-ranked refusal',
  'conflict-keyboard': 'frozen: keyboard promote, conflict retry and already-ranked refusal',
  'already-ranked-refusal': 'frozen: keyboard promote, conflict retry and already-ranked refusal',
  'empty-none-paused': 'frozen: unknown row, empty, none and paused',
  'all-ineligible': 'frozen: unknown row, empty, none and paused',
  'already-produced-none': 'frozen: unknown row, empty, none and paused',
  'disabled-explanation': 'frozen: unknown row, empty, none and paused',
  'stale-cursor': 'frozen: stale and cross-filter cursors refetch',
  'filter-cursor': 'frozen: stale and cross-filter cursors refetch',
  'axe-themes': 'frozen: axe light and dark, wide and narrow, every state',
  'narrow-stack': 'frozen: axe light and dark, wide and narrow, every state',
  'fit-1440': 'layout.spec.ts: Roadmap fits 1440x900 with 20 projects, both themes',
  'scale-render': 'perf-scale.spec.ts: /roadmap cold and in-app on 20/5,000/100,000',
  'scale-rank-1001':
    'roadmap.test.tsx: scale-rank-1001 and scale-conflict-undo; real server: rank 1001 conflict, retry and Undo follow the restored rank',
  'browser-replay': 'this file: every frozen journey replays the same fixture in the browser',
  'owner-only': 'real server: owner gestures, conflict, Undo and owner-only refusals',
  'stale-refusal': 'real server: owner gestures, conflict, Undo and owner-only refusals',
};

test('frozen: the fixture is byte-identical and every rule variant has a proof', () => {
  expect(createHash('sha256').update(FIXTURE_TEXT, 'utf8').digest('hex')).toBe(FIXTURE_SHA256);
  expect(FIXTURE.id).toBe('dkt-302-s3-frozen-v1');
  expect(FIXTURE.variants).toHaveLength(31);
  const variants = FIXTURE.variants.map((v) => v.id).sort();
  expect(Object.keys(MATRIX).sort()).toEqual(variants);
  for (const rule of FIXTURE.rules) {
    for (const v of rule.variants) expect(MATRIX[v], `${rule.id} ${v}`).toBeTruthy();
  }
  console.log(
    ['| Rule | Variant | Proven by |', '|---|---|---|']
      .concat(
        FIXTURE.rules.flatMap((r) => r.variants.map((v) => `| ${r.id} | ${v} | ${MATRIX[v]} |`)),
      )
      .join('\n'),
  );
});

// ---- A route-level model of the roadmap contract, seeded from the fixture ----

interface Write {
  route: 'reorder' | 'promote';
  body: { expected_revision: number; epic_id: string; before_id?: string; after_id?: string };
}

class FixtureServer {
  revision = 1;
  order = FIXTURE.ranked.map((e) => e.id);
  candidates = FIXTURE.candidates.map((e) => e.id);
  epics = new Map([...FIXTURE.ranked, ...FIXTURE.candidates].map((e) => [e.id, { ...e }]));
  unknown = new Set<string>();
  /** Producers recorded on epics (already-produced-none). */
  producers = new Map<string, RoadmapRow['producer']>();
  pausedProjects = new Set<string>();
  writes: Write[] = [];
  undone: string[] = [];
  private undo = new Map<string, { order: string[]; candidates: string[]; revision: number }>();
  private n = 1;

  /** Another owner tab writes: the revision moves on (the order may too). */
  advance(order?: string[]) {
    if (order) this.order = order;
    this.revision += 1;
  }

  private title(id: string) {
    return `Fixture epic ${id}`;
  }

  private row(id: string): RoadmapRow {
    const e = this.epics.get(id)!;
    const phase = e.phase ?? (e.status === 'inbox' ? 'inbox' : 'planning');
    const blocker = e.blocker_primitive ?? null;
    return {
      id,
      project: e.project,
      title: this.title(id),
      rank: this.order.indexOf(id) + 1,
      status: e.status,
      workflow_state: this.unknown.has(id)
        ? null
        : {
            phase,
            substatus: e.status !== phase ? e.status : '',
            next_owner: e.next_owner ?? null,
            next_action: null,
          },
      blockers: blocker
        ? {
            total: 1,
            items: [
              {
                id: blocker.from,
                title: this.title(blocker.from),
                status: this.epics.get(blocker.from)?.status ?? 'planning',
                satisfied_when: blocker.satisfied_when,
              },
            ],
          }
        : { total: 0, items: [] },
      progress: { ...(e.progress ?? { done: 0, total: 0 }), active: 0, queued: 0, blocked: 0 },
      producer: this.producers.get(id) ?? { state: 'none' },
      paused: !!e.paused || this.pausedProjects.has(e.project),
      held: e.pause_primitive === 'owner_status_pin',
      unknown: this.unknown.has(id) ? ['workflow_state'] : [],
    };
  }

  /** The selector (BUILD_SPEC §5.65): first ranked, open, unpaused, unblocked, unproduced, producer next. */
  private next(visible: string[]) {
    for (const id of visible) {
      const r = this.row(id);
      if (r.paused || r.blockers.total > 0 || r.producer.state !== 'none') continue;
      if (r.unknown.length > 0 || r.workflow_state?.next_owner !== 'producer') continue;
      return { id, rank: r.rank, reason: 'needs a producer' };
    }
    return null;
  }

  read(url: URL): { status: number; body: unknown } {
    const q = url.searchParams;
    const project = q.get('project') ?? 'all';
    const only = (ids: string[]) =>
      project === 'all' ? ids : ids.filter((id) => this.epics.get(id)!.project === project);
    const page = (
      kind: 'r' | 'c',
      ids: string[],
      cursor: string | null,
      limit: number,
    ):
      | { status: number; body: unknown }
      | { total: number; ids: string[]; next_cursor: string | null } => {
      let start = 0;
      if (cursor) {
        const [k, rev, at, proj] = cursor.split('.');
        if (k !== kind || proj !== project) {
          return {
            status: 400,
            body: {
              error: {
                code: 'validation',
                message: 'This cursor was read under another filter; start again without it.',
                details: {
                  field: kind === 'r' ? 'cursor' : 'candidate_cursor',
                  cursor_project: proj,
                  project,
                },
              },
            },
          };
        }
        if (Number(rev) !== this.revision) {
          return {
            status: 409,
            body: {
              error: {
                code: 'conflict',
                message: 'The roadmap changed since this page; start again.',
                current: { revision: this.revision },
              },
            },
          };
        }
        start = Number(at);
      }
      return {
        total: ids.length,
        ids: ids.slice(start, start + limit),
        next_cursor:
          start + limit < ids.length
            ? `${kind}.${this.revision}.${start + limit}.${project}`
            : null,
      };
    };
    const ranked = page('r', only(this.order), q.get('cursor'), Number(q.get('limit') ?? 20));
    if ('status' in ranked) return ranked;
    const cands = page(
      'c',
      only(this.candidates),
      q.get('candidate_cursor'),
      Number(q.get('candidate_limit') ?? 20),
    );
    if ('status' in cands) return cands;
    return {
      status: 200,
      body: {
        revision: this.revision,
        project,
        ranked: {
          total: ranked.total,
          rows: ranked.ids.map((id) => this.row(id)),
          next_cursor: ranked.next_cursor,
        },
        candidates: {
          total: cands.total,
          rows: cands.ids.map((id) => ({
            id,
            project: this.epics.get(id)!.project,
            title: this.title(id),
            status: 'inbox',
            rank: null,
          })),
          next_cursor: cands.next_cursor,
        },
        next_to_start: this.next(only(this.order)),
      },
    };
  }

  write(route: Write['route'], body: Write['body']) {
    this.writes.push({ route, body });
    if (body.expected_revision !== this.revision) {
      return {
        status: 409,
        body: {
          error: {
            code: 'conflict',
            message: 'The roadmap changed since you read it; read it again and retry.',
            current: { revision: this.revision, order: this.order },
          },
        },
      };
    }
    if (route === 'promote' && !this.candidates.includes(body.epic_id)) {
      return {
        status: 400,
        body: {
          error: {
            code: 'validation',
            message: `${body.epic_id} can't be promoted: it is already on the roadmap.`,
            details: { field: 'epic_id' },
          },
        },
      };
    }
    const rest = this.order.filter((id) => id !== body.epic_id);
    if (body.before_id) rest.splice(rest.indexOf(body.before_id), 0, body.epic_id);
    else if (body.after_id) rest.splice(rest.indexOf(body.after_id) + 1, 0, body.epic_id);
    else rest.push(body.epic_id);
    const rank = rest.indexOf(body.epic_id) + 1;
    if (rest.join() === this.order.join()) {
      return {
        status: 200,
        body: {
          unchanged: true,
          epic_id: body.epic_id,
          rank,
          revision: this.revision,
          order: this.order,
        },
      };
    }
    const mutation_id = `mut_fixture_${this.n++}`;
    this.undo.set(mutation_id, {
      order: this.order,
      candidates: this.candidates,
      revision: this.revision + 1,
    });
    this.order = rest;
    this.candidates = this.candidates.filter((id) => id !== body.epic_id);
    this.revision += 1;
    return {
      status: 200,
      body: {
        mutation_id,
        epic_id: body.epic_id,
        rank,
        revision: this.revision,
        order: this.order,
      },
    };
  }

  undoMutation(id: string) {
    const m = this.undo.get(id);
    if (!m || m.revision !== this.revision) {
      return {
        status: 409,
        body: {
          error: { code: 'conflict', message: 'Too late to undo: the roadmap changed since.' },
        },
      };
    }
    this.order = m.order;
    this.candidates = m.candidates;
    this.revision += 1;
    this.undo.delete(id);
    this.undone.push(id);
    return { status: 200, body: { undone: true } };
  }

  /** Serve the page from this model; every other route stays the real server's. */
  async install(page: Page) {
    const send = (route: Route, r: { status: number; body: unknown }) =>
      route.fulfill({
        status: r.status,
        contentType: 'application/json',
        body: JSON.stringify(r.body),
      });
    await page.route(/\/api\/roadmap(\?.*)?$/, (route) =>
      send(route, this.read(new URL(route.request().url()))),
    );
    await page.route(/\/api\/roadmap\/(reorder|promote)$/, (route) => {
      const kind = route.request().url().endsWith('/reorder') ? 'reorder' : 'promote';
      return send(route, this.write(kind, route.request().postDataJSON() as Write['body']));
    });
    await page.route(/\/api\/mutations\/mut_fixture_[0-9]+\/undo$/, (route) => {
      const id = /mutations\/([^/]+)\/undo/.exec(route.request().url())![1]!;
      return send(route, this.undoMutation(id));
    });
    // The fixture's projects join the real ones, so the filter offers DKT and GF.
    await page.route(/\/api\/bootstrap$/, async (route) => {
      const res = await route.fetch();
      const boot = (await res.json()) as { projects: Record<string, unknown>[] };
      for (const key of ['DKT', 'GF']) {
        boot.projects.push({
          key,
          name: key === 'DKT' ? 'Docket' : 'Gameflow',
          short_name: key === 'DKT' ? 'Docket' : 'Gameflow',
          color: key === 'DKT' ? '#1971c2' : '#2f9e44',
          default_satisfied_when: 'done',
          version: 1,
          created_by: null,
          paused: this.pausedProjects.has(key),
        });
      }
      await route.fulfill({ response: res, json: boot });
    });
  }
}

// ---- Page helpers ----

const rowOf = (page: Page, id: string) => page.locator(`[data-roadmap-row="${id}"]`);
const candidateOf = (page: Page, id: string) => page.locator(`[data-roadmap-candidate="${id}"]`);
const live = (page: Page) => page.locator('[data-roadmap-live]');
const notice = (page: Page) => page.locator('[data-roadmap-notice]');
/** The newest toast's Undo (toasts stack, newest last). */
const toastUndo = (page: Page) =>
  page.locator('.toasts').getByRole('button', { name: 'Undo' }).last();

async function expectOrder(page: Page, ids: string[], ranks?: number[]) {
  await expect(page.locator('[data-roadmap-row]')).toHaveCount(ids.length);
  await expect
    .poll(() =>
      page
        .locator('[data-roadmap-row]')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-roadmap-row'))),
    )
    .toEqual(ids);
  if (ranks) {
    expect(
      await page
        .locator('[data-roadmap-row]')
        .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-rank')))),
    ).toEqual(ranks);
  }
}

async function open(page: Page, path = '/roadmap') {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeVisible();
  await expect(
    page
      .locator('[data-roadmap-lane="ranked"] [data-roadmap-row], [data-roadmap-empty="ranked"]')
      .first(),
  ).toBeVisible();
}

/** Focus a control without the mouse: Tab from the page start until it is focused. */
async function tabTo(page: Page, target: Locator) {
  await page.locator('body').focus();
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error('The control is not reachable with Tab');
}

/** A real mouse drag: the handle, a few moves, then the drop point (upper or lower half of a row, or the end slot). */
async function drag(
  page: Page,
  handle: Locator,
  to: Locator | 'end',
  side: 'before' | 'after' = 'after',
  during?: () => void,
) {
  const from = (await handle.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 4, from.y + from.height / 2 + 6, { steps: 3 });
  const target = to === 'end' ? page.locator('[data-roadmap-endslot]') : to;
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  const y = side === 'before' ? box.y + 3 : box.y + box.height - 3;
  await page.mouse.move(box.x + box.width / 2, y, { steps: 8 });
  during?.();
  await page.mouse.up();
}

const handleOf = (row: Locator) => row.locator('.rm-handle');
/** A ranked row's one compact Move menu button (DKT-323), and an entry of its open menu. */
const moveBtn = (page: Page, id: string) =>
  rowOf(page, id).getByRole('button', { name: `Move ${id}` });
const menuEntry = (page: Page, name: string) => page.getByRole('menuitem', { name });
/** Open a row's Move menu with the mouse and choose an entry. */
async function chooseMove(page: Page, id: string, entry: string) {
  await moveBtn(page, id).click();
  await menuEntry(page, entry).click();
}

/** Anything past the window's left or right edge, named, so a failure says what spilled. */
async function spill(page: Page) {
  return page.evaluate(() => {
    const w = window.innerWidth;
    const past = [...document.querySelectorAll('body *')]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.right > w + 0.5 || r.left < -0.5))
      .slice(0, 8)
      .map(
        ({ el, r }) =>
          `${el.tagName.toLowerCase()}.${el.className} → ${Math.round(r.left)}–${Math.round(r.right)}px`,
      );
    return { by: document.documentElement.scrollWidth - w, past };
  });
}

// ---- Frozen fixture journeys ----

test.describe('frozen fixture journeys', () => {
  let server: FixtureServer;
  test.beforeEach(async ({ page }) => {
    await unlock(page.context());
    await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
    server = new FixtureServer();
    await server.install(page);
  });

  test('frozen: read, filter and independent lanes', async ({ page }) => {
    // global-read
    await open(page, '/roadmap?project=all');
    await expectOrder(page, ['DKT-1', 'GF-1', 'DKT-2', 'GF-2'], [1, 2, 3, 4]);
    await expect(page.locator('[data-roadmap-candidate]')).toHaveCount(2);
    await expect(page.getByRole('heading', { level: 2, name: 'Committed · 4' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Candidates · 2' })).toBeVisible();
    await expect(rowOf(page, 'DKT-1')).toContainText('Planning · producer next');
    await expect(rowOf(page, 'DKT-1')).toContainText('0/3 tickets done');
    await expect(rowOf(page, 'GF-1')).toContainText('Build · ready · implementer next');
    await expect(rowOf(page, 'GF-1')).toContainText('Waits on: DKT-1 (until done)');
    await expect(rowOf(page, 'GF-1')).toContainText('2/6 tickets done');
    await expect(rowOf(page, 'DKT-2')).toContainText('Committed · Planning not started');
    await expect(rowOf(page, 'GF-2')).toContainText('Paused · status pinned by you');
    await expect(page.locator('[data-roadmap-next]')).toHaveText(
      'Next to startDKT-1 · global position 1 · needs a producer',
    );
    // filtered-read: DKT then GF, global ranks kept, candidates filtered on their own.
    await page.getByLabel('Project', { exact: true }).selectOption('DKT');
    await expectOrder(page, ['DKT-1', 'DKT-2'], [1, 3]);
    await expect(page.locator('[data-roadmap-candidate]')).toHaveText([/DKT-3/]);
    await expect(page.getByText('Showing DKT only · positions stay global')).toBeVisible();
    await page.getByLabel('Project', { exact: true }).selectOption('GF');
    await expectOrder(page, ['GF-1', 'GF-2'], [2, 4]);
    await expect(page.locator('[data-roadmap-candidate]')).toHaveText([/GF-3/]);
    // independent-lanes: one row per page, each list pages alone, focus stays on the pager.
    await open(page, '/roadmap?project=all&per_page=1');
    await expectOrder(page, ['DKT-1'], [1]);
    const nextRanked = page.getByRole('button', { name: 'Next committed page' });
    await nextRanked.focus();
    await page.keyboard.press('Enter');
    await expectOrder(page, ['GF-1'], [2]);
    await expect(nextRanked).toBeFocused();
    await expect(page.locator('[data-roadmap-candidate]')).toHaveText([/GF-3/]);
    await page.getByRole('button', { name: 'Next candidates page' }).click();
    await expect(page.locator('[data-roadmap-candidate]')).toHaveText([/DKT-3/]);
    await expectOrder(page, ['GF-1'], [2]);
    await expect(page.getByRole('navigation', { name: 'Committed pages' })).toContainText(
      '2–2 of 4',
    );
    await expect(page.getByRole('navigation', { name: 'Candidates pages' })).toContainText(
      '2–2 of 2',
    );
    await page.getByRole('button', { name: 'Previous committed page' }).click();
    await expectOrder(page, ['DKT-1'], [1]);
    await expect(page.locator('[data-roadmap-candidate]')).toHaveText([/DKT-3/]);
  });

  test('frozen: pointer reorder, promote to a slot and to the end, Undo', async ({ page }) => {
    await open(page);
    // pointer-reorder: DKT-1's handle onto the lower half of GF-1.
    await drag(page, handleOf(rowOf(page, 'DKT-1')), rowOf(page, 'GF-1'), 'after');
    await expectOrder(page, ['GF-1', 'DKT-1', 'DKT-2', 'GF-2'], [1, 2, 3, 4]);
    expect(server.writes.at(-1)).toEqual({
      route: 'reorder',
      body: { expected_revision: 1, epic_id: 'DKT-1', after_id: 'GF-1' },
    });
    await expect(live(page)).toHaveText('DKT-1 moved to global position 2.');
    await expect(rowOf(page, 'DKT-1')).toBeFocused();
    // undo-pointer: the toast's Undo restores the order and the announcement follows.
    await toastUndo(page).click();
    await expectOrder(page, ['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(server.undone).toEqual(['mut_fixture_1']);
    await expect(live(page)).toHaveText('Undone. DKT-1 is back at global position 1.');
    await expect(rowOf(page, 'DKT-1')).toBeFocused();
    // pointer-promote-slot: GF-3 onto the upper half of DKT-2.
    await drag(page, handleOf(candidateOf(page, 'GF-3')), rowOf(page, 'DKT-2'), 'before');
    await expectOrder(page, ['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2'], [1, 2, 3, 4, 5]);
    expect(server.writes.at(-1)).toEqual({
      route: 'promote',
      body: { expected_revision: 3, epic_id: 'GF-3', before_id: 'DKT-2' },
    });
    await expect(live(page)).toHaveText('GF-3 added to the roadmap at global position 3.');
    await expect(rowOf(page, 'GF-3')).toBeFocused();
    await expect(rowOf(page, 'GF-3')).toContainText('Committed · Planning not started');
    await expect(toastUndo(page)).toBeVisible();
    // pointer-promote-append: DKT-3 onto the end slot sends no anchor.
    await drag(page, handleOf(candidateOf(page, 'DKT-3')), 'end');
    await expectOrder(page, ['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2', 'DKT-3']);
    expect(server.writes.at(-1)).toEqual({
      route: 'promote',
      body: { expected_revision: 4, epic_id: 'DKT-3' },
    });
    await expect(live(page)).toHaveText('DKT-3 added to the roadmap at global position 6.');
    await expect(page.locator('[data-roadmap-empty="candidates"]')).toHaveText(
      'No Inbox epics to add.',
    );
  });

  test('frozen: pointer conflict and same-place drop', async ({ page }) => {
    await open(page);
    // conflict-pointer: another owner advances the revision while the drag is in the air.
    await drag(page, handleOf(rowOf(page, 'DKT-1')), rowOf(page, 'GF-1'), 'after', () =>
      server.advance(),
    );
    await expect(notice(page)).toHaveText(
      'The order changed. Review the current list and try again.',
    );
    expect(server.writes).toHaveLength(1);
    await expectOrder(page, ['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    await expect(rowOf(page, 'DKT-1')).toBeFocused();
    await expect(page.locator('.toasts').getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await expectAxeClean(page, 'Roadmap, after a refused move');
    // Retry from the current revision.
    await drag(page, handleOf(rowOf(page, 'DKT-1')), rowOf(page, 'GF-1'), 'after');
    await expectOrder(page, ['GF-1', 'DKT-1', 'DKT-2', 'GF-2']);
    expect(server.writes.at(-1)!.body.expected_revision).toBe(2);
    // same-place-noop: GF-1 dropped just before DKT-1, where it already is.
    await drag(page, handleOf(rowOf(page, 'GF-1')), rowOf(page, 'DKT-1'), 'before');
    await expect(live(page)).toHaveText('GF-1 is already at global position 1. Nothing changed.');
    expect(server.revision).toBe(3);
    const newest = page.locator('.toasts .toast').last();
    await expect(newest).toHaveText('GF-1 is already at global position 1. Nothing changed.');
    await expect(newest.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  });

  test('frozen: keyboard earlier, later, filtered anchor and destination', async ({ page }) => {
    await open(page);
    // keyboard-earlier-later (DKT-323): Tab to DKT-2's Move menu, Enter, Down to Move up, Enter;
    // focus stays on the row's Move button.
    const move2 = moveBtn(page, 'DKT-2');
    await tabTo(page, move2);
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Move DKT-2' });
    await expect(menu.getByRole('menuitem')).toHaveText([
      'Move to top',
      'Move up',
      'Move down',
      'Move to position…',
    ]);
    await expect(menuEntry(page, 'Move to top')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menuEntry(page, 'Move up')).toBeFocused();
    await page.keyboard.press('Enter');
    await expectOrder(page, ['DKT-1', 'DKT-2', 'GF-1', 'GF-2']);
    expect(server.writes.at(-1)!.body).toEqual({
      expected_revision: 1,
      epic_id: 'DKT-2',
      before_id: 'GF-1',
    });
    await expect(live(page)).toHaveText('DKT-2 moved to global position 2.');
    await expect(menu).toBeHidden();
    await expect(move2).toBeFocused();
    // Alt+Down on the focused row: one place later, the same route, focus kept.
    await page.keyboard.press('Alt+ArrowDown');
    await expectOrder(page, ['DKT-1', 'GF-1', 'DKT-2', 'GF-2']);
    expect(server.writes.at(-1)!.body).toEqual({
      expected_revision: 2,
      epic_id: 'DKT-2',
      after_id: 'GF-1',
    });
    await expect(live(page)).toHaveText('DKT-2 moved to global position 3.');
    await expect(move2).toBeFocused();
    // filtered-move-global-anchor: under DKT, Alt+Up on rank 3 moves it before rank 1 (DKT-1
    // named, GF-1 untouched).
    await open(page, '/roadmap?project=DKT');
    await expectOrder(page, ['DKT-1', 'DKT-2'], [1, 3]);
    const e2 = moveBtn(page, 'DKT-2');
    await tabTo(page, e2);
    await page.keyboard.press('Alt+ArrowUp');
    await expectOrder(page, ['DKT-2', 'DKT-1'], [1, 2]);
    expect(server.writes.at(-1)!.body).toEqual({
      expected_revision: 3,
      epic_id: 'DKT-2',
      before_id: 'DKT-1',
    });
    expect(server.order).toEqual(['DKT-2', 'DKT-1', 'GF-1', 'GF-2']);
    await expect(live(page)).toHaveText('DKT-2 moved to global position 1.');
    // disabled-explanation: first now, so Alt+Up says why in the live region and writes nothing,
    // and the menu's Move up explains itself in text.
    await expect(e2).toBeFocused();
    await page.keyboard.press('Alt+ArrowUp');
    await expect(live(page)).toHaveText(
      'DKT-2 is first in this view. Use Move to position… to place it among other projects.',
    );
    expect(server.writes).toHaveLength(3);
    await page.keyboard.press('Enter');
    const up = menuEntry(page, 'Move up');
    await expect(up).toHaveAttribute('aria-disabled', 'true');
    await expect(up).toHaveAccessibleDescription(
      'DKT-2 is first in this view. Use Move to position… to place it among other projects.',
    );
    await page.keyboard.press('Escape');
    await expect(e2).toBeFocused();
    // keyboard-destination: DKT-1 to hidden GF-1's place, through Move to position…, by keyboard
    // (Up on the closed menu button opens it on its last entry).
    const moveTo = moveBtn(page, 'DKT-1');
    await tabTo(page, moveTo);
    await page.keyboard.press('ArrowUp');
    await expect(menuEntry(page, 'Move to position…')).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Move DKT-1' });
    await expect(dialog).toBeVisible();
    const select = dialog.getByLabel('Global position (all projects)');
    await expect(select).toBeFocused();
    await expect(select.locator('option')).toHaveCount(5);
    await select.selectOption('GF-1');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Move here' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    expect(server.writes.at(-1)!.body).toEqual({
      expected_revision: 4,
      epic_id: 'DKT-1',
      after_id: 'GF-1',
    });
    expect(server.order).toEqual(['DKT-2', 'GF-1', 'DKT-1', 'GF-2']);
    await expectOrder(page, ['DKT-2', 'DKT-1'], [1, 3]);
    await expect(live(page)).toHaveText('DKT-1 moved to global position 3.');
    await expect(moveTo).toBeFocused();
    // Move to top under DKT: before the global first epic (DKT-2), then Undo back to 3.
    await page.keyboard.press('Enter');
    await expect(menuEntry(page, 'Move to top')).toBeFocused();
    await page.keyboard.press('Enter');
    await expectOrder(page, ['DKT-1', 'DKT-2'], [1, 2]);
    expect(server.writes.at(-1)!.body).toEqual({
      expected_revision: 5,
      epic_id: 'DKT-1',
      before_id: 'DKT-2',
    });
    await expect(live(page)).toHaveText('DKT-1 moved to global position 1.');
    await expect(moveTo).toBeFocused();
    await toastUndo(page).click();
    await expectOrder(page, ['DKT-2', 'DKT-1'], [1, 3]);
    await expect(live(page)).toHaveText('Undone. DKT-1 is back at global position 3.');
    await expect(moveTo).toBeFocused();
  });

  test('frozen: keyboard promote, conflict retry and already-ranked refusal', async ({ page }) => {
    await open(page);
    // keyboard-promote: Add to roadmap… on GF-3, at DKT-2's place.
    const add = candidateOf(page, 'GF-3').getByRole('button', { name: 'Add to roadmap…' });
    await tabTo(page, add);
    await page.keyboard.press('Enter');
    let dialog = page.getByRole('dialog', { name: 'Add GF-3 to the roadmap' });
    let select = dialog.getByLabel('Global position (all projects)');
    await expect(select.locator('option', { hasText: '5 · the end of the roadmap' })).toHaveCount(
      1,
    );
    await select.selectOption('DKT-2');
    // conflict-keyboard: another owner writes before submit; the choice and dialog stay.
    server.advance();
    await dialog.getByRole('button', { name: 'Add here' }).press('Enter');
    await expect(dialog.locator('[data-roadmap-picker-notice]')).toHaveText(
      'The order changed. Review the current list and try again.',
    );
    await expect(select).toHaveValue('DKT-2');
    expect(server.writes).toHaveLength(1);
    await expectAxeClean(page, 'Roadmap picker after a refused move');
    await dialog.getByRole('button', { name: 'Add here' }).press('Enter');
    await expect(dialog).toBeHidden();
    expect(server.writes.at(-1)!.body).toEqual({
      expected_revision: 2,
      epic_id: 'GF-3',
      before_id: 'DKT-2',
    });
    await expectOrder(page, ['DKT-1', 'GF-1', 'GF-3', 'DKT-2', 'GF-2']);
    await expect(live(page)).toHaveText('GF-3 added to the roadmap at global position 3.');
    await expect(moveBtn(page, 'GF-3')).toBeFocused();
    // already-ranked-refusal: DKT-3 gets ranked elsewhere while this list still offers it.
    await candidateOf(page, 'DKT-3').getByRole('button', { name: 'Add to roadmap…' }).click();
    dialog = page.getByRole('dialog', { name: 'Add DKT-3 to the roadmap' });
    select = dialog.getByLabel('Global position (all projects)');
    await expect(select.locator('option', { hasText: 'the end of the roadmap' })).toHaveCount(1);
    await select.selectOption('__end');
    server.candidates = [];
    server.order = [...server.order, 'DKT-3'];
    await dialog.getByRole('button', { name: 'Add here' }).click();
    await expect(dialog.locator('[data-roadmap-picker-notice]')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(notice(page)).toHaveText(
      "DKT-3 can't be promoted: it is already on the roadmap. The current order is shown.",
    );
    await expect(page.locator('[data-roadmap-empty="candidates"]')).toBeVisible();
    expect(server.order.filter((id) => id === 'DKT-3')).toHaveLength(1);
  });

  test('frozen: unknown row, empty, none and paused', async ({ page }) => {
    // unknown-row: GF-1's workflow state is unavailable; it says so and stays usable.
    server.unknown.add('GF-1');
    await open(page);
    await expect(rowOf(page, 'GF-1')).toContainText('Workflow state unknown');
    await expect(rowOf(page, 'GF-1')).not.toContainText('Build');
    await moveBtn(page, 'GF-1').click();
    await expect(menuEntry(page, 'Move down')).not.toHaveAttribute('aria-disabled');
    await page.keyboard.press('Escape');
    // disabled-explanation: the first and last rows' menu entries say why in text.
    await moveBtn(page, 'DKT-1').click();
    await expect(menuEntry(page, 'Move up')).toHaveAccessibleDescription(
      'DKT-1 is first in this view. Use Move to position… to place it among other projects.',
    );
    await expect(menuEntry(page, 'Move to top')).toHaveAccessibleDescription(
      'DKT-1 is already at global position 1.',
    );
    await page.keyboard.press('Escape');
    await moveBtn(page, 'GF-2').click();
    await expect(menuEntry(page, 'Move down')).toHaveAccessibleDescription(
      'GF-2 is last in this view. Use Move to position… to place it among other projects.',
    );
    await page.keyboard.press('Escape');
    expect(server.writes).toEqual([]);
    // already-produced-none: DKT-1 has a recorded producer, the next eligible one is a ticket-run producer → none.
    server.unknown.clear();
    server.producers.set('DKT-1', { state: 'recorded', label: 'dkt-1-producer' });
    server.producers.set('DKT-2', { state: 'ticket_run', label: 'dkt-2-worker' });
    await open(page);
    await expect(rowOf(page, 'DKT-1')).toContainText('Producer: dkt-1-producer');
    await expect(rowOf(page, 'DKT-2')).toContainText('Producer: dkt-2-worker (on a ticket run)');
    // all-ineligible: GF-1 blocked, GF-2 paused, DKT-1 and DKT-2 already produced → none, no alarm.
    await expect(page.locator('[data-roadmap-next]')).toHaveText(
      'Next to startNone. No committed epic needs a producer.',
    );
    await expect(page.locator('.roadmap .badge, .roadmap [role="alert"]')).toHaveCount(0);
    // empty-none-paused: no ranked rows, no candidates, GF paused.
    server.order = [];
    server.candidates = [];
    server.pausedProjects.add('GF');
    await open(page);
    await expect(page.locator('[data-roadmap-empty="ranked"]')).toHaveText(
      'No committed epics yet.',
    );
    await expect(page.locator('[data-roadmap-empty="candidates"]')).toHaveText(
      'No Inbox epics to add.',
    );
    await expect(page.locator('[data-roadmap-next]')).toHaveText(
      'Next to startNone. No committed epic needs a producer.',
    );
    await expect(page.locator('[data-roadmap-paused="GF"]')).toHaveText(
      'Gameflow (GF) is paused: agents don’t start its work. You can still change its epics’ positions.',
    );
    await expectAxeClean(page, 'Roadmap, empty with a paused project');
  });

  test('frozen: stale and cross-filter cursors refetch', async ({ page }) => {
    await open(page, '/roadmap?per_page=1');
    await page.getByRole('button', { name: 'Next committed page' }).click();
    await expectOrder(page, ['GF-1'], [2]);
    const stale: string[] = [];
    page.on('response', (r) => {
      if (/\/api\/roadmap\?/.test(r.url()) && r.status() === 409) stale.push(r.url());
    });
    // stale-cursor: another owner reorders; the next page's cursor (cut at the old revision) is
    // refused and the lane walks to the same position in the current order.
    server.advance(['GF-2', 'DKT-1', 'GF-1', 'DKT-2']);
    await page.getByRole('button', { name: 'Next committed page' }).click();
    await expect.poll(() => stale.length).toBeGreaterThan(0);
    await expect(page.getByText(/The order changed while you were paging/)).toBeVisible();
    await expectOrder(page, ['GF-1'], [3]);
    // filter-cursor: switching the filter starts both lists again; no cursor crosses filters.
    const crossed: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (
        u.pathname === '/api/roadmap' &&
        u.searchParams.get('project') === 'DKT' &&
        /cursor/.test(u.search)
      )
        crossed.push(u.search);
    });
    await page.getByLabel('Project', { exact: true }).selectOption('DKT');
    await expectOrder(page, ['DKT-1'], [2]);
    expect(crossed).toEqual([]);
  });

  test('frozen: axe light and dark, wide and narrow, every state', async ({ page }) => {
    // axe-themes and narrow-stack (DKT-323): 1440×900, 700 and 375 wide, light and dark (each
    // expectAxeClean runs both), with the Move menu closed and open; metadata stacks, the one
    // Move control keeps its name, its menu opens inside the window, nothing spills sideways.
    for (const width of [1440, 700, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page);
      expect(await spill(page), `sideways spill at ${width}px`).toEqual({ by: 0, past: [] });
      await expect(moveBtn(page, 'GF-1')).toBeVisible();
      await expect(rowOf(page, 'GF-1').getByRole('button')).toHaveCount(1);
      const actions = (await rowOf(page, 'GF-1').locator('.rm-actions').boundingBox())!;
      const main = (await rowOf(page, 'GF-1').locator('.rm-main').boundingBox())!;
      if (width <= 700)
        expect(actions.y, 'controls stack under the facts').toBeGreaterThanOrEqual(
          main.y + main.height - 1,
        );
      await expectAxeClean(page, `Roadmap at ${width}px`);
      // The menu opens by keyboard inside the window, and a move from it still works.
      const move = moveBtn(page, 'DKT-1');
      await tabTo(page, move);
      await page.keyboard.press('Enter');
      const menu = page.getByRole('menu', { name: 'Move DKT-1' });
      await expect(menu).toBeInViewport({ ratio: 1 });
      expect(await spill(page), `sideways spill at ${width}px, menu open`).toEqual({
        by: 0,
        past: [],
      });
      await expectAxeClean(page, `Roadmap at ${width}px, Move menu open`);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await expect(menuEntry(page, 'Move down')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(live(page)).toHaveText('DKT-1 moved to global position 2.');
      await expect(move).toBeFocused();
      await toastUndo(page).click();
      await expect(live(page)).toHaveText('Undone. DKT-1 is back at global position 1.');
      await expect(move).toBeFocused();
      // The destination picker from the menu.
      await chooseMove(page, 'DKT-1', 'Move to position…');
      await expect(page.getByRole('dialog', { name: 'Move DKT-1' })).toBeVisible();
      await expectAxeClean(page, `Roadmap destination picker at ${width}px`);
      await page.keyboard.press('Escape');
      await expect(move).toBeFocused();
    }
  });
});

// ---- The real server: owner routes, conflicts, Undo and owner-only ----

async function realJourney(page: Page, agent: McpAgent) {
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  // An agent shapes two committed epics and one Inbox epic (agents can create, never rank).
  const create = async (title: string, status: 'planning' | 'inbox') => {
    const r = await agent.call('create_item', { project: 'RCP', type: 'Epic', title, status });
    expect(r.isError, r.text).toBe(false);
    return (r.structured.item as { id: string }).id;
  };
  const a = await create('Roadmap journey: first committed epic', 'planning');
  const b = await create('Roadmap journey: second committed epic', 'planning');
  const c = await create('Roadmap journey: an Inbox candidate', 'inbox');
  const tools = await agent.listTools();
  expect(
    tools.filter((t) => /rank|roadmap|reorder|promote/.test(t)),
    'no MCP tool writes the order',
  ).toEqual([]);

  const api = page.context().request;
  // DKT-326: the context's request pool can reuse a keep-alive socket just as the server
  // closes it ("socket hang up"); a GET is safe to send once more (DKT-755).
  const get = (url: string) =>
    api
      .get(url)
      .catch((error) =>
        /ECONNRESET|socket hang up/.test(String(error)) ? api.get(url) : Promise.reject(error),
      );
  const read = async () => {
    const r = await get('/api/roadmap?project=all&limit=100&candidate_limit=100');
    expect(r.status()).toBe(200);
    return (await r.json()) as {
      revision: number;
      ranked: { rows: { id: string }[] };
      candidates: { rows: { id: string }[] };
    };
  };
  const ids = async () => (await read()).ranked.rows.map((r) => r.id);
  const before = await ids();
  expect(before.slice(-2)).toEqual([a, b]);

  // owner-only: an agent bearer and a foreign Origin are refused and change nothing.
  const boot = await get('/api/bootstrap');
  const csrfName = boot.headers()['x-docket-csrf-cookie'] ?? 'docket_csrf';
  const csrf = (await page.context().cookies()).find((k) => k.name === csrfName)?.value ?? '';
  const rev = (await read()).revision;
  const asAgent = await api.post('/api/roadmap/reorder', {
    data: { expected_revision: rev, epic_id: b, before_id: a },
    headers: { authorization: `Bearer ${agentToken()}`, origin: baseURL },
  });
  expect([401, 403], await asAgent.text()).toContain(asAgent.status());
  const foreign = await api.post('/api/roadmap/reorder', {
    data: { expected_revision: rev, epic_id: b, before_id: a },
    headers: { 'x-docket-csrf': csrf, origin: 'http://evil.example' },
  });
  expect([401, 403], await foreign.text()).toContain(foreign.status());
  expect(await ids()).toEqual(before);
  expect((await read()).revision).toBe(rev);

  // Keyboard, Move menu (DKT-323): B up on the real route, announced, focused, then Undo. The live
  // stream is held back for this page, so another owner's write below lands unseen, as in a real race.
  await page.route(/\/api\/stream/, (route) => route.abort());
  await page.goto('/roadmap');
  const rowB = rowOf(page, b);
  await expect(rowB).toBeVisible();
  await expect(rowB.getByRole('button')).toHaveCount(1);
  const moveB = moveBtn(page, b);
  await tabTo(page, moveB);
  await page.keyboard.press('Enter');
  await expect(menuEntry(page, 'Move to top')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menuEntry(page, 'Move up')).toBeFocused();
  await page.keyboard.press('Enter');
  const rankA = before.indexOf(a) + 1;
  await expect(live(page)).toHaveText(`${b} moved to global position ${rankA}.`);
  await expect(moveB).toBeFocused();
  expect((await ids()).slice(-2)).toEqual([b, a]);
  await toastUndo(page).click();
  await expect(live(page)).toHaveText(`Undone. ${b} is back at global position ${rankA + 1}.`);
  expect((await ids()).slice(-2)).toEqual([a, b]);
  await expect(moveB).toBeFocused();
  // Keyboard, Alt+Up on the focused row: the same move, focus kept; Undo by keyboard.
  await page.keyboard.press('Alt+ArrowUp');
  await expect(live(page)).toHaveText(`${b} moved to global position ${rankA}.`);
  await expect(moveB).toBeFocused();
  expect((await ids()).slice(-2)).toEqual([b, a]);
  await toastUndo(page).focus();
  await page.keyboard.press('Enter');
  await expect(live(page)).toHaveText(`Undone. ${b} is back at global position ${rankA + 1}.`);
  expect((await ids()).slice(-2)).toEqual([a, b]);
  await expect(moveB).toBeFocused();
  // Alt+Down from A's ID link moves A after B; focus stays on the link; Undo.
  const linkA = rowOf(page, a).getByRole('link', { name: a });
  await linkA.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(live(page)).toHaveText(`${a} moved to global position ${rankA + 1}.`);
  await expect(linkA).toBeFocused();
  expect((await ids()).slice(-2)).toEqual([b, a]);
  await toastUndo(page).click();
  await expect(live(page)).toHaveText(`Undone. ${a} is back at global position ${rankA}.`);
  expect((await ids()).slice(-2)).toEqual([a, b]);
  await expect(linkA).toBeFocused();

  // Pointer: drag B's handle onto A's upper half; the row keeps focus; Undo.
  await drag(page, handleOf(rowB), rowOf(page, a), 'before');
  await expect(live(page)).toHaveText(`${b} moved to global position ${rankA}.`);
  await expect(rowB).toBeFocused();
  expect((await ids()).slice(-2)).toEqual([b, a]);
  await toastUndo(page).click();
  await expect(live(page)).toHaveText(`Undone. ${b} is back at global position ${rankA + 1}.`);
  expect((await ids()).slice(-2)).toEqual([a, b]);
  await expect(rowB).toBeFocused();

  // Pointer: promote the Inbox candidate into A's slot; it stays Inbox.
  await expect(candidateOf(page, c)).toBeVisible();
  const addC = candidateOf(page, c).getByRole('button', { name: 'Add to roadmap…' });
  await drag(page, handleOf(candidateOf(page, c)), rowOf(page, a), 'before');
  await expect(live(page)).toHaveText(`${c} added to the roadmap at global position ${rankA}.`);
  expect((await ids()).slice(-3)).toEqual([c, a, b]);
  // undo-promote-focus, pointer: Undo puts it back in the candidates, says so and focuses its Add.
  await toastUndo(page).click();
  await expect(live(page)).toHaveText(`Undone. ${c} is back in the candidates.`);
  await expect(addC).toBeFocused();
  expect((await ids()).slice(-2)).toEqual([a, b]);
  // The same by keyboard: Enter on the focused Add, A's place, Add here; then Undo by keyboard.
  await page.keyboard.press('Enter');
  const addDialog = page.getByRole('dialog', { name: `Add ${c} to the roadmap` });
  const addSelect = addDialog.getByLabel('Global position (all projects)');
  await expect(addSelect).toBeFocused();
  await expect(addSelect.locator(`option[value="${a}"]`)).toHaveCount(1);
  await addSelect.selectOption(a);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(addDialog.getByRole('button', { name: 'Add here' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(addDialog).toBeHidden();
  await expect(live(page)).toHaveText(`${c} added to the roadmap at global position ${rankA}.`);
  await expect(moveBtn(page, c)).toBeFocused();
  await toastUndo(page).focus();
  await page.keyboard.press('Enter');
  await expect(live(page)).toHaveText(`Undone. ${c} is back in the candidates.`);
  await expect(addC).toBeFocused();
  expect((await ids()).slice(-2)).toEqual([a, b]);
  // Promote it again by pointer for the rest of the journey.
  await drag(page, handleOf(candidateOf(page, c)), rowOf(page, a), 'before');
  await expect(live(page)).toHaveText(`${c} added to the roadmap at global position ${rankA}.`);
  expect((await ids()).slice(-3)).toEqual([c, a, b]);
  const item = await get(`/api/items/${c}`);
  expect(((await item.json()) as { item: { status: string } }).item.status).toBe('inbox');
  const promotedHeadline = rowOf(page, c).locator('[data-epic-headline][data-size="row"]');
  await expect(promotedHeadline.locator('.epic-headline-verdict')).toHaveText('Not started');
  await expect(promotedHeadline.locator('[data-epic-sentence]')).toHaveText(
    'This is only an idea so far.',
  );

  // stale-refusal: another owner tab moves A first; the page's next move is refused, then retried.
  const r2 = await read();
  const other = await api.post('/api/roadmap/reorder', {
    data: { expected_revision: r2.revision, epic_id: a, before_id: c },
    headers: { 'x-docket-csrf': csrf, origin: baseURL },
  });
  expect(other.status(), await other.text()).toBe(200);
  await chooseMove(page, c, 'Move down');
  await expect(notice(page)).toHaveText(
    'The order changed. Review the current list and try again.',
  );
  await expect(moveBtn(page, c)).toBeFocused();
  expect((await ids()).slice(-3)).toEqual([a, c, b]);
  await chooseMove(page, c, 'Move down');
  await expect(live(page)).toHaveText(`${c} moved to global position ${rankA + 2}.`);
  expect((await ids()).slice(-3)).toEqual([a, b, c]);

  // undo-after-conflict-retry: the picker opens with C last; another owner moves C before B; the
  // first submit is refused, the retry takes A's place, and Undo names (and shows) the rank C had
  // after the other owner's move, not the one the picker opened with.
  const moveC = moveBtn(page, c);
  await tabTo(page, moveC);
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await expect(menuEntry(page, 'Move to position…')).toBeFocused();
  await page.keyboard.press('Enter');
  const moveDialog = page.getByRole('dialog', { name: `Move ${c}` });
  await expect(moveDialog).toContainText(`now at global position ${rankA + 2}`);
  const moveSelect = moveDialog.getByLabel('Global position (all projects)');
  await expect(moveSelect.locator(`option[value="${a}"]`)).toHaveCount(1);
  await moveSelect.selectOption(a);
  const r3 = await read();
  const race = await api.post('/api/roadmap/reorder', {
    data: { expected_revision: r3.revision, epic_id: c, before_id: b },
    headers: { 'x-docket-csrf': csrf, origin: baseURL },
  });
  expect(race.status(), await race.text()).toBe(200);
  expect((await ids()).slice(-3)).toEqual([a, c, b]);
  const moveHere = moveDialog.getByRole('button', { name: 'Move here' });
  await moveHere.focus();
  await page.keyboard.press('Enter');
  await expect(moveDialog.locator('[data-roadmap-picker-notice]')).toHaveText(
    'The order changed. Review the current list and try again.',
  );
  await expect(moveDialog).toContainText(`now at global position ${rankA + 1}`);
  await expect(moveSelect).toHaveValue(a);
  // The retry needs Move here usable again: it stays disabled until the refused move's
  // re-read lands (DKT-755), so a press before that does nothing.
  await expect(moveHere).not.toHaveAttribute('aria-disabled', 'true');
  await moveHere.focus();
  await page.keyboard.press('Enter');
  await expect(moveDialog).toBeHidden();
  await expect(live(page)).toHaveText(`${c} moved to global position ${rankA}.`);
  expect((await ids()).slice(-3)).toEqual([c, a, b]);
  await toastUndo(page).click();
  await expect(live(page)).toHaveText(`Undone. ${c} is back at global position ${rankA + 1}.`);
  expect((await ids()).slice(-3)).toEqual([a, c, b]);
  await expect(rowOf(page, c)).toHaveAttribute('data-rank', String(rankA + 1));
  await expect(moveC).toBeFocused();
  await expectAxeClean(page, 'Roadmap on the real server');
}

test('real server: owner gestures, conflict, Undo and owner-only refusals', async ({
  page,
  agent,
}) => {
  await realJourney(page, agent);
});

test('real server: owner gestures, conflict, Undo and owner-only refusals @protected', async ({
  page,
  agent,
}) => {
  await realJourney(page, agent);
});

// scale-conflict-undo on the real server: rank 1001, past the 100 rows the picker loads. Another
// owner moves it to 1000, the owner's move to 1 is refused and retried, then Undo: the page names,
// shows and focuses the rank the server restores, never the one the dialog opened with.
test('real server: rank 1001 conflict, retry and Undo follow the restored rank @protected', async ({
  page,
  agent,
}) => {
  test.setTimeout(600_000);
  await unlock(page.context());
  await page.context().addInitScript(() => localStorage.setItem('docket.notifications', 'off'));
  const api = page.context().request;
  /** The whole global order, 100 rows a page. */
  const order = async () => {
    const ids: string[] = [];
    let cursor = '';
    for (;;) {
      const r = await api.get(
        `/api/roadmap?project=all&limit=100&candidate_limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(r.status(), await r.text()).toBe(200);
      const body = (await r.json()) as {
        ranked: { rows: { id: string }[]; next_cursor: string | null };
      };
      ids.push(...body.ranked.rows.map((row) => row.id));
      if (!body.ranked.next_cursor) return ids;
      cursor = body.ranked.next_cursor;
    }
  };
  // Committed epics an agent creates until the order holds 1,003 (agents create, never rank).
  const started = Date.now();
  const have = (await order()).length;
  for (let i = have; i < 1003; i += 20) {
    const batch = Array.from({ length: Math.min(20, 1003 - i) }, (_, k) =>
      agent.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: `Roadmap scale epic ${i + k + 1}`,
        status: 'planning',
      }),
    );
    for (const r of await Promise.all(batch)) expect(r.isError, r.text).toBe(false);
  }
  const before = await order();
  expect(before.length).toBeGreaterThanOrEqual(1003);
  console.log(`rank-1001 setup: ${before.length - have} epics in ${Date.now() - started} ms`);
  const target = before[1000]!;
  const boot = await api.get('/api/bootstrap');
  const csrfName = boot.headers()['x-docket-csrf-cookie'] ?? 'docket_csrf';
  const csrf = (await page.context().cookies()).find((k) => k.name === csrfName)?.value ?? '';

  // The live stream is held back, so the other owner's write lands unseen, as in a real race.
  await page.route(/\/api\/stream/, (route) => route.abort());
  await open(page, '/roadmap?per_page=100');
  const next = page.getByRole('button', { name: 'Next committed page' });
  for (let p = 1; p <= 10; p++) {
    await next.click();
    await expect(page.locator('[data-roadmap-row]').first()).toHaveAttribute(
      'data-rank',
      String(p * 100 + 1),
    );
  }
  await expect(rowOf(page, target)).toHaveAttribute('data-rank', '1001');
  const moveTarget = moveBtn(page, target);
  await moveTarget.focus();
  await page.keyboard.press('ArrowUp');
  await expect(menuEntry(page, 'Move to position…')).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: `Move ${target}` });
  await expect(dialog).toContainText('now at global position 1001');
  const select = dialog.getByLabel('Global position (all projects)');
  await expect(select.locator(`option[value="${before[0]}"]`)).toHaveCount(1);
  await expect(select.locator(`option[value="${target}"]`)).toHaveCount(0);
  await select.selectOption(before[0]!);

  // Another owner moves it from 1001 to 1000.
  const rev = (
    (await (await api.get('/api/roadmap?project=all&limit=1&candidate_limit=1')).json()) as {
      revision: number;
    }
  ).revision;
  const race = await api.post('/api/roadmap/reorder', {
    data: { expected_revision: rev, epic_id: target, before_id: before[999] },
    headers: { 'x-docket-csrf': csrf, origin: baseURL },
  });
  expect(race.status(), await race.text()).toBe(200);

  const moveHere = dialog.getByRole('button', { name: 'Move here' });
  await moveHere.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.locator('[data-roadmap-picker-notice]')).toHaveText(
    'The order changed. Review the current list and try again.',
  );
  await expect(dialog).toContainText('now at global position 1000');
  await expect(select).toHaveValue(before[0]!);
  // The page re-reads the order (walking back to rank 1001's page) before Move here is offered again.
  await expect(moveHere).not.toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
  await moveHere.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(live(page)).toHaveText(`${target} moved to global position 1.`);
  // Undo while its toast is up (6 s); the server's order is checked after.
  await toastUndo(page).click();
  await expect(live(page)).toHaveText(`Undone. ${target} is back at global position 1000.`);
  expect((await order()).indexOf(target)).toBe(999);
  // The page that shows rank 1000, and focus back on its Move button, not the page body. Reaching
  // that page walks 900 rows of cursors after the write, so these allow for it.
  const settled = { timeout: 30_000 };
  await expect(rowOf(page, target)).toHaveAttribute('data-rank', '1000', settled);
  await expect(page.locator('[data-roadmap-row]').first()).toHaveAttribute(
    'data-rank',
    '901',
    settled,
  );
  await expect(moveBtn(page, target)).toBeFocused(settled);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
});
