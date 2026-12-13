import type { EpicHeadline, EpicListHeadline } from '@docket/shared';
import type { ReadContext } from './contracts.js';
import { epicEdges } from './epic-edges.js';
import {
  readHeadlineFacts,
  type HeadlineFact,
  type HeadlineReadOptions,
} from './epic-headline-facts.js';
import { buildEpicHeadlineRows } from './epic-headline-rows.js';
import { classifyEpic } from './epic-headline.js';
import {
  epicWaitReason,
  PROBLEM_HEADLINE_TITLES,
  PROBLEM_HANDLER_WORDS,
  LATER_OWNER_STEP_DETAIL,
  EPIC_HEADLINE_WORDS,
} from './headline-words.js';
import { PROBLEM_RESOLVERS } from './needs-you-routing.js';
import { BlockIndex } from './model.js';

const itemPath = (id: string) => `/items/${encodeURIComponent(id)}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function releaseStep(fact: HeadlineFact): boolean {
  try {
    const steps = JSON.parse(fact.item.owner_steps ?? '[]') as { kind?: string }[];
    return steps.some((step) => step.kind === 'release_review');
  } catch {
    return false;
  }
}

function localHeadline(fact: HeadlineFact, waitingCount: number): EpicHeadline {
  const { item, workflowState: state, rollup } = fact;
  const question = fact.questions.find((q) => !q.answered_at);
  const ticketQuestions = fact.questions.filter((q) => !q.answered_at && q.item_id !== item.id);
  const packet = [...(fact.packetByItem?.values() ?? [])][0];
  const activeTickets = fact.children.filter((child) =>
    ['progress', 'review'].includes(child.status),
  ).length;
  const signals: string[] = [];
  const replacements: Record<string, string> = {
    '3 tickets in progress': `${plural(activeTickets, 'ticket')} in progress`,
    '1 ticket in progress': `${plural(activeTickets, 'ticket')} in progress`,
    '7 tickets are planned': `${plural(fact.children.length, 'ticket')} are planned`,
    '1 ticket still needs': `${plural(fact.unshaped, 'ticket')} still needs`,
    '2 things to check': `${plural(packet?.to_verify ?? 0, 'thing')} to check`,
    '2 open points': plural(rollup.counts.known_gap, 'open point'),
    '2 bugs': plural(fact.release.open_bugs.length, 'bug'),
    '1 epic waits': `${plural(waitingCount, 'epic')} waits`,
    'Two tickets need': `${plural(ticketQuestions.length, 'ticket')} need`,
  };
  if (item.status === 'done') signals.push('done');
  if (item.status === 'canceled') signals.push('canceled');
  if (fact.pause) {
    signals.push('projpause');
    replacements.Gameflow = item.project_key;
    replacements['Finish the CI cleanup first.'] = fact.pause.reason;
  }
  if (question?.item_id === item.id) {
    signals.push(releaseStep(fact) ? 'goahead' : item.status === 'planning' ? 'planq' : 'tq');
    replacements['Which header layout should agents build?'] = question.text;
  } else if (ticketQuestions.length) signals.push('tq');
  if (rollup.counts.known_gap) signals.push('gaps');
  if (rollup.counts.packet) signals.push('review');
  if (fact.release.status === 'canceled' && item.status !== 'canceled') signals.push('failed');
  if (fact.unshaped) signals.push('unshaped');
  if (fact.stalled) signals.push(waitingCount ? 'alone' : 'nobody');
  switch (state?.substatus) {
    case 'idea':
      signals.push('idea');
      break;
    case 'requested':
      signals.push('asked');
      break;
    case 'shaping':
    case 'breakdown':
    case 'verify':
      signals.push('planning');
      break;
    case 'awaiting_approval':
      signals.push('approve');
      break;
    case 'approved':
      signals.push('tickets');
      break;
    case 'owner_review':
      signals.push('review');
      break;
    case 'release_checks':
      signals.push('checks');
      break;
    case 'fixing_findings':
      signals.push('fixing');
      break;
    case 'promoting':
      signals.push('golive');
      break;
    case 'promote_failed':
      signals.push('failed');
      break;
    case 'postmortem_pending':
      signals.push('accepted');
      break;
  }
  if (['progress', 'review'].includes(item.status)) signals.push('building');
  if (item.status === 'ready') signals.push('ready');
  if (item.status === 'planning') signals.push('idea');
  return classifyEpic({
    signals,
    status: item.status,
    activeAgent: fact.activeAgent,
    ownerAsk: !!question || rollup.counts.known_gap > 0 || rollup.counts.packet > 0,
    actionHref: question
      ? itemPath(question.item_id)
      : signals.includes('review')
        ? `/review/${encodeURIComponent(item.id)}`
        : undefined,
    replacements,
  });
}

function sharedReleaseQuestion(
  blockers: readonly string[],
  facts: ReadonlyMap<string, HeadlineFact>,
  answered: boolean,
): string | null {
  if (blockers.length < 2 || !blockers.every((id) => releaseStep(facts.get(id)!))) return null;
  for (const holder of blockers) {
    const question = facts
      .get(holder)
      ?.questions.find(
        (q) =>
          Boolean(q.answered_at) === answered &&
          blockers.every((id) =>
            (q.text.match(/[A-Za-z][A-Za-z0-9]*-\d+/g) ?? ([] as string[])).includes(id),
          ),
      );
    if (question) return holder;
  }
  return null;
}

/** Follow uncleared blocks edges to their holder; the visited path bounds old malformed loops. */
export function epicHeadlines(
  context: ReadContext,
  epicIds: readonly string[],
  options?: HeadlineReadOptions,
): ReadonlyMap<string, EpicHeadline> {
  // DKT-528 moves the Work and Roadmap calls below their existing fact reads.
  if (!options || !epicIds.length) return new Map();
  const { facts, edges, index, titles } = readHeadlineFacts(context, epicIds, options);
  const blockers = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.cleared) continue;
    if (facts.has(edge.from)) {
      const outgoing = dependents.get(edge.from) ?? [];
      outgoing.push(edge.to);
      dependents.set(edge.from, outgoing);
    }
    if (facts.has(edge.from) && facts.has(edge.to)) {
      const incoming = blockers.get(edge.to) ?? [];
      incoming.push(edge.from);
      blockers.set(edge.to, incoming);
    }
  }
  for (const values of [...blockers.values(), ...dependents.values()]) values.sort();
  const memo = new Map<string, EpicHeadline>();
  const resolving = new Set<string>();
  const resolve = (id: string): EpicHeadline => {
    const cached = memo.get(id);
    if (cached) return cached;
    if (resolving.has(id))
      return classifyEpic({ signals: ['loop'], atEpic: id, replacements: { 'GF-233': id } });
    resolving.add(id);
    const fact = facts.get(id)!;
    const own = localHeadline(fact, dependents.get(id)?.length ?? 0);
    const upstream = blockers.get(id) ?? [];
    let result = own;
    if (
      upstream.length &&
      own.verdict !== 'needs_you' &&
      !['done', 'canceled', 'projpause'].includes(own.state)
    ) {
      const resolved = upstream.map((blocker) => ({ id: blocker, headline: resolve(blocker) }));
      const one = sharedReleaseQuestion(upstream, facts, false);
      const asked = resolved.find(({ headline }) => headline.verdict === 'needs_you');
      const canceled = resolved.find(
        ({ id: blocker }) => facts.get(blocker)?.item.status === 'canceled',
      );
      const stuck = resolved.find(({ headline }) => headline.verdict === 'stuck');
      const answered = !!sharedReleaseQuestion(upstream, facts, true);
      if (one || asked) {
        const holder = one ?? asked!.headline.at_epic ?? asked!.id;
        const group = one ? upstream : [holder];
        const display = group
          .map((blocker) => {
            const item = facts.get(blocker)!.item;
            return item.project_key === fact.item.project_key
              ? blocker
              : `${blocker} ${item.title} (${item.project_key})`;
          })
          .join(' and ');
        result = classifyEpic({
          signals: ['gf215'],
          atEpic: holder,
          actionHref: asked?.headline.action?.href ?? itemPath(holder),
          replacements: {
            'two finished epics': one ? 'two finished epics' : display,
            'GF-538 and GF-539': display,
            'GF-538': holder,
            'GF-539': group[1] ?? holder,
            ...(one ? {} : { 'One answer covers both.': '' }),
          },
        });
      } else if (canceled || stuck) {
        const holder = canceled?.id ?? stuck!.headline.at_epic ?? stuck!.id;
        const kind =
          canceled || stuck?.headline.state === 'cancelled'
            ? 'cancelled'
            : stuck?.headline.state === 'loop'
              ? 'loop'
              : 'nobody';
        result = classifyEpic({
          signals: [kind],
          atEpic: holder,
          actionHref: kind === 'nobody' ? itemPath(holder) : undefined,
          replacements: { 'GF-102': holder, 'GF-230': holder, 'GF-233': holder },
        });
      } else if (answered) {
        result = classifyEpic({
          signals: ['gf215b'],
          atEpic: upstream[0],
          replacements: { 'GF-538 and GF-539': upstream.join(' and ') },
        });
      } else {
        const holder = resolved[0]!.headline.at_epic ?? resolved[0]!.id;
        const target = facts.get(holder)!;
        const done = target.children.filter((child) => child.status === 'done').length;
        const display = `${holder} ${target.item.title}${target.item.project_key === fact.item.project_key ? '' : ` (${target.item.project_key})`}`;
        result = classifyEpic({
          signals: ['waits'],
          ordinaryWait: true,
          atEpic: holder,
          replacements: {
            'GF-233 Assets': display,
            'GF-233': holder,
            '6 of 10': `${done} of ${target.children.length}`,
          },
        });
      }
    }
    const waitingEpics = dependents.get(id) ?? [];
    const rows = buildEpicHeadlineRows({
      epicId: id,
      rollup: fact.rollup,
      problems: fact.problems,
      waitingEpics,
      packetByItem: fact.packetByItem,
      urgencyByItem: new Map(
        fact.rollup.rows.map((row) => [row.item_id, index.unblocks(row.item_id).length]),
      ),
    });
    result = {
      ...result,
      owner_rows: rows.owner_rows,
      counts: rows.counts,
      entries: {
        ...rows.entries,
        later: rows.entries.later.map((row) => ({
          ...row,
          text: `${row.text.trim()} ${LATER_OWNER_STEP_DETAIL}`,
        })),
        problems: rows.entries.problems.map((row) => {
          const problem = fact.problems.find(
            (candidate) =>
              candidate.item_id === row.item_id &&
              candidate.reason === row.text &&
              !candidate.acknowledged,
          )!;
          return {
            target: row.item_id,
            title: PROBLEM_HEADLINE_TITLES[problem.kind],
            text: PROBLEM_HANDLER_WORDS[PROBLEM_RESOLVERS[problem.kind][0]],
          };
        }),
        waiting_epics: rows.entries.waiting_epics.map((target) => ({
          target,
          title: titles.get(target) ?? target,
        })),
      },
    };
    resolving.delete(id);
    memo.set(id, result);
    return result;
  };
  return new Map(epicIds.filter((id) => facts.has(id)).map((id) => [id, resolve(id)]));
}

export function listHeadline(headline: EpicHeadline): EpicListHeadline {
  const { verdict, text, at_epic } = headline;
  const listVerdict = verdict === 'needs_you' && at_epic ? EPIC_HEADLINE_WORDS.waits : headline;
  return {
    verdict: listVerdict.verdict,
    verdict_word: listVerdict.verdict_word,
    text,
    ...(at_epic ? { at_epic } : {}),
  };
}

/** Immediate wait reasons use the same words table as the headline. */
export function epicWaitReasons(
  context: ReadContext,
  epicIds: readonly string[],
): ReadonlyMap<string, ReadonlyMap<string | null, string>> {
  if (!epicIds.length) return new Map();
  const edges = epicEdges(context.db, {}, { index: new BlockIndex(context.db) });
  const wanted = new Set(epicIds);
  const blockers = edges.filter((edge) => !edge.cleared && wanted.has(edge.to));
  const ids = [...new Set(blockers.map((edge) => edge.from))];
  if (!ids.length) return new Map();
  const rows = context.db.sqlite
    .prepare(
      `SELECT e.id, e.status, count(t.id) AS total,
            sum(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS done
     FROM items e LEFT JOIN items t ON t.epic_id = e.id AND t.archived_at IS NULL
     WHERE e.id IN (SELECT value FROM json_each(?)) GROUP BY e.id`,
    )
    .all(JSON.stringify(ids)) as { id: string; status: string; total: number; done: number }[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const out = new Map<string, Map<string | null, string>>();
  for (const edge of blockers) {
    const row = byId.get(edge.from);
    if (!row) continue;
    const kind =
      row.status === 'canceled'
        ? 'cancelled'
        : blockers.some((other) => other.from === edge.to && other.to === edge.from)
          ? 'loop'
          : ['progress', 'review'].includes(row.status)
            ? 'building'
            : 'nobody';
    const reasons = out.get(edge.to) ?? new Map();
    reasons.set(edge.from, epicWaitReason(kind, { done: row.done, total: row.total }));
    out.set(edge.to, reasons);
  }
  return out;
}
