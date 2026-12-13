import type { EpicHeadline, EpicRollup, EpicRollupRow, Problem } from '@docket/shared';
import type { ReadContext } from './contracts.js';
import { epicEdges } from './epic-edges.js';
import type { BlockIndex } from './model.js';

type OwnerRow = EpicHeadline['owner_rows'][number];

export interface EpicHeadlineRowFacts {
  epicId: string;
  rollup: EpicRollup;
  problems: readonly Problem[];
  waitingEpics: readonly string[];
  /** Number of open items each ticket holds up. Ties use kind, then item ID. */
  urgencyByItem?: ReadonlyMap<string, number>;
}

export interface EpicHeadlineRowResult extends Pick<EpicHeadline, 'owner_rows' | 'counts'> {
  /** The existing roll-up and edge records backing the expandable counts. */
  entries: {
    later: OwnerRow[];
    problems: EpicRollupRow[];
    waiting_epics: string[];
  };
}

const ownerKindOrder: Record<string, number> = {
  packet: 0,
  question: 1,
  known_gap: 2,
  owner_step: 3,
};

function ownerRow(row: EpicRollupRow, tickets = 1): OwnerRow {
  const text =
    tickets === 1 ? row.text : `${row.text.replace(/[.!?]+$/, '')}, for ${tickets} tickets.`;
  return {
    target: row.item_id,
    text,
    action: { label: row.action_label, href: row.action_href },
    tickets,
  };
}

/** DKT-498: one epic's already-read facts; DKT-490 can use this across a batch. */
export function buildEpicHeadlineRows(facts: EpicHeadlineRowFacts): EpicHeadlineRowResult {
  const now: EpicRollupRow[] = [];
  const later: EpicRollupRow[] = [];
  for (const row of facts.rollup.rows) {
    if (row.kind === 'owner_step') {
      (row.when === 'now' ? now : later).push(row);
    } else if (row.kind === 'question' || row.kind === 'packet' || row.kind === 'known_gap') {
      now.push(row);
    }
  }

  // Only declared owner steps have a shared identity across tickets. Questions,
  // packets and open points remain separate because each has its own decision.
  const group = (rows: EpicRollupRow[]) => {
    const out: { source: EpicRollupRow; tickets: Set<string> }[] = [];
    const steps = new Map<string, (typeof out)[number]>();
    for (const row of rows) {
      const key =
        row.kind === 'owner_step' ? `${row.kind}\0${row.text}\0${row.action_label}` : null;
      const prior = key === null ? undefined : steps.get(key);
      if (prior) {
        prior.tickets.add(row.item_id);
      } else {
        const entry = { source: row, tickets: new Set([row.item_id]) };
        out.push(entry);
        if (key !== null) steps.set(key, entry);
      }
    }
    return out;
  };

  const nowGroups = group(now).sort((a, b) => {
    const urgency = (entry: typeof a) =>
      Math.max(0, ...[...entry.tickets].map((id) => facts.urgencyByItem?.get(id) ?? 0));
    return (
      urgency(b) - urgency(a) ||
      ownerKindOrder[a.source.kind]! - ownerKindOrder[b.source.kind]! ||
      a.source.item_id.localeCompare(b.source.item_id) ||
      a.source.text.localeCompare(b.source.text)
    );
  });
  const laterGroups = group(later).sort(
    (a, b) =>
      a.source.text.localeCompare(b.source.text) ||
      a.source.item_id.localeCompare(b.source.item_id),
  );
  const problemEntries = facts.rollup.rows.filter(
    (row) =>
      row.kind === 'problem' &&
      facts.problems.some(
        (problem) =>
          problem.item_id === row.item_id && problem.reason === row.text && !problem.acknowledged,
      ),
  );
  const waitingEpics = [...new Set(facts.waitingEpics)].sort();
  const owner_rows = nowGroups.map(({ source, tickets }) => ownerRow(source, tickets.size));
  const entries = {
    later: laterGroups.map(({ source, tickets }) => ownerRow(source, tickets.size)),
    problems: problemEntries,
    waiting_epics: waitingEpics,
  };
  return {
    owner_rows,
    counts: {
      later: entries.later.length,
      problems: entries.problems.length,
      waiting_epics: entries.waiting_epics.length,
    },
    entries,
  };
}

/** The epic page's narrow adapter. The roll-up and problems are read once by views.ts. */
export function epicHeadlineRows(
  context: ReadContext,
  epicId: string,
  rollup: EpicRollup,
  problems: readonly Problem[],
  index: BlockIndex,
): Pick<EpicHeadline, 'owner_rows' | 'counts'> {
  const waitingEpics = epicEdges(context.db, { epic: epicId }, { index })
    .filter((edge) => edge.from === epicId && !edge.cleared)
    .map((edge) => edge.to);
  const urgencyByItem = new Map(
    rollup.rows.map((row) => [row.item_id, index.unblocks(row.item_id).length]),
  );
  const { owner_rows, counts } = buildEpicHeadlineRows({
    epicId,
    rollup,
    problems,
    waitingEpics,
    urgencyByItem,
  });
  return { owner_rows, counts };
}
