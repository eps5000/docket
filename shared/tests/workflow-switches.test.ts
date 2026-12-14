/**
 * The Workflow switches parser (DKT-60 FR-101, FR-102, FR-103; DKT-57
 * guardrails.md, Foundation tests): every value, the defaults, notes with no
 * block, no notes, unreadable values, and the `rules:` line.
 */
import { describe, expect, it } from 'vitest';
import {
  DOCKET_DEFAULT_SWITCHES,
  RULES_NONE,
  STRICT_SWITCHES,
  parseSwitches,
  rulesLine,
  switchValues,
  switchesBlock,
} from '../src/index.js';

const notes = (...block: string[]) =>
  [
    '# Workflow (Docket default 1.0)',
    '',
    'Some prose.',
    '',
    ...block,
    '',
    '## Planning',
    'More.',
  ].join('\n');

describe('parseSwitches: values', () => {
  it('reads Production updates and applies strict owner and Docket owner defaults', () => {
    expect(parseSwitches(null).production_updates.value).toBe('owner');
    expect(parseSwitches(notes('## Switches')).production_updates.value).toBe('owner');
    expect(
      parseSwitches(notes('## Switches', '- Production updates: owner')).production_updates.value,
    ).toBe('owner');
    expect(
      parseSwitches(notes('## Switches', '- Production updates: agents')).production_updates.value,
    ).toBe('agents');
    const unreadable = parseSwitches(notes('## Switches', '- Production updates: maybe'));
    expect(unreadable.production_updates.value).toBe('owner');
    expect(unreadable.unreadable.map((x) => x.key)).toContain('production_updates');
  });
  it('reads a named review environment and owner-supplied commands', () => {
    const p = parseSwitches(
      notes(
        '## Switches',
        '- Review environment: shared Dev',
        '- Promote command: flagctl enable GF-40',
        '- Smoke command: check-release GF-40',
      ),
    );
    expect(p.review_env.value).toBe('shared Dev');
    expect(p.promote_command.value).toBe('flagctl enable GF-40');
    expect(p.smoke_command.value).toBe('check-release GF-40');
  });

  it('has an inert release default, including when the block omits release keys', () => {
    for (const input of [null, '# Notes', notes('## Switches', '- Solo mode: off')]) {
      const p = parseSwitches(input);
      expect([p.review_env.value, p.promote_command.value, p.smoke_command.value]).toEqual([
        'merge',
        null,
        null,
      ]);
    }
  });

  it('treats unreadable release settings as inert and reports their lines', () => {
    const p = parseSwitches(
      notes('## Switches', '- Review environment:', '- Promote command:   ', '- Smoke command:   '),
    );
    expect([p.review_env.value, p.promote_command.value, p.smoke_command.value]).toEqual([
      'merge',
      null,
      null,
    ]);
    expect(p.unreadable.map((line) => line.key)).toEqual([
      'review_env',
      'promote_command',
      'smoke_command',
    ]);
  });
  it.each(['owner', 'producer', 'planners'] as const)('reads Ready authority: %s', (v) => {
    const p = parseSwitches(notes('## Switches', `- Ready authority: ${v}`));
    expect(p.ready_authority).toEqual({
      value: v,
      source: 'notes',
      line: { no: 6, text: `- Ready authority: ${v}` },
    });
    expect(p.unreadable).toEqual([]);
  });

  it.each(['off', 'on'] as const)('reads Solo mode: %s', (v) => {
    expect(parseSwitches(notes('## Switches', `- Solo mode: ${v}`)).solo_mode).toMatchObject({
      value: v,
      source: 'notes',
    });
  });

  it.each([1, 4, 20])('reads Epic run cap: %i', (n) => {
    expect(parseSwitches(notes('## Switches', `- Epic run cap: ${n}`)).epic_run_cap).toMatchObject({
      value: n,
      source: 'notes',
    });
  });

  it('reads the whole shipped block (producer, off, 4)', () => {
    const p = parseSwitches(notes(switchesBlock()));
    expect(p.block).toBe(true);
    expect(switchValues(p)).toEqual(DOCKET_DEFAULT_SWITCHES);
    expect([p.ready_authority, p.solo_mode, p.epic_run_cap].map((r) => r.source)).toEqual([
      'notes',
      'notes',
      'notes',
    ]);
  });

  it('matches keys and values without regard to case, bullets, emphasis or a trailing full stop', () => {
    const p = parseSwitches(
      notes(
        '## SWITCHES',
        '* READY AUTHORITY: Planners.',
        'solo mode:   ON',
        '+ **Epic run cap**: `7`',
      ),
    );
    expect(switchValues(p)).toEqual({
      review_env: 'merge',
      promote_command: null,
      smoke_command: null,
      ready_authority: 'planners',
      solo_mode: 'on',
      epic_run_cap: 7,
      production_updates: 'owner',
    });
  });
});

