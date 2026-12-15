/** Bounded, read-only preflight for questions already answered by settled sources. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findInternalRef } from '@docket/shared';
import type { Db } from '../db/client.js';
import type { ServiceDeps } from './contracts.js';
import { inScopeOf } from './decisions.js';
import type { ItemRow } from './model.js';

const STOP = new Set(
  'a an and are as at be by can do does for from how i in is it me of on or our should the this to us was what when where which who why will with would you your'.split(
    ' ',
  ),
);
const words = (text: string) => [
  ...new Set(
    (text.toLowerCase().match(/[a-z][a-z0-9]{3,}/g) ?? [])
      .map((w) => (w.length > 5 && w.endsWith('s') ? w.slice(0, -1) : w))
      .filter((w) => !STOP.has(w)),
  ),
];

function matchingPassage(question: string, body: string): string | null {
  const sought = words(question);
  if (sought.length < 2) return null;
  for (const line of body.split(/\n|(?<=[.!?])\s+/)) {
    const found = words(line);
    const shared = sought.filter((w) => found.includes(w));
    if (shared.length >= 2 && shared.length / sought.length >= 0.6) return line;
  }
  return null;
}

/** Never send paths, addresses, links, or credential-looking source text to an agent. */
function safeText(value: string, limit: number): string {
  const plain = value
    .replace(/[`*_#>[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    findInternalRef(plain) ||
    /https?:\/\/|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|[a-z]:\\|\/(?:Users|home|etc)\/|\b(?:secret|password|api.key|bearer|token)\b/i.test(
      plain,
    )
  ) {
    return '[source text redacted]';
  }
  return plain.length <= limit ? plain : `${plain.slice(0, limit - 1).trimEnd()}…`;
}

type Match = { kind: 'decision' | 'approved_design'; id: string; title: string; excerpt: string };

function readyAt(db: Db, id: string): string | null {
  const row = db.sqlite
    .prepare(
      `SELECT at FROM events WHERE item_id = ? AND type = 'item.status_changed'
       AND json_extract(data, '$.status.new') = 'ready' ORDER BY seq DESC LIMIT 1`,
    )
    .get(id) as { at: string } | undefined;
  return row?.at ?? null;
}

const same = (a: string, b: string) =>
  a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/** The question each decision that an owner's answer wrote came from (DKT-570). */
function answeredQuestions(db: Db, decisions: readonly { id: string }[]): Map<string, string> {
  const rows = db.sqlite
    .prepare(
      `SELECT d.id, q.text FROM decision_records d JOIN questions q ON q.id = d.question_id
       WHERE d.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(decisions.map((d) => d.id))) as { id: string; text: string }[];
  return new Map(rows.map((row) => [row.id, row.text]));
}

export function settledQuestion(
  db: Db,
  deps: ServiceDeps,
  item: ItemRow,
  question: string,
): { matches: Match[]; next: string } | null {
  const matches: Match[] = [];
  // This preflight deliberately excludes label decisions: the producer settled
  // its source scope to project, epic and ticket records.
  // An epic's tickets' answers apply to those tickets only (DKT-570).
  const decisions = inScopeOf(
    db,
    { ...item, labels: [] },
    { ticketAnswers: false, forAgent: true },
  );
  const asked = answeredQuestions(db, decisions);
  for (const decision of decisions) {
    // DKT-90: a relayed owner instruction is unconfirmed for every agent until
    // the owner confirms it, even though its record is active.
    if (decision.provenance === 'relayed' && decision.authority !== 'owner') continue;
    // DKT-570: an answer settles the same question only. Its record repeats the question, so
    // the loose match below would refuse every question that shares a few of its words.
    const answered = asked.get(decision.id);
    const passage =
      answered === undefined
        ? matchingPassage(question, decision.decision_md)
        : same(answered, question)
          ? answered
          : null;
    if (!passage) continue;
    matches.push({
      kind: 'decision',
      id: decision.id,
      title: safeText(decision.title, 120),
      excerpt: safeText(passage, 240),
    });
    if (matches.length === 3) break;
  }
  // A Ready transition freezes which planning version was approved for this
  // preflight. Later edits cannot be cited as a settled design by accident.
  for (const sourceId of [item.id, item.epic_id].filter((id): id is string => !!id)) {
    if (matches.length === 3) break;
    const cutoff = readyAt(db, sourceId);
    if (!cutoff) continue;
    const docs = db.sqlite
      .prepare(
        `SELECT d.name, v.id, v.version_no, v.path FROM documents d
       JOIN document_versions v ON v.document_id = d.id
       WHERE d.item_id = ? AND d.kind = 'planning' AND v.created_at <= ?
         AND (v.mime = 'text/markdown' OR d.name LIKE '%.md') AND v.size <= 65536
         AND v.version_no = (SELECT max(x.version_no) FROM document_versions x
           WHERE x.document_id = d.id AND x.created_at <= ?)
       ORDER BY CASE d.name WHEN 'spec.md' THEN 0 WHEN 'plan.md' THEN 1 ELSE 2 END,
         d.name LIMIT 12`,
      )
      .all(sourceId, cutoff, cutoff) as {
      name: string;
      id: string;
      version_no: number;
      path: string;
    }[];
    for (const doc of docs) {
      let body: string;
      try {
        body = readFileSync(join(deps.config.paths.docs, doc.path), 'utf8');
      } catch {
        continue;
      }
      const passage = matchingPassage(question, body);
      if (!passage) continue;
      matches.push({
        kind: 'approved_design',
        id: doc.id,
        title: safeText(`${sourceId} ${doc.name} v${doc.version_no}`, 120),
        excerpt: safeText(passage, 240),
      });
      if (matches.length === 3) break;
    }
  }
  return matches.length
    ? {
        matches,
        next: 'Read the cited source. If a choice remains, retry with a narrower question.',
      }
    : null;
}
