/**
 * Workflow switches (DKT-60 FR-101, FR-102, FR-103; DKT-57 guardrails,
 * Foundation; BUILD_SPEC §5.48): the seven owner settings the server reads
 * from a project's saved Workflow notes. Prose isn't read: only a fixed block
 *
 * ```
 * ## Switches
 * - Ready authority: producer
 * - Solo mode: off
 * - Epic run cap: 4
 * - Review environment: merge
 * - Promote command: none
 * - Smoke command: none
 * - Production updates: agents
 * ```
 *
 * Only the owner saves Workflow notes (agents propose), so a value read here
 * was set by the owner. The server, the Workflow notes editor and the tests
 * share this parser; `server/src/domain/workflow-switches.ts` resolves it for
 * a project. Shared contract file (DKT-63).
 *
 * Rules:
 * - Only lines under the first `## Switches` heading count, up to the next
 *   heading. Keys match without regard to case; unknown keys are ignored; the
 *   first line for a key wins.
 * - No notes (none, or only whitespace): owner-only defaults (owner, off,
 *   configured epic run cap, and owner production updates).
 * - Notes without the block: Docket's default (producer, off, 4, agents).
 * - A block without a key: that key takes Docket's default.
 * - A value that can't be read: the strict default for that key, and the
 *   line is listed in `unreadable` (Problem `workflow_switch_unreadable`).
 */

export const SWITCH_KEYS = [
  'ready_authority',
  'solo_mode',
  'epic_run_cap',
  'review_env',
  'promote_command',
  'smoke_command',
  'production_updates',
] as const;
export type SwitchKey = (typeof SWITCH_KEYS)[number];

/** Who may move work to Ready: only the owner, or also the producer, or also planners. */
export const READY_AUTHORITIES = ['owner', 'producer', 'planners'] as const;
export type ReadyAuthority = (typeof READY_AUTHORITIES)[number];

export const SOLO_MODES = ['off', 'on'] as const;
export type SoloMode = (typeof SOLO_MODES)[number];
export type ProductionUpdates = 'owner' | 'agents';

/** The epic run cap is a whole number in this range. */
export const EPIC_RUN_CAP_RANGE = { min: 1, max: 20 } as const;

/** The epic run cap when nothing else sets it (config `DOCKET_EPIC_RUN_CAP` overrides it with no notes). */
export const DEFAULT_EPIC_RUN_CAP = 4;

/** How each key is written in the notes. */
export const SWITCH_LABELS: Record<SwitchKey, string> = {
  ready_authority: 'Ready authority',
  solo_mode: 'Solo mode',
  epic_run_cap: 'Epic run cap',
  review_env: 'Review environment',
  promote_command: 'Promote command',
  smoke_command: 'Smoke command',
  production_updates: 'Production updates',
};

export const SWITCHES_HEADING = '## Switches';

export interface WorkflowSwitches {
  ready_authority: ReadyAuthority;
  solo_mode: SoloMode;
  epic_run_cap: number;
  review_env: string;
  promote_command: string | null;
  smoke_command: string | null;
  production_updates: ProductionUpdates;
}

/** The strict default: no notes, or a value the parser can't read. */
export const STRICT_SWITCHES: Readonly<WorkflowSwitches> = {
  ready_authority: 'owner',
  solo_mode: 'off',
  epic_run_cap: DEFAULT_EPIC_RUN_CAP,
  review_env: 'merge',
  promote_command: null,
  smoke_command: null,
  production_updates: 'owner',
};

/** Docket's default notes (DKT-53): notes without a block, or a key missing from it. */
export const DOCKET_DEFAULT_SWITCHES: Readonly<WorkflowSwitches> = {
  ready_authority: 'producer',
  solo_mode: 'off',
  epic_run_cap: DEFAULT_EPIC_RUN_CAP,
  review_env: 'merge',
  promote_command: null,
  smoke_command: null,
  production_updates: 'agents',
};

/**
 * Where a switch's value came from:
 * - `notes`: read from the block;
 * - `default`: the block has no line for it, so Docket's default;
 * - `no_block`: the notes have no Switches block, so Docket's default;
 * - `no_notes`: the project has no notes, so the owner-only default
 *   (the epic run cap from config);
 * - `unreadable`: its line couldn't be read, so the strict default.
 */
export const SWITCH_SOURCES = ['notes', 'default', 'no_block', 'no_notes', 'unreadable'] as const;
export type SwitchSource = (typeof SWITCH_SOURCES)[number];