describe('parseSwitches: defaults', () => {
  it('no notes, empty notes or only whitespace: owner-only defaults, the cap from config', () => {
    for (const none of [null, undefined, '', '  \n\t\n']) {
      const p = parseSwitches(none, { epicRunCap: 6 });
      expect(p.notes).toBe('none');
      expect(p.block).toBe(false);
      expect(switchValues(p)).toEqual({ ...STRICT_SWITCHES, epic_run_cap: 6 });
      expect(p.ready_authority.source).toBe('no_notes');
      expect(p.unreadable).toEqual([]);
    }
    expect(parseSwitches(null).epic_run_cap.value).toBe(4);
  });

  it("notes without a Switches block: Docket's default (producer, off, 4)", () => {
    const p = parseSwitches('# Gameflow workflow\n\nThe producer readies work.\n', {
      epicRunCap: 9,
    });
    expect(p.notes).toBe('present');
    expect(p.block).toBe(false);
    expect(switchValues(p)).toEqual(DOCKET_DEFAULT_SWITCHES);
    expect(p.solo_mode.source).toBe('no_block');
  });

  it("a key missing from the block takes Docket's default, marked default", () => {
    const p = parseSwitches(notes('## Switches', '- Solo mode: on'));
    expect(p.ready_authority).toEqual({ value: 'producer', source: 'default' });
    expect(p.epic_run_cap).toEqual({ value: 4, source: 'default' });
    expect(p.solo_mode.value).toBe('on');
  });
});

describe('parseSwitches: unreadable values', () => {
  it.each([
    ['- Ready authority: anyone', 'ready_authority', 'owner'],
    ['- Ready authority:', 'ready_authority', 'owner'],
    ['- Solo mode: sometimes', 'solo_mode', 'off'],
    ['- Epic run cap: 0', 'epic_run_cap', 4],
    ['- Epic run cap: 21', 'epic_run_cap', 4],
    ['- Epic run cap: four', 'epic_run_cap', 4],
    ['- Epic run cap: 2.5', 'epic_run_cap', 4],
  ] as const)('%s takes the strict default and is listed with its line', (line, key, value) => {
    const p = parseSwitches(notes('## Switches', line));
    expect(p[key]).toEqual({ value, source: 'unreadable', line: { no: 6, text: line } });
    expect(p.unreadable).toEqual([{ key, line_no: 6, line }]);
  });

  it('an unreadable value never falls back to the producer default', () => {
    const p = parseSwitches(notes('## Switches', '- Ready authority: planner'));
    expect(p.ready_authority.value).toBe('owner');
  });
});

describe('parseSwitches: what counts', () => {
  it('only lines under the first Switches heading count', () => {
    const p = parseSwitches(
      [
        '- Ready authority: planners',
        '## Switches',
        '- Solo mode: on',
        '## Switches',
        '- Ready authority: owner',
        '- Epic run cap: 9',
      ].join('\n'),
    );
    expect(p.solo_mode.value).toBe('on');
    expect(p.ready_authority).toEqual({ value: 'producer', source: 'default' });
    expect(p.epic_run_cap).toEqual({ value: 4, source: 'default' });
  });

  it('the block ends at the next heading of any level', () => {
    const p = parseSwitches(
      notes('## Switches', '- Solo mode: on', '### Notes', '- Epic run cap: 9'),
    );
    expect(p.epic_run_cap.source).toBe('default');
  });

  it('a heading inside a code fence in the block does not end it', () => {
    const p = parseSwitches(
      notes('## Switches', '```', '# not a heading', '```', '- Epic run cap: 3'),
    );
    expect(p.epic_run_cap.value).toBe(3);
  });

  it('unknown keys and prose are ignored, with no unreadable entry', () => {
    const p = parseSwitches(
      notes('## Switches', 'Edit these lines only.', '- Review mode: strict', '- Solo mode: off'),
    );
    expect(p.unreadable).toEqual([]);
    expect(p.solo_mode.source).toBe('notes');
  });

  it('the first line for a key wins', () => {
    const p = parseSwitches(notes('## Switches', '- Solo mode: on', '- Solo mode: off'));
    expect(p.solo_mode).toMatchObject({ value: 'on', line: { no: 6 } });
  });

  it('reads Windows line endings', () => {
    const p = parseSwitches('## Switches\r\n- Solo mode: on\r\n- Epic run cap: 2\r\n');
    expect(switchValues(p)).toEqual({
      review_env: 'merge',
      promote_command: null,
      smoke_command: null,
      ready_authority: 'producer',
      solo_mode: 'on',
      epic_run_cap: 2,
      production_updates: 'owner',
    });
  });
});

describe('rulesLine (the always-kept rules: line)', () => {
  it('no notes', () => {
    expect(rulesLine(parseSwitches(null), null)).toBe('none · owner-only defaults apply');
    expect(RULES_NONE).toBe('none · owner-only defaults apply');
  });

  it('a full block', () => {
    expect(rulesLine(parseSwitches(notes(switchesBlock())), 3)).toBe(
      'Workflow notes v3 · Ready by producer · solo off · epic run cap 4 · production updates owner',
    );
  });

  it('notes without a block', () => {
    expect(rulesLine(parseSwitches('# Notes\n'), 2)).toBe(
      'Workflow notes v2, no Switches block: Docket defaults · Ready by producer · solo off · epic run cap 4 · production updates owner',
    );
  });

  it('marks defaults and unreadable lines', () => {
    expect(rulesLine(parseSwitches(notes('## Switches', '- Solo mode: maybe')), 5)).toBe(
      'Workflow notes v5 · Ready by producer (default) · solo off (line 6 unreadable) · epic run cap 4 (default) · production updates owner (default)',
    );
  });
});

describe('switchesBlock', () => {
  it('writes the block the parser reads back', () => {
    expect(switchesBlock()).toBe(
      '## Switches\n- Ready authority: producer\n- Solo mode: off\n- Epic run cap: 4\n- Production updates: owner',
    );
    const custom = { ready_authority: 'owner', solo_mode: 'on', epic_run_cap: 12 } as const;
    expect(switchValues(parseSwitches(switchesBlock(custom)))).toEqual({
      ...custom,
      review_env: 'merge',
      promote_command: null,
      smoke_command: null,
      production_updates: 'owner',
    });
  });
});
