/**
 * Search, filters and the change feed (BUILD_SPEC §5.11, §13): the `search` service.
 *
 * US1 (T075) implements `whoami`, `list_projects`, `search_items` (the
 * agent filters, `fields`, cursor pagination) and `get_changes`; and
 * the owner's command palette is US2's (T084): items (archived and
 * imported ones too, by Jira key), labels and views.
 *
 * Sort orders (MCP_SPEC §5.2): `ready_to_start` by priority, then by how
 * many items each would unblock (most first), then by ID; everything else
 * by priority, then `updated_at` ascending.
 */
import {
  LIMITS,
  OPEN_STATUSES,
  QUIET_EVENT_TYPES,
  ToolError,
  resolveType,
  WHOAMI_LIMITS,
  type ItemSummary,
  type ItemSummaryView,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { assertAuditCursor } from './audit-evidence-lifecycle.js';
import { waitForCondition } from './conditional-wait.js';
import { APP_VERSION } from '../version.js';
import { type In, type SearchService, type ServiceDeps } from './contracts.js';
import { waitingOnDesign } from './design-review.js';
import { evaluate, workflowPageDb } from './workflow/engine.js';
import { pageTicketFacts } from './workflow/facts.js';
import { primePlanningApprovalPage } from './workflow/planning-approval.js';
import { definitionFor } from './workflow/definition-for.js';
import { stateSeqs } from './workflow/token.js';
import { primeParentOwnerPage } from './workflow/page-states.js';
import { readyStates } from './next-work.js';
import {
  BlockIndex,
  EVENT_COLUMNS,
  EVENT_FROM,
  RESUMABLE_SQL,
  eventRow,
  summarize,
  windowsOf,
  type ItemRow,
  type StoredEvent,
} from './model.js';

/** Non-exact results per project in the collapsed palette (UI_SPEC §6.9). */
export const PALETTE_OTHERS_PER_PROJECT = 3;
export const PALETTE_LABELS = 10;

const PALETTE_COLUMNS =
  'i.id, i.title, i.type, i.status, i.project_key, i.jira_key, i.archived_at, i.updated_at';
/** Kept as the actual search statements so the query-plan contract checks their access paths. */
export const PALETTE_EXACT_SQL = `SELECT ${PALETTE_COLUMNS}
  FROM items i JOIN projects p ON p.key = i.project_key
  WHERE i.id = ? AND p.deleted_at IS NULL`;
// search_fts columns: id, title, description, outcome, labels, Jira key.
export const PALETTE_FTS_SQL = `SELECT ${PALETTE_COLUMNS}, bm25(search_fts, 8, 10, 1, 1, 4, 4) AS relevance
  FROM search_fts JOIN items i ON i.id = search_fts.id
  JOIN projects p ON p.key = i.project_key
  WHERE search_fts MATCH ? AND p.deleted_at IS NULL`;

interface PaletteRow {
  id: string;
  title: string;
  type: ItemSummary['type'];
  status: ItemSummary['status'];
  project_key: string;
  jira_key: string | null;
  archived_at: string | null;
  updated_at: string;
  relevance?: number;
}

/** The palette's "Go to" views (UI_SPEC §6.9), the same list the web client shows. */
export const PALETTE_VIEWS = [
  { key: 'overview', label: 'Overview', path: '/' },
  { key: 'needs-you', label: 'Needs you', path: '/#needs-you' },
  { key: 'work', label: 'Work', path: '/work' },
  { key: 'timeline', label: 'Timeline (Work)', path: '/work?layout=timeline' },
  { key: 'agents', label: 'Agents', path: '/agents' },
  { key: 'settings', label: 'Settings: projects and connections', path: '/settings' },
] as const;

const isOpen = (status: string) => (OPEN_STATUSES as readonly string[]).includes(status);

/** `RCP-9` before `RCP-10`. */
export function compareIds(a: string, b: string): number {
  const [pa, na] = a.split('-');
  const [pb, nb] = b.split('-');
  return pa === pb ? Number(na) - Number(nb) : pa! < pb! ? -1 : 1;
}

// ---- Cursors: opaque to agents ----

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
}

function decodeCursor(cursor: string): number {
  try {
    const o = (JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: unknown }).o;
    if (typeof o === 'number' && Number.isInteger(o) && o >= 0) return o;
  } catch {
    // Falls through to the error.
  }
  throw new ToolError(
    'validation',
    'That cursor is not valid here. Pass next_cursor from the previous page, or leave it out.',
    {
      details: { fields: { cursor: 'not a cursor from this list' } },
    },
  );
}

