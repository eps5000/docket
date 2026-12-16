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
 * - **Already passed:** an epic with a readiness pass noted on it that has left
 *   Planning (not Inbox or Planning now) is not checked again, nor are its
 *   tickets. Back in Planning, it is.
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
const REASON_MIN = 10;
const REASON_MAX = 500;
const FORMAT = '"Rule for <ticket>: <rule ID>" or "Rule for <ticket>: none needed, <why>"';

const isRulePart = (key: string, kind: string) =>
  kind === 'workflow' || kind === 'agent_file' || key.startsWith('other:workflow-notes-');

/** An epic that passed and left Planning keeps its pass (FR-027). */
export function epicAlreadyPassed(db: Db, epicId: string): boolean {
  return !!db.sqlite
    .prepare(
      `SELECT 1 FROM items i WHERE i.id = ? AND i.status NOT IN ('inbox', 'planning')
       AND EXISTS (SELECT 1 FROM readiness_results r INDEXED BY readiness_results_note_item
         WHERE r.note_item_id = i.id AND r.result = 'pass')`,
    )
    .get(epicId);
}

/** The declared parts of `ticket` that change workflow rules or agent instructions. */
export function ruleChangesOf(db: Db, ticket: Pick<ItemRow, 'id' | 'project_key'>): string[] {
  const declared = declaredKeys(db, ticket.id);
  if (declared.length === 0) return [];
  const registered = (
    db.sqlite
      .prepare(
        'SELECT key, kind, paths FROM shared_parts WHERE project_key = ? AND archived_at IS NULL',
      )
      .all(ticket.project_key) as { key: string; kind: string; paths: string }[]
  ).map((row): RegisteredTarget => ({
    key: row.key,
    kind: row.kind as RegisteredTarget['kind'],
    paths: JSON.parse(row.paths || '[]') as string[],
    project: ticket.project_key,
  }));
  const byKey = new Map(registered.map((target) => [target.key, target]));
  const rules = registered.filter((target) => isRulePart(target.key, target.kind));
  const kindOf = (key: string) => key.slice(0, key.indexOf(':'));
  return declared.filter((key) => {
    if (isRulePart(key, kindOf(key))) return true;
    const target = byKey.get(key);
    return (
      !!target &&
      target.kind === 'file' &&
      rules.some((rule) => !declared.includes(rule.key) && targetsOverlap(target, rule))
    );
  });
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
  return `Rule for ${change.ticket.id}: changes ${change.parts.join(', ')}; ${could}`;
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
  const passed = new Map<string, boolean>();
  const already = (epicId: string | null) => {
    if (!epicId) return false;
    if (!passed.has(epicId)) passed.set(epicId, epicAlreadyPassed(w.db, epicId));
    return passed.get(epicId)!;
  };
  if (note.type === 'Epic' && already(note.id)) return [];
  const changes = tickets
    .filter((t) => t.type !== 'Epic' && !already(t.epic_id))
    .map((ticket) => ({ ticket, parts: ruleChangesOf(w.db, ticket) }))
    .filter((c) => c.parts.length > 0);
  if (changes.length === 0) return [];
  const rules = rulesInForce(w.db, note.project_key);
  const ruleIds = new Set(rules.map((d) => d.id));
  const lineOf = (c: RuleChange) => listLine(c, rules);
  const header = `These tickets change workflow rules or agent instructions (FR-027). A pass names, one line per ticket in the note: ${FORMAT}.`;
  if (result !== 'pass') {
    w.warn(header);
    for (const c of changes) w.warn(lineOf(c));
    return [];
  }
  const lines = answerLines(text);
  const missing = changes.filter((c) => !lines.has(c.ticket.id.toUpperCase()));
  if (missing.length > 0)
    throw refuse(
      `Cannot record readiness: pass: ${missing.map((c) => c.ticket.id).join(', ')} change workflow rules or agent instructions with no rule named and no reason given (FR-027). Add one line per ticket to the note: ${FORMAT}.`,
      missing.map(lineOf),
      missing,
    );
  const answers = changes.map((c): RuleChangeAnswer => {
    const answer = lines.get(c.ticket.id.toUpperCase())!;
    const named = answer.match(/\bdec_[A-Za-z0-9]+/g);
    if (named) {
      const unknown = named.find((id) => !ruleIds.has(id));
      if (unknown)
        throw refuse(
          `Cannot record readiness: pass: Rule for ${c.ticket.id} names ${unknown}, which isn't a rule the owner agreed to in force for ${note.project_key}. Name a rule listed, or write "none needed, <why>".`,
          [lineOf(c)],
          [c],
        );
      return { ticket: c.ticket.id, parts: c.parts, rules: [...new Set(named)] };
    }
    const reason = /^none needed\b[\s,:;.–—-]*(.*)$/i.exec(answer)?.[1]?.trim() ?? '';
    if (reason.replace(/\s/g, '').length < REASON_MIN)
      throw refuse(
        `Cannot record readiness: pass: Rule for ${c.ticket.id} needs a rule ID, or "none needed," followed by why no rule is needed.`,
        [lineOf(c)],
        [c],
      );
    return { ticket: c.ticket.id, parts: c.parts, reason: clip(reason, REASON_MAX) };
  });
  w.warn(
    `Rule changes recorded: ${answers.map((a) => `${a.ticket} ${a.rules ? a.rules.join(', ') : 'none needed'}`).join('; ')}`,
  );
  return answers;
}