export interface SwitchReading<V> {
  value: V;
  source: SwitchSource;
  /** The line it was read from (1-based in the notes); absent unless `notes` or `unreadable`. */
  line?: { no: number; text: string };
}

export interface ParsedSwitches {
  /** `none`: no notes, or only whitespace. */
  notes: 'none' | 'present';
  /** Whether the notes have a `## Switches` heading. */
  block: boolean;
  ready_authority: SwitchReading<ReadyAuthority>;
  solo_mode: SwitchReading<SoloMode>;
  epic_run_cap: SwitchReading<number>;
  review_env: SwitchReading<string>;
  promote_command: SwitchReading<string | null>;
  smoke_command: SwitchReading<string | null>;
  production_updates: SwitchReading<ProductionUpdates>;
  /** Lines whose value couldn't be read, in note order. */
  unreadable: { key: SwitchKey; line_no: number; line: string }[];
}

export interface ParseSwitchesOptions {
  /** The configured epic run cap, used only when the project has no notes. Default 4. */
  epicRunCap?: number;
}

const HEADING_RE = /^\s{0,3}##\s+switches\s*#*\s*$/i;
const ANY_HEADING_RE = /^\s{0,3}#{1,6}(\s|$)/;
const LINE_RE = /^\s*(?:[-*+]\s+)?([^:]+?)\s*:\s*(.*?)\s*$/;

/** Lowercase, emphasis and code marks removed, spaces collapsed. */
const plain = (s: string) => s.replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

const KEY_BY_TEXT = new Map<string, SwitchKey>(
  SWITCH_KEYS.map((k) => [SWITCH_LABELS[k].toLowerCase(), k]),
);

const hasControlChar = (value: string) =>
  [...value].some((character) => character.charCodeAt(0) < 32);

function readValue(key: SwitchKey, raw: string): WorkflowSwitches[SwitchKey] | undefined {
  if (key === 'review_env') {
    const value = raw.trim();
    return value && value.length <= 100 && !hasControlChar(value)
      ? value.toLowerCase() === 'merge'
        ? 'merge'
        : value
      : undefined;
  }
  if (key === 'promote_command' || key === 'smoke_command') {
    const value = raw.trim();
    if (value.toLowerCase() === 'none') return null;
    return value && value.length <= 1000 && !hasControlChar(value) ? value : undefined;
  }
  const v = plain(raw).replace(/[.;,]+$/, '');
  if (key === 'ready_authority')
    return (READY_AUTHORITIES as readonly string[]).includes(v) ? (v as ReadyAuthority) : undefined;
  if (key === 'solo_mode')
    return (SOLO_MODES as readonly string[]).includes(v) ? (v as SoloMode) : undefined;
  if (key === 'production_updates') return v === 'owner' || v === 'agents' ? v : undefined;
  if (!/^\d+$/.test(v)) return undefined;
  const n = Number(v);
  return n >= EPIC_RUN_CAP_RANGE.min && n <= EPIC_RUN_CAP_RANGE.max ? n : undefined;
}

