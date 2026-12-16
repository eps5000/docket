/**
 * DKT-661 (DKT-306 FR-027): rule changes in the independent readiness check.
 *
 * A ticket that declares a change to the project's workflow rules or agent
 * instructions (a `workflow:` or `agent_file:` part, the legacy
 * `other:workflow-notes-<project>` alias, or a `file:` part whose paths reach a
 * registered one) can't pass readiness unless the note names, for that ticket,
 * an owner rule in force or why none is needed. Docket works out the list; the
 * verifier only answers it, one line per ticket in the note's text:
 *
 *     Rule for DKT-12: dec_…
 *     Rule for DKT-12: none needed, <why>
 *
 * The list goes in the reply's warnings (a `gaps` note, and an accepted `pass`)
 * or in the refusal (a `pass` that leaves one out), so the tool list doesn't
 * change (SC-006). The answers are stored with the note (`rule_changes`).
 *
 * - **A rule** is an owner decision that agents see in force (`agentStatus`,
 *   through `ofScope(…, { forAgent: true })`), reaching the project or every
 *   project: "project or wider is a rule" (spec A2). Any other ID, one agents
 *   can't see yet included, gets the same refusal (DKT-570).
 * - **Already passed:** once an epic has left Planning (not Inbox or Planning
 *   now), its last readiness pass covers what it saw: a ticket that was in the
 *   epic, with the same rule parts, when that pass was recorded is not checked
 *   again. A ticket added later, or whose rule parts were declared or changed
 *   later, is (event order, `epicPassSeq` against `lastRuleChangeSeq`). Back in
 *   Planning, the whole epic is checked again.
 * - **Answers:** "none needed, <why>" is read first, so a decision ID in the
 *   reason is only text; the reason must not be empty. Only a line that starts
 *   with a decision ID names rules, and each must be one.
 */
import { ToolError, type DecisionRecord, type ReadinessResult } from '@docket/shared';
import type { Db } from '../db/client.js';
import { ofScope } from './decisions.js';
import { targetsOverlap, type RegisteredTarget } from './knock-on-matching.js';
import type { ItemRow } from './model.js';
import { declaredKeys } from './shared-changes.js';
import type { WriteContext } from './write.js';

/** What the pass stored for one ticket: the rules named, or the reason none is needed. */
export interface RuleChangeAnswer {
  ticket: string;
  parts: string[];
  rules?: string[];
  reason?: string;
}

interface RuleChange {
  ticket: ItemRow;
  parts: string[];
}

const SHOWN_RULES = 3;
const REASON_MAX = 500;
const FORMAT = '"Rule for <ticket>: <rule ID>" or "Rule for <ticket>: none needed, <why>"';

const isRulePart = (key: string, kind: string) =>
  kind === 'workflow' || kind === 'agent_file' || key.startsWith('other:workflow-notes-');
const kindOf = (key: string) => key.slice(0, key.indexOf(':'));

/** The project's registered parts, and which of them change rules or agent instructions. */
function registryOf(db: Db, project: string) {
  const registered = (
    db.sqlite
      .prepare(
        'SELECT key, kind, paths FROM shared_parts WHERE project_key = ? AND archived_at IS NULL',
      )
      .all(project) as { key: string; kind: string; paths: string }[]
  ).map((row): RegisteredTarget => ({
    key: row.key,
    kind: row.kind as RegisteredTarget['kind'],
    paths: JSON.parse(row.paths || '[]') as string[],
    project,
  }));
  return {
    byKey: new Map(registered.map((target) => [target.key, target])),
    rules: registered.filter((target) => isRulePart(target.key, target.kind)),
  };
}
type Registry = ReturnType<typeof registryOf>;

/**
 * Whether a declared key changes rules or agent instructions: a rule part itself,
 * or a `file:` part whose paths reach a registered rule part not in `declared`.
 */
function changesRules(registry: Registry, key: string, declared: readonly string[]): boolean {
  if (isRulePart(key, kindOf(key))) return true;
  const target = registry.byKey.get(key);
  return (
    !!target &&
    target.kind === 'file' &&
    registry.rules.some((rule) => !declared.includes(rule.key) && targetsOverlap(target, rule))
  );
}

/** The declared parts of `ticket` that change workflow rules or agent instructions. */
export function ruleChangesOf(
  db: Db,
  ticket: Pick<ItemRow, 'id' | 'project_key'>,
  registry: Registry = registryOf(db, ticket.project_key),
): string[] {
  const declared = declaredKeys(db, ticket.id);
  return declared.filter((key) => changesRules(registry, key, declared));
}