/** An FTS5 query: every word must match, as a prefix. */
function ftsQuery(text: string): string | null {
  const words = text
    .split(/\s+/)
    .map((w) => w.replace(/"/g, '').trim())
    .filter(Boolean);
  return words.length > 0 ? words.map((w) => `"${w}"*`).join(' ') : null;
}

interface StepSourceHit {
  id: string;
  title: string;
  type: ItemSummary['type'];
  status: ItemSummary['status'];
  project_key: string;
  jira_key: string | null;
  archived_at: string | null;
  step_id: string;
  step_text: string;
  source: string;
  updated_at: string;
}

/**
 * Current-plan steps whose `source` contains `text` as a whole token, ignoring case:
 * "GAMEFLOW-227" finds a step from "GAMEFLOW-227" or "Jira GAMEFLOW-227", not from
 * "GAMEFLOW-2270". One word only (a key, not a phrase); best match first.
 */
export function stepSourceHits(sql: Db['sqlite'], text: string): StepSourceHit[] {
  if (text.length < 2 || /\s/.test(text)) return [];
  const rows = sql
    .prepare(
      `SELECT i.id, i.title, i.type, i.status, i.project_key, i.jira_key, i.archived_at, i.updated_at,
              ws.id AS step_id, ws.text AS step_text, ws.source
       FROM work_steps ws
       JOIN items i ON i.id = ws.item_id
       JOIN projects p ON p.key = i.project_key
       WHERE p.deleted_at IS NULL AND ws.source IS NOT NULL
         AND instr(upper(ws.source), upper(@text)) > 0
         AND ws.plan_version_no = (SELECT coalesce(max(pv.version_no), 0) FROM plan_versions pv
                                   WHERE pv.item_id = ws.item_id)
       ORDER BY ws.item_id, ws.position
       LIMIT 200`,
    )
    .all({ text }) as StepSourceHit[];
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const token = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu');
  const exact = (h: StepSourceHit) =>
    h.source.trim().toLowerCase() === text.toLowerCase() ? 0 : 1;
  return rows
    .filter((h) => token.test(h.source))
    .sort((a, b) => exact(a) - exact(b) || compareIds(a.id, b.id));
}

export function createSearchService(deps: ServiceDeps): SearchService {
  const windows = () => windowsOf(deps.config);
  return {
    whoami(r, input) {
      return {
        client: input.client,
        session_id: input.session_id,
        server_version: APP_VERSION,
        server_time: r.now,
        limits: {
          page_max: WHOAMI_LIMITS.page_max,
          changes_max: WHOAMI_LIMITS.changes_max,
          document_mcp_bytes: WHOAMI_LIMITS.document_mcp_bytes,
          text_limits: { ...WHOAMI_LIMITS.text_limits },
        },
        live_window_s: Math.round(deps.config.liveWindowMs / 1000),
        stale_after_s: Math.round(deps.config.staleAfterMs / 1000),
        lease_s: Math.round(deps.config.leaseMs / 1000),
      };
    },

    listProjects(r) {
      const projects = r.db.sqlite
        .prepare('SELECT key, name FROM projects WHERE deleted_at IS NULL ORDER BY key')
        .all() as { key: string; name: string }[];
      const rows = r.db.sqlite
        .prepare(
          'SELECT i.* FROM items i JOIN projects p ON p.key = i.project_key WHERE p.deleted_at IS NULL',
        )
        .all() as ItemRow[];
      const summaries = summarize({ db: r.db, windows: windows(), now: r.now }, rows);
      const ready = readyStates(
        r.db,
        new BlockIndex(r.db),
        summaries.filter((s) => s.status === 'ready').map((s) => s.id),
      );
      return {
        projects: projects.map((p) => {
          const mine = summaries.filter((s) => s.project === p.key);
          return {
            key: p.key,
            name: p.name,
            counts: {
              open: mine.filter((s) => isOpen(s.status)).length,
              ready_to_start: mine.filter((s) => ready.get(s.id)?.startable === true).length,
              in_progress: mine.filter((s) => s.status === 'progress').length,
              review: mine.filter((s) => s.status === 'review').length,
              blocked: mine.filter((s) => s.blocked).length,
            },
          };
        }),
      };
    },

    searchItems(r, input: In<'search_items'>) {
      const sql = r.db.sqlite;
      const where = ['p.deleted_at IS NULL'];
      const params: unknown[] = [];
      if (input.project) {
        where.push('i.project_key = ?');
        params.push(input.project);
      }
      if (input.status) {
        where.push(`i.status IN (${input.status.map(() => '?').join(', ')})`);
        params.push(...input.status);
      }
      if (input.type) {
        // Decision 67: Story and Task mean Implementation.
        const types = [...new Set(input.type.map((t) => resolveType(t).type))];
        where.push(`i.type IN (${types.map(() => '?').join(', ')})`);
        params.push(...types);
      }
      if (input.epic) {
        where.push('i.epic_id = ?');
        params.push(input.epic);
      }
      if (input.include_archived === false) where.push('i.archived_at IS NULL');
      if (input.label) {
        where.push(
          'EXISTS (SELECT 1 FROM item_labels il JOIN labels l ON l.id = il.label_id WHERE il.item_id = i.id AND l.name = ?)',
        );
        params.push(input.label);
      }
      if (input.text) {
        const q = ftsQuery(input.text);
        if (q) {
          where.push('i.id IN (SELECT id FROM search_fts WHERE search_fts MATCH ?)');
          params.push(q);
        }
      }
      switch (input.filter) {
        case 'ready_to_start':
          where.push("i.status = 'ready'");
          break;
        case 'resumable':
          where.push(RESUMABLE_SQL('i'));
          break;
        case 'waiting_for_review':
          where.push("i.status = 'review'");
          break;
        case 'deferred_review':
          // Deferred, not verified (§5.6): a deferred item whose follow-up isn't done, or has none.
          where.push(
            `EXISTS (SELECT 1 FROM hr_items h LEFT JOIN items f ON f.id = h.follow_up_item_id
               WHERE h.item_id = i.id AND h.state = 'deferred' AND (f.id IS NULL OR f.status <> 'done'))`,
          );
          break;
      }
      const rows = sql
        .prepare(
          `SELECT i.* FROM items i JOIN projects p ON p.key = i.project_key WHERE ${where.join(' AND ')}`,
        )
        .all(...params) as ItemRow[];
      const index = new BlockIndex(r.db);
      let items = summarize({ db: r.db, windows: windows(), now: r.now, index }, rows);
      const row = new Map(rows.map((x) => [x.id, x]));

      switch (input.filter) {
        case 'ready_to_start': {
          // Use Work's Startable rule, including the epic gate (decision 67).
          const states = readyStates(
            r.db,
            index,
            items.map((s) => s.id),
          );
          items = items.filter((s) => states.get(s.id)?.startable === true);
          break;
        }
        case 'resumable': {
          const design = waitingOnDesign(
            r.db,
            items.map((s) => s.id),
          );
          items = items.filter((s) => !s.lead && !design.has(s.id));
          break;
        }
        case 'blocked':
          items = items.filter((s) => s.blocked);
          break;
        case 'mine':
          items = items.filter(
            (s) =>
              s.lead !== null &&
              s.lead.client === r.actor.client &&
              (input.agent_label === undefined || s.lead.label === input.agent_label),
          );
          break;
      }

      const byPriority = (a: ItemSummary, b: ItemSummary) => a.priority - b.priority;
      items.sort(
        input.filter === 'ready_to_start'
          ? (a, b) => byPriority(a, b) || b.unblocks - a.unblocks || compareIds(a.id, b.id)
          : (a, b) =>
              byPriority(a, b) ||
              (row.get(a.id)!.updated_at < row.get(b.id)!.updated_at
                ? -1
                : row.get(a.id)!.updated_at > row.get(b.id)!.updated_at
                  ? 1
                  : 0) ||
              compareIds(a.id, b.id),
      );

      const offset = input.cursor ? decodeCursor(input.cursor) : 0;
      const limit = Math.min(input.limit ?? LIMITS.page_default, LIMITS.page_max);
      const workflowDb = workflowPageDb(r.db);
      const pageItems = items.slice(offset, offset + limit);
      primePlanningApprovalPage(
        workflowDb,
        pageItems.map((item) => item.id),
      );
      const wantsWorkflow = !input.fields || input.fields.includes('workflow_state');
      const snapshots = wantsWorkflow
        ? pageTicketFacts(
            r.db,
            pageItems.map((item) => item.id),
            true,
            undefined,
            r.now,
          )
        : new Map();
      const tokenSeqs = wantsWorkflow
        ? stateSeqs(
            r.db,
            pageItems.map((item) => item.id),
          )
        : new Map();
      const definitions = new Map<string, ReturnType<typeof definitionFor>>();
      const ownerCache = new Map<string, ReturnType<typeof evaluate>['next_owner']>();
      const epicStates = new Map<string, ReturnType<typeof evaluate>>();
      // An Epic already present on this result page must be evaluated for its
      // own row. Reuse that owner for its shaped children, regardless of the
      // display order, instead of reading the same Epic a second time.
      if (wantsWorkflow)
        for (const item of pageItems) {
          if (item.type !== 'Epic') continue;
          let definition = definitions.get(item.project);
          if (!definition) {
            definition = definitionFor(workflowDb, item.project);
            definitions.set(item.project, definition);
          }
          const state = evaluate(workflowDb, item.id, r.now, {
            config: deps.config,
            token_seq: tokenSeqs.get(item.id),
            definition,
          });
          epicStates.set(item.id, state);
          ownerCache.set(item.id, state.next_owner);
        }
      if (wantsWorkflow) primeParentOwnerPage(workflowDb, snapshots, ownerCache);
      const page = pageItems.map((item) => {
        return {
          ...item,
          ...(wantsWorkflow
            ? {
                workflow_state:
                  epicStates.get(item.id) ??
                  evaluate(workflowDb, item.id, r.now, {
                    config: deps.config,
                    snapshot: snapshots.get(item.id),
                    token_seq: tokenSeqs.get(item.id),
                    owner_cache: ownerCache,
                    definition: (() => {
                      let definition = definitions.get(item.project);
                      if (!definition) {
                        definition = definitionFor(workflowDb, item.project);
                        definitions.set(item.project, definition);
                      }
                      return definition;
                    })(),
                  }),
              }
            : {}),
        };
      });
      const fields = input.fields;
      return {
        items: page.map((s): ItemSummaryView =>
          fields
            ? (Object.fromEntries(
                Object.entries(s).filter(
                  ([k]) => k === 'id' || k === 'version' || fields.includes(k as never),
                ),
              ) as ItemSummaryView)
            : s,
        ),
        next_cursor: offset + limit < items.length ? encodeCursor(offset + limit) : null,
      };
    },

    waitForCondition,

    getChanges(r, input) {
      const sql = r.db.sqlite;
      const latest = (
        sql.prepare('SELECT coalesce(max(seq), 0) AS m FROM events').get() as { m: number }
      ).m;
      if (input.cursor === undefined) return { events: [], next_cursor: String(latest) };
      if (!/^\d+$/.test(input.cursor)) {
        throw new ToolError(
          'validation',
          'That cursor is not valid. Pass next_cursor from get_changes, or leave it out to get the latest.',
          { details: { fields: { cursor: 'not a change cursor' } } },
        );
      }
      const from = Number(input.cursor);
      if (!Number.isSafeInteger(from)) {
        throw new ToolError('validation', 'That change cursor is outside the supported range.');
      }
      assertAuditCursor(sql, from, latest);
      const limit = Math.min(input.limit ?? LIMITS.changes_default, LIMITS.changes_max);
      const where = ['e.seq > ?', 'e.seq <= ?'];
      const params: unknown[] = [from, latest];
      if (input.project) {
        where.push('e.project_key = ?');
        params.push(input.project);
      }
      if (input.item_id) {
        where.push('e.item_id = ?');
        params.push(input.item_id);
      }
      if (input.types) {
        where.push(`e.type IN (${input.types.map(() => '?').join(', ')})`);
        params.push(...input.types);
      } else {
        where.push(`e.type NOT IN (${QUIET_EVENT_TYPES.map(() => '?').join(', ')})`);
        params.push(...QUIET_EVENT_TYPES);
      }
      const rows = sql
        .prepare(
          `SELECT ${EVENT_COLUMNS} FROM ${EVENT_FROM} WHERE ${where.join(' AND ')} ORDER BY e.seq LIMIT ?`,
        )
        .all(...params, limit) as StoredEvent[];
      // A full page continues after its last row; a short one has scanned everything up to `latest`.
      const next = rows.length === limit ? rows[rows.length - 1]!.seq : Math.max(from, latest);
      return { events: rows.map(eventRow), next_cursor: String(next) };
    },

    palette(r, input) {
      const sql = r.db.sqlite;
      const text = input.q.trim();
      if (!text) return { items: [], total: 0, labels: [], views: [] };
      const lower = text.toLowerCase();
      // Exact IDs use the items primary key, independent of FTS ranking or the result count.
      // A bare number resolves that ID in every active project; a compact ID accepts "dkt307".
      const idQuery = /^([a-z]{2,5})-?(\d+)$/i.exec(text);
      const numberQuery = /^\d+$/.test(text);
      const exactIds = numberQuery
        ? (
            sql.prepare('SELECT key FROM projects WHERE deleted_at IS NULL').all() as {
              key: string;
            }[]
          ).map((p) => `${p.key}-${text}`)
        : idQuery
          ? [`${idQuery[1]!.toUpperCase()}-${idQuery[2]}`]
          : [];
      const exact = sql.prepare(PALETTE_EXACT_SQL);
      const exactRows = exactIds.flatMap((id) => {
        const row = exact.get(id) as PaletteRow | undefined;
        return row ? [row] : [];
      });

      // FTS5 uses its index for text and Jira-key hits; no items table scan or 200-row cutoff.
      const words = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const fts = words.length > 0 ? words.map((w) => `"${w}"*`).join(' ') : null;
      const ftsRows = fts ? (sql.prepare(PALETTE_FTS_SQL).all(fts) as PaletteRow[]) : [];
      const rows = new Map<string, PaletteRow>(ftsRows.map((row) => [row.id, row]));
      for (const row of exactRows) rows.set(row.id, row);
      // Work steps whose `source` holds the query as a whole token, such as a Jira sub-task's
      // key (B35): the parent item, with the step named. The current plan's steps only.
      const steps = stepSourceHits(sql, text);
      const stepOf = new Map<string, StepSourceHit>();
      for (const s of steps) if (!stepOf.has(s.id)) stepOf.set(s.id, s);
      for (const s of stepOf.values()) if (!rows.has(s.id)) rows.set(s.id, s);
      const exactMatch = (row: PaletteRow) =>
        exactIds.includes(row.id) || row.jira_key?.toLowerCase() === lower;
      const selectedProjectOrder = (a: PaletteRow, b: PaletteRow) =>
        Number(b.project_key === input.project) - Number(a.project_key === input.project);
      const ranked = [...rows.values()].sort((a, b) => {
        const group = Number(!exactMatch(a)) - Number(!exactMatch(b));
        if (group) return group;
        if (exactMatch(a)) {
          const byProject =
            selectedProjectOrder(a, b) || a.project_key.localeCompare(b.project_key);
          if (byProject) return byProject;
        } else {
          const beforeRelevance =
            selectedProjectOrder(a, b) ||
            Number(a.archived_at !== null) - Number(b.archived_at !== null) ||
            Number(!stepOf.has(a.id)) - Number(!stepOf.has(b.id));
          if (beforeRelevance) return beforeRelevance;
        }
        return (
          (a.relevance ?? 0) - (b.relevance ?? 0) ||
          b.updated_at.localeCompare(a.updated_at) ||
          a.id.localeCompare(b.id)
        );
      });
      const others = new Map<string, number>();
      const visible = input.expanded
        ? ranked
        : ranked.filter((row) => {
            if (exactMatch(row)) return true;
            const count = others.get(row.project_key) ?? 0;
            others.set(row.project_key, count + 1);
            return count < PALETTE_OTHERS_PER_PROJECT;
          });
      const items = visible.map((x) => {
        // The review Move picker asks for a project. Only Done candidates need
        // this extra fact: they are eligible destinations when review already
        // covers the work. Keep the shared palette ranking unchanged.
        const reviewItemCount =
          input.project === x.project_key && x.status === 'done'
            ? (
                sql
                  .prepare(
                    "SELECT count(*) AS n FROM hr_items WHERE item_id = ? AND state != 'deferred'",
                  )
                  .get(x.id) as { n: number }
              ).n
            : undefined;
        const step = exactMatch(x) ? undefined : stepOf.get(x.id);
        return {
          id: x.id,
          title: x.title,
          type: x.type,
          status: x.status,
          project: x.project_key,
          jira_key: x.jira_key,
          archived: x.archived_at !== null,
          ...(reviewItemCount === undefined ? {} : { review_item_count: reviewItemCount }),
          ...(step
            ? {
                matched: 'step_source' as const,
                step: { id: step.step_id, text: step.step_text, source: step.source },
              }
            : {}),
        };
      });
      const labels = (
        sql
          .prepare(
            `SELECT l.project_key, l.name FROM labels l JOIN projects p ON p.key = l.project_key
             WHERE p.deleted_at IS NULL AND instr(l.name, ?) > 0 ORDER BY l.name, l.project_key LIMIT ?`,
          )
          .all(lower, PALETTE_LABELS) as { project_key: string; name: string }[]
      ).map((l) => ({ project: l.project_key, name: l.name }));
      const views = PALETTE_VIEWS.filter((v) => v.label.toLowerCase().includes(lower)).map((v) => ({
        ...v,
      }));
      return { items, total: ranked.length, labels, views };
    },
  };
}