/** Read the switches from a project's saved Workflow notes (null: the project has none). */
export function parseSwitches(
  notes: string | null | undefined,
  opts: ParseSwitchesOptions = {},
): ParsedSwitches {
  if (notes === null || notes === undefined || notes.trim() === '') {
    return {
      notes: 'none',
      block: false,
      ready_authority: { value: STRICT_SWITCHES.ready_authority, source: 'no_notes' },
      solo_mode: { value: STRICT_SWITCHES.solo_mode, source: 'no_notes' },
      epic_run_cap: { value: opts.epicRunCap ?? DEFAULT_EPIC_RUN_CAP, source: 'no_notes' },
      review_env: { value: 'merge', source: 'no_notes' },
      promote_command: { value: null, source: 'no_notes' },
      smoke_command: { value: null, source: 'no_notes' },
      production_updates: { value: 'owner', source: 'no_notes' },
      unreadable: [],
    };
  }
  const lines = notes.split(/\r?\n/);
  const start = lines.findIndex((l) => HEADING_RE.test(l));
  if (start === -1) {
    return {
      notes: 'present',
      block: false,
      ready_authority: { value: DOCKET_DEFAULT_SWITCHES.ready_authority, source: 'no_block' },
      solo_mode: { value: DOCKET_DEFAULT_SWITCHES.solo_mode, source: 'no_block' },
      epic_run_cap: { value: DOCKET_DEFAULT_SWITCHES.epic_run_cap, source: 'no_block' },
      review_env: { value: 'merge', source: 'no_block' },
      promote_command: { value: null, source: 'no_block' },
      smoke_command: { value: null, source: 'no_block' },
      production_updates: { value: 'agents', source: 'no_block' },
      unreadable: [],
    };
  }
  const found: Partial<Record<SwitchKey, SwitchReading<WorkflowSwitches[SwitchKey]>>> = {};
  const unreadable: ParsedSwitches['unreadable'] = [];
  let inFence = false;
  for (let i = start + 1; i < lines.length; i++) {
    const text = lines[i]!;
    if (/^\s*(```|~~~)/.test(text)) inFence = !inFence;
    if (!inFence && ANY_HEADING_RE.test(text)) break;
    const m = LINE_RE.exec(text);
    if (!m) continue;
    const key = KEY_BY_TEXT.get(plain(m[1]!));
    if (!key || found[key]) continue;
    const line = { no: i + 1, text: text.trim() };
    const value = readValue(key, m[2]!);
    if (value === undefined) {
      found[key] = { value: STRICT_SWITCHES[key], source: 'unreadable', line };
      unreadable.push({ key, line_no: line.no, line: line.text });
    } else {
      found[key] = { value, source: 'notes', line };
    }
  }
  const pick = <K extends SwitchKey>(key: K): SwitchReading<WorkflowSwitches[K]> =>
    (found[key] as SwitchReading<WorkflowSwitches[K]> | undefined) ?? {
      value: DOCKET_DEFAULT_SWITCHES[key],
      source: 'default',
    };
  return {
    notes: 'present',
    block: true,
    ready_authority: pick('ready_authority'),
    solo_mode: pick('solo_mode'),
    epic_run_cap: pick('epic_run_cap'),
    review_env: pick('review_env'),
    promote_command: pick('promote_command'),
    smoke_command: pick('smoke_command'),
    production_updates: pick('production_updates'),
    unreadable,
  };
}

/** The values alone. */
export function switchValues(p: ParsedSwitches): WorkflowSwitches {
  return {
    ready_authority: p.ready_authority.value,
    solo_mode: p.solo_mode.value,
    epic_run_cap: p.epic_run_cap.value,
    review_env: p.review_env.value,
    promote_command: p.promote_command.value,
    smoke_command: p.smoke_command.value,
    production_updates: p.production_updates.value,
  };
}

/** The block as the notes carry it, for a proposal that adds it (FR-102). */
export function switchesBlock(
  s: Pick<
    WorkflowSwitches,
    'ready_authority' | 'solo_mode' | 'epic_run_cap'
  > = DOCKET_DEFAULT_SWITCHES,
): string {
  return [
    SWITCHES_HEADING,
    `- ${SWITCH_LABELS.ready_authority}: ${s.ready_authority}`,
    `- ${SWITCH_LABELS.solo_mode}: ${s.solo_mode}`,
    `- ${SWITCH_LABELS.epic_run_cap}: ${s.epic_run_cap}`,
    `- ${SWITCH_LABELS.production_updates}: ${DOCKET_DEFAULT_SWITCHES.production_updates}`,
  ].join('\n');
}

/** What the `rules:` line says with no notes (FR-105). */
export const RULES_NONE = 'none · owner-only defaults apply';

/**
 * The text after `rules: ` in `get_context` and under the Workflow notes
 * editor (FR-103): the switches and where they came from. For example
 * `Workflow notes v3 · Ready by producer · solo off · epic run cap 4 · production updates agents`.
 */
export function rulesLine(p: ParsedSwitches, notesVersion?: number | null): string {
  if (p.notes === 'none') return RULES_NONE;
  const mark = (r: SwitchReading<unknown>) =>
    r.source === 'default'
      ? ' (default)'
      : r.source === 'unreadable'
        ? ` (line ${r.line!.no} unreadable)`
        : '';
  const head = notesVersion ? `Workflow notes v${notesVersion}` : 'Workflow notes';
  return [
    p.block ? head : `${head}, no Switches block: Docket defaults`,
    `Ready by ${p.ready_authority.value}${mark(p.ready_authority)}`,
    `solo ${p.solo_mode.value}${mark(p.solo_mode)}`,
    `epic run cap ${p.epic_run_cap.value}${mark(p.epic_run_cap)}`,
    `production updates ${p.production_updates.value}${mark(p.production_updates)}`,
  ].join(' · ');
}