/**
 * Where an epic's last readiness pass sits in the event order, once the epic
 * has left Planning (not Inbox or Planning now); null otherwise. A result
 * stored without its note's event counts from the last event before it.
 */
export function epicPassSeq(db: Db, epicId: string): number | null {
  const row = db.sqlite
    .prepare(
      `SELECT max(coalesce(r.note_event_seq,
         (SELECT max(e.seq) FROM events e WHERE e.at <= r.created_at))) AS seq
       FROM items i JOIN readiness_results r INDEXED BY readiness_results_note_item
         ON r.note_item_id = i.id
       WHERE i.id = ? AND i.status NOT IN ('inbox', 'planning') AND r.result = 'pass'`,
    )
    .get(epicId) as { seq: number | null } | undefined;
  return row?.seq ?? null;
}

/**
 * The last event that brought `ticket` into its epic, or declared a rule part on
 * it or changed one: what a pass recorded before it didn't see.
 */
export function lastRuleChangeSeq(db: Db, ticket: Pick<ItemRow, 'id'>, registry: Registry): number {
  const rows = db.sqlite
    .prepare(
      `SELECT seq, type, data FROM events INDEXED BY events_item_type_seq
       WHERE item_id = ? AND (type IN ('item.created', 'shared.declared', 'undeclared.decided')
         OR (type = 'item.updated' AND json_extract(data, '$.changed.epic_id') IS NOT NULL))
       ORDER BY seq`,
    )
    .all(ticket.id) as { seq: number; type: string; data: string | null }[];
  let last = 0;
  for (const row of rows) {
    if (row.type === 'item.created' || row.type === 'item.updated') {
      last = row.seq;
      continue;
    }
    const data = JSON.parse(row.data ?? '{}') as {
      changes?: { part: string; change: string }[];
      previous?: { part: string; change: string }[];
      decision?: string;
      parts?: string[];
    };
    const added =
      row.type === 'undeclared.decided'
        ? data.decision === 'add'
          ? (data.parts ?? []).map((part) => ({ part, change: 'change' }))
          : []
        : (data.changes ?? []);
    const before = data.previous ?? [];
    const keys = added.map((c) => c.part);
    if (
      added.some(
        (c) =>
          changesRules(registry, c.part, keys) &&
          !before.some((p) => p.part === c.part && p.change === c.change),
      )
    )
      last = row.seq;
  }
  return last;
}

/** Owner rules agents see in force for the project: its own and those for every project. */
function rulesInForce(db: Db, project: string): DecisionRecord[] {
  return [
    ...ofScope(db, project, { kind: 'project' }, { forAgent: true }),
    ...ofScope(db, project, { kind: 'all' }, { forAgent: true }),
  ].filter((d) => d.authority === 'owner');
}

