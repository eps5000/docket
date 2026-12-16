/** DKT-443 host-only worker dispatch wire surface; it adds no MCP tool. */
import { z } from 'zod';

export const HOST_DISPATCH_ROUTES = [
  { method: 'GET', path: '/agent/dispatches/wait' },
  { method: 'POST', path: '/agent/dispatches/:id/claim' },
  { method: 'POST', path: '/agent/dispatches/:id/state' },
  { method: 'POST', path: '/agent/dispatches/:id/output' },
  { method: 'POST', path: '/agent/dispatches/:id/session' },
  { method: 'POST', path: '/agent/dispatches/:id/end' },
  // DKT-447: an agent's usage limit, under the reporting dispatch's lease.
  { method: 'POST', path: '/agent/dispatches/:id/limit' },
  { method: 'POST', path: '/agent/workers/heartbeat' },
  // DKT-757: every machine and the role agents to check, so the runner checks idle machines.
  { method: 'GET', path: '/agent/workers/machines' },
  { method: 'GET', path: '/agent/dispatches/:id/messages' },
  { method: 'GET', path: '/agent/dispatches/:id/brief' },
  { method: 'POST', path: '/agent/boxes/events' },
  // DKT-775: an SSH worker's remote worktree: reported, and asked about before its removal.
  { method: 'POST', path: '/agent/worktrees/events' },
  { method: 'POST', path: '/agent/worktrees/lookup' },
] as const;

/** DKT-775: why the runner keeps an SSH worker's worktree (the work check's reasons, and two more). */
export const WORKTREE_KEPT = [
  'uncommitted',
  'not_on_origin',
  'stash',
  'unfinished',
  'submodule',
  'worktree_missing',
  'origin_changed',
  'origin_unreachable',
  'agent_running',
  'unreadable',
] as const;
export type WorktreeKept = (typeof WORKTREE_KEPT)[number];

/**
 * DKT-750: a Docket instance's id, in every box name it makes: 8 lower-case base32 characters,
 * kept in the instance's secrets folder, which no backup holds (docs/decisions/DKT-750.md).
 */
export const BOX_INSTANCE = /^[a-z2-7]{8}$/;
/** Every box name the host routes take: the provider allows 63 characters. */
export const BOX_NAME = /^docket-[a-z0-9-]{1,56}$/;

/**
 * `docket-<instance>-<dispatch>`. The dispatch part is the ID without `dp_`, its letter case the
 * other way round from Docket's: an upper-case letter is lower case, a lower-case letter is `-`
 * and the letter, `_` is `--`. A real ID (a ULID) is so its ULID in lower case: 42 characters.
 * The runner keeps its own copy (tools/docket-chats/lib/workers/boxes.mjs).
 */
export function boxName(dispatchId: string, instance: string): string {
  const name = `docket-${instance}-${[...dispatchId.slice(3)]
    .map((one) =>
      one === '_'
        ? '--'
        : /[A-Z]/.test(one)
          ? one.toLowerCase()
          : /[a-z]/.test(one)
            ? `-${one}`
            : one,
    )
    .join('')}`;
  if (
    !/^dp_[A-Za-z0-9_]+$/.test(dispatchId) ||
    !BOX_INSTANCE.test(instance) ||
    !BOX_NAME.test(name)
  )
    throw new Error('Invalid box dispatch ID or Docket instance');
  return name;
}

/** The reverse of boxName, for this instance's names only: null for any other name. */
export function dispatchOfBox(name: string, instance: string): string | null {
  const prefix = `docket-${instance}-`;
  if (!BOX_INSTANCE.test(instance) || !name.startsWith(prefix)) return null;
  let id = 'dp_';
  const body = name.slice(prefix.length);
  for (let at = 0; at < body.length; at++) {
    const one = body[at]!;
    if (one !== '-') id += /[a-z]/.test(one) ? one.toUpperCase() : one;
    else if (body[at + 1] === '-' || /[a-z]/.test(body[at + 1] ?? '')) {
      id += body[at + 1] === '-' ? '_' : body[at + 1];
      at++;
    } else return null;
  }
  try {
    return boxName(id, instance) === name ? id : null;
  } catch {
    return null;
  }
}

/**
 * DKT-787: the runner's box presets (its providers.json), sent with the worker heartbeat as one
 * header an older Docket ignores: base64url JSON of an array, at most `header_chars` long (half of
 * Node's 16 KB for all of a request's headers). Docket keeps them, masked, as the local machine's
 * `box_presets` fact; Settings > Workers fills a box provider from one. Only these keys travel,
 * each within a saved box's bounds; the runner keeps its own copy (tools/docket-chats boxes.mjs).
 */
export const BOX_PRESET_HEADER = 'x-docket-runner-box-presets';
export const BOX_PRESET_KEYS = [
  'name',
  'provider',
  'create',
  'reach',
  'list',
  'delete',
  'setup',
  'stop',
  'stop_keeps_files',
  'target',
  'work_dir',
  'slots',
  'hourly_price_usd',
  'weekly_cap_usd',
] as const;
export const BOX_PRESET_LIMITS = { count: 10, header_chars: 8192 } as const;
const presetCommand = z.array(z.string().min(1).max(500)).min(1).max(30);
const presetAmount = z.number().finite().min(0).max(100000).optional();
/** One preset; any other key is dropped, and a value outside its bounds fails the whole preset. */
export const boxPresetSchema = z.object({
  name: z.string().min(1).max(60),
  provider: z.string().min(1).max(100),
  create: presetCommand,
  reach: presetCommand,
  list: presetCommand,
  delete: presetCommand,
  setup: presetCommand.optional(),
  stop: presetCommand.optional(),
  stop_keeps_files: z.boolean().optional(),
  target: z.string().min(1).max(200).optional(),
  work_dir: z.string().min(1).max(1000).optional(),
  slots: z.number().int().min(1).max(100).optional(),
  hourly_price_usd: presetAmount,
  weekly_cap_usd: presetAmount,
});
export type BoxPreset = z.infer<typeof boxPresetSchema>;
/** The presets of a list that parse, in order, at most `count`; anything else gives none. */
export function boxPresetList(value: unknown): BoxPreset[] {
  if (!Array.isArray(value)) return [];
  const presets: BoxPreset[] = [];
  for (const entry of value) {
    const parsed = boxPresetSchema.safeParse(entry);
    if (parsed.success) presets.push(parsed.data);
    if (presets.length >= BOX_PRESET_LIMITS.count) break;
  }
  return presets;
}
