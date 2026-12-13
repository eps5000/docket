import { describe, expect, it } from 'vitest';
import type { EpicRollup, EpicRollupRow, Problem } from '@docket/shared';
import { buildEpicHeadlineRows } from '../../src/domain/epic-headline-rows.js';

const kinds = [
  'question',
  'packet',
  'owner_step',
  'known_gap',
  'problem',
  'outside_blocker',
  'partial_exit',
] as const;

function rollup(rows: EpicRollupRow[]): EpicRollup {
  return {
    rows,
    counts: Object.fromEntries(
      kinds.map((kind) => [kind, rows.filter((row) => row.kind === kind).length]),
    ) as EpicRollup['counts'],
  };
}

function row(
  kind: EpicRollupRow['kind'],
  item: string,
  text: string,
  extra: Partial<EpicRollupRow> = {},
): EpicRollupRow {
  return {
    kind,
    item_id: item,
    item_title: `Ticket ${item}`,
    text,
    action_label:
      kind === 'question' ? 'Answer' : kind === 'packet' ? 'Open packet' : 'View ticket',
    action_href: kind === 'packet' ? `/review/${item}` : `/items/${item}`,
    ...extra,
  };
}

describe('DKT-498 epic owner rows', () => {
  it('groups one future owner step on six tickets into one entry that names six tickets', () => {
    const rows = Array.from({ length: 6 }, (_, i) =>
      row('owner_step', `TST-${i + 1}`, 'Install the chat helper on your PC.', { when: 'coming' }),
    );
    const result = buildEpicHeadlineRows({
      epicId: 'TST-100',
      rollup: rollup(rows),
      problems: [],
      waitingEpics: [],
    });
    expect(result.owner_rows).toEqual([]);
    expect(result.counts.later).toBe(1);
    expect(result.entries.later).toEqual([
      expect.objectContaining({
        tickets: 6,
        text: 'Install the chat helper on your PC, for 6 tickets.',
      }),
    ]);
  });

  it('shows due rows first by urgency, then stable ticket order, with exact action destinations', () => {
    const source = rollup([
      row('known_gap', 'TST-4', 'Accept one open point.', {
        action_label: 'Review gap',
        action_href: '/items/TST-4?tab=details',
      }),
      row('question', 'TST-2', 'Which route?'),
      row('packet', 'TST-3', 'Review the page.'),
      row('question', 'TST-1', 'Which provider?'),
      row('owner_step', 'TST-5', 'Install later.', { when: 'coming' }),
    ]);
    const result = buildEpicHeadlineRows({
      epicId: 'TST-100',
      rollup: source,
      problems: [],
      waitingEpics: [],
      urgencyByItem: new Map([
        ['TST-3', 3],
        ['TST-2', 2],
        ['TST-4', 1],
        ['TST-1', 1],
      ]),
    });
    expect(result.owner_rows.map((x) => x.target)).toEqual(['TST-3', 'TST-2', 'TST-1', 'TST-4']);
    expect(result.owner_rows.map((x) => x.action.href)).toEqual([
      '/review/TST-3',
      '/items/TST-2',
      '/items/TST-1',
      '/items/TST-4?tab=details',
    ]);
    expect(result.counts.later).toBe(1);
    expect(result.owner_rows.every((x) => !x.text.includes('Install later'))).toBe(true);
    expect(
      buildEpicHeadlineRows({
        epicId: 'TST-100',
        rollup: rollup(source.rows.filter((x) => x.item_id !== 'TST-2')),
        problems: [],
        waitingEpics: [],
      }).owner_rows.some((x) => x.target === 'TST-2'),
    ).toBe(false);
  });

  it('counts only distinct live problems and waiting epics, with no zero entries', () => {
    const source = rollup([
      row('problem', 'TST-1', 'Two branches change the same files.', { resolver: 'producer' }),
      row('problem', 'TST-2', 'A ticket has waited longer than usual.', {
        resolver: 'coordinator',
      }),
      row('outside_blocker', 'TST-3', 'Other epic blocks this ticket'),
    ]);
    const problems = [
      { id: 'p1', item_id: 'TST-1', reason: source.rows[0]!.text, acknowledged: false },
      { id: 'p2', item_id: 'TST-2', reason: source.rows[1]!.text, acknowledged: false },
      { id: 'p3', item_id: 'TST-2', reason: 'Already handled', acknowledged: true },
    ] as Problem[];
    const result = buildEpicHeadlineRows({
      epicId: 'TST-100',
      rollup: source,
      problems,
      waitingEpics: ['TST-200', 'TST-200', 'TST-300'],
    });
    expect(result.counts).toEqual({ later: 0, problems: 2, waiting_epics: 2 });
    expect(result.entries.problems).toHaveLength(2);
    expect(result.entries.waiting_epics).toEqual(['TST-200', 'TST-300']);
    const empty = buildEpicHeadlineRows({
      epicId: 'TST-100',
      rollup: rollup([]),
      problems: [],
      waitingEpics: [],
    });
    expect(empty.counts).toEqual({ later: 0, problems: 0, waiting_epics: 0 });
    expect(empty.entries).toEqual({ later: [], problems: [], waiting_epics: [] });
  });
});
