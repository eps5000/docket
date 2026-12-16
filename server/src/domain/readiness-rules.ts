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
 * change (SC-006). The answers are stored with the note (`rule_changes`), with
 * the rule parts the pass saw (`rule_parts`).
 *
 * - **A rule** is an owner decision that agents see in force (`agentStatus`,
 *   through `ofScope(…, { forAgent: true })`), reaching the project or every
 *   project: "project or wider is a rule" (spec A2). Any other ID, one agents
 *   can't see yet included, gets the same refusal (DKT-570).
 * - **Already passed:** each pass stores the rule parts it saw per ticket, each
 *   with its declared change (`rule_parts`, exempt tickets too). Once the epic
 *   has left Planning (not Inbox or Planning now), a ticket is exempt only if
 *   every rule part and change it has now was in the set stored with the epic's
 *   last pass, found through `readiness_results` so a pass sent to the producer
 *   counts too. A new ticket, a new declaration, a changed kind (change to
 *   remove), a removal that exposes a file part, or a registry edit lists it
 *   again; a part that leaves needs nothing. A pass recorded before this check
 *   stored no set: it stays valid and nothing re-checks it, but a new pass on
 *   its epic answers every listed ticket. Back in Planning, nothing is exempt.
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

/** What a readiness pass stores: its answers and the rule parts it saw. */
export interface RuleCheck {
  rule_changes: RuleChangeAnswer[];
  rule_parts: RuleParts[];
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

/** A rule part as a pass saw it: its key and the change declared for it. */
export interface SeenPart {
  key: string;
  change: string;
}

/** The rule parts a pass saw for one ticket, stored with it (`rule_parts`). */
export interface RuleParts {
  ticket: string;
  parts: SeenPart[];
}

const seenKey = (part: SeenPart) => `${part.key} ${part.change}`;

/** Each of `keys` with every change `ticketId` declares for it (a member's counts for its part). */
function seenPartsOf(db: Db, ticketId: string, keys: readonly string[]): SeenPart[] {
  const rows = db.sqlite
    .prepare('SELECT part_key, member, change FROM item_shared_changes WHERE item_id = ?')
    .all(ticketId) as { part_key: string; member: string | null; change: string }[];
  const seen = new Map<string, SeenPart>();
  for (const r of rows) {
    // The registered part a member belongs to, as shared-changes reads it.
    const key = r.member === null ? r.part_key : r.part_key.slice(0, -(r.member.length + 1));
    if (keys.includes(key)) seen.set(seenKey({ key, change: r.change }), { key, change: r.change });
  }
  return [...seen.values()].sort((a, b) => seenKey(a).localeCompare(seenKey(b)));
}

/**
 * What the epic's last readiness pass saw, by ticket: the rule parts and changes
 * stored with it. The pass is found through `readiness_results`, which both note
 * paths write (to the epic, or to its producer), and the set is read from the
 * note event the result points to. Null when the epic is in Inbox or Planning,
 * or its last pass stored none (any pass recorded before this check): then
 * nothing is exempt.
 */
export function lastPassSaw(db: Db, epicId: string): Map<string, Set<string>> | null {
  const row = db.sqlite
    .prepare(
      `SELECT json_extract(e.data, '$.rule_parts') AS parts
       FROM items i
         JOIN readiness_results rr ON rr.note_item_id = i.id AND rr.result = 'pass'
         LEFT JOIN events e ON e.seq = rr.note_event_seq
       WHERE i.id = ? AND i.status NOT IN ('inbox', 'planning')
       ORDER BY coalesce(rr.note_event_seq, 0) DESC, rr.created_at DESC, rr.id DESC LIMIT 1`,
    )
    .get(epicId) as { parts: string | null } | undefined;
  if (!row?.parts) return null;
  const stored = JSON.parse(row.parts) as RuleParts[];
  return new Map(stored.map((s) => [s.ticket, new Set(s.parts.map(seenKey))]));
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
 * Returns what to store with a pass: the answers, and the rule parts of every
 * ticket it covered (exempt ones too), which the next pass compares with.
 */
export function checkRuleChanges(
  w: WriteContext,
  note: ItemRow,
  result: ReadinessResult,
  tickets: ItemRow[],
  text: string,
): RuleCheck {
  // A pass stores what it saw; a ticket is exempt only if nothing new is listed
  // for it since the epic's last pass (`lastPassSaw`).
  const saw = new Map<string, Map<string, Set<string>> | null>();
  const sawFor = (epicId: string) => {
    if (!saw.has(epicId)) saw.set(epicId, lastPassSaw(w.db, epicId));
    return saw.get(epicId)!;
  };
  const registry = registryOf(w.db, note.project_key);
  const effective = tickets
    .filter((t) => t.type !== 'Epic')
    .map((ticket) => {
      const parts = ruleChangesOf(w.db, ticket, registry);
      return { ticket, parts, seen: seenPartsOf(w.db, ticket.id, parts) };
    })
    .filter((c) => c.parts.length > 0);
  const rule_parts = effective.map((c) => ({ ticket: c.ticket.id, parts: c.seen }));
  // A changed kind is a new entry: only a part and change the last pass saw is exempt.
  const changes = effective.filter((c) => {
    const seen = c.ticket.epic_id ? sawFor(c.ticket.epic_id)?.get(c.ticket.id) : undefined;
    return !seen || c.seen.some((part) => !seen.has(seenKey(part)));
  });
  if (changes.length === 0)
    return { rule_changes: [], rule_parts: result === 'pass' ? rule_parts : [] };
  const rules = rulesInForce(w.db, note.project_key);
  const ruleIds = new Set(rules.map((d) => d.id));
  const lineOf = (c: RuleChange) => listLine(c, rules);
  const header = `These tickets change workflow rules or agent instructions. A pass names, one line per ticket in the note: ${FORMAT}.`;
  if (result !== 'pass') {
    w.warn(header);
    for (const c of changes) w.warn(lineOf(c));
    return { rule_changes: [], rule_parts: [] };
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
  return { rule_changes: answers, rule_parts };
}