/** Words of a part's name, to show first the rules that mention it. */
function partWords(parts: string[]): string[] {
  return [
    ...new Set(
      parts.flatMap((key) =>
        key
          .slice(key.indexOf(':') + 1)
          .split(/[/:#]|--/)
          .map((word) => word.toLowerCase())
          .filter((word) => word.length > 3 && word !== 'global' && word !== 'skill'),
      ),
    ),
  ];
}

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** One line per ticket: what it changes and the rules that could cover it. */
function listLine(change: RuleChange, rules: DecisionRecord[]): string {
  const words = partWords(change.parts);
  const mentions = (d: DecisionRecord) => {
    const text = `${d.title} ${d.decision_md}`.toLowerCase();
    return words.some((word) => text.includes(word)) ? 0 : 1;
  };
  const ranked = [...rules].sort((a, b) => mentions(a) - mentions(b));
  const shown = ranked.slice(0, SHOWN_RULES).map((d) => `${d.id} (${clip(d.title, 50)})`);
  const more = ranked.length - shown.length;
  const could = shown.length
    ? `rules that could cover it: ${shown.join(', ')}${more > 0 ? `, ${more} more in list_decisions` : ''}`
    : 'no owner rule in force could cover it';
  return `Rule for ${change.ticket.id}: changes ${change.parts.join(', ')}; ${could}.`;
}

function refuse(message: string, list: string[], changes: RuleChange[]): ToolError {
  return new ToolError('validation', `${message}\n${list.join('\n')}`, {
    details: {
      fields: { text: `one line per ticket: ${FORMAT}` },
      rule_changes: changes.map((c) => ({ ticket: c.ticket.id, parts: c.parts })),
    },
  });
}

/** The answer lines in a note's text, by ticket (the first line for a ticket counts). */
function answerLines(text: string): Map<string, string> {
  const lines = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^[\s>*•-]*Rule for ([A-Za-z][A-Za-z0-9]*-\d+)\s*:\s*(.*)$/i.exec(line);
    if (m && !lines.has(m[1]!.toUpperCase())) lines.set(m[1]!.toUpperCase(), m[2]!.trim());
  }
  return lines;
}

/**
 * FR-027, inside the note's write: work out the rule changes of the tickets a
 * readiness note covers, warn the list, and for a pass check each answer.
 * Throws `validation` naming what is missing or wrong; nothing is stored then.
 * Returns the answers to store with the pass, or [] when there is nothing to check.
 */
export function checkRuleChanges(
  w: WriteContext,
  note: ItemRow,
  result: ReadinessResult,
  tickets: ItemRow[],
  text: string,
): RuleChangeAnswer[] {
  // An old pass covers only what it saw: tickets in the epic, with the same rule
  // parts, when the epic's last pass was recorded after it left Planning.
  const passSeqs = new Map<string, number | null>();
  const passSeq = (epicId: string) => {
    if (!passSeqs.has(epicId)) passSeqs.set(epicId, epicPassSeq(w.db, epicId));
    return passSeqs.get(epicId)!;
  };
  const registry = registryOf(w.db, note.project_key);
  const changes = tickets
    .filter((t) => t.type !== 'Epic')
    .map((ticket) => ({ ticket, parts: ruleChangesOf(w.db, ticket, registry) }))
    .filter((c) => {
      if (c.parts.length === 0) return false;
      const seen = c.ticket.epic_id ? passSeq(c.ticket.epic_id) : null;
      return seen === null || lastRuleChangeSeq(w.db, c.ticket, registry) >= seen;
    });
  if (changes.length === 0) return [];
  const rules = rulesInForce(w.db, note.project_key);
  const ruleIds = new Set(rules.map((d) => d.id));
  const lineOf = (c: RuleChange) => listLine(c, rules);
  const header = `These tickets change workflow rules or agent instructions. A pass names, one line per ticket in the note: ${FORMAT}.`;
  if (result !== 'pass') {
    w.warn(header);
    for (const c of changes) w.warn(lineOf(c));
    return [];
  }
  const lines = answerLines(text);
  const missing = changes.filter((c) => !lines.has(c.ticket.id.toUpperCase()));
  if (missing.length > 0)
    throw refuse(
      `Cannot record readiness: pass: ${missing.map((c) => c.ticket.id).join(', ')} change workflow rules or agent instructions with no rule named and no reason given. Add one line per ticket to the note: ${FORMAT}.`,
      missing.map(lineOf),
      missing,
    );
  const answers = changes.map((c): RuleChangeAnswer => {
    const answer = lines.get(c.ticket.id.toUpperCase())!;
    // "none needed" is read first: a decision ID inside its reason is just text.
    const none = /^none needed\b[\s,:;.–—-]*(.*)$/i.exec(answer);
    if (none) {
      const reason = none[1]!.trim();
      if (!reason)
        throw refuse(
          `Cannot record readiness: pass: Rule for ${c.ticket.id} says none needed but not why. Add the reason after "none needed,".`,
          [lineOf(c)],
          [c],
        );
      return { ticket: c.ticket.id, parts: c.parts, reason: clip(reason, REASON_MAX) };
    }
    // Only the "<rule ID>" form names decisions, and each one must be a rule.
    const named = /^dec_/i.test(answer) ? (answer.match(/\bdec_[A-Za-z0-9]+/g) ?? []) : [];
    if (named.length === 0)
      throw refuse(
        `Cannot record readiness: pass: Rule for ${c.ticket.id} needs a rule ID, or "none needed," followed by why no rule is needed.`,
        [lineOf(c)],
        [c],
      );
    const unknown = named.find((id) => !ruleIds.has(id));
    if (unknown)
      throw refuse(
        `Cannot record readiness: pass: Rule for ${c.ticket.id} names ${unknown}, which isn't a rule the owner agreed to in force for ${note.project_key}. Name a rule listed, or write "none needed, <why>".`,
        [lineOf(c)],
        [c],
      );
    return { ticket: c.ticket.id, parts: c.parts, rules: [...new Set(named)] };
  });
  w.warn(
    `Rule changes recorded: ${answers.map((a) => `${a.ticket} ${a.rules ? a.rules.join(', ') : 'none needed'}`).join('; ')}`,
  );
  return answers;
}
