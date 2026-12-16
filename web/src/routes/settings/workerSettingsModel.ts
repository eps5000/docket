/**
 * DKT-454: the rules and words of Settings > Workers, kept pure so that each one has a test.
 * Machine states are DKT-452's (`machineOf`), so Agents and Settings say the same.
 */
import {
  BOX_PRESET_KEYS,
  boxPresetList,
  safeAcpCommand,
  type BoxPreset,
  type RouteBody,
  type RouteResult,
} from '@docket/shared';
import { machineOf, money, type Group, type Machine, type Workers } from '../agents/workersModel';
import { inline, say } from '../agents/workerReasons';
import { formatUsd } from '../usage/usageText';

export type WorkerSettingsData = RouteResult<'workers.settings'>['settings'];
type ChatData = RouteResult<'chats.settings'>;
export type RunnerAgent = NonNullable<ChatData['runner']>['agents'][number];
export type CustomAgent = ChatData['settings']['custom_agents'][number];
export type SignInMethod = 'copy_from_this_pc' | 'signed_in_on_machine';
export type MachineInput = RouteBody<'workers.createMachine'>;

export const SIGN_OUT_WARNING =
  "A remote worker that refreshes the sign-in can sign this PC's agent out; then sign in again here.";
export const ESTIMATES = 'Estimates are not bills.';
export const TOKENS_NOT_REPORTED = 'Tokens not reported';
export const NO_REASON = 'the runner gave no reason.';
export const MEMORY_UNKNOWN =
  'No machine reports its free memory yet, so this rule holds no start until one does.';
/**
 * DKT-757: what the runner's own check of an idle machine says (`machines.mjs`). A known one is
 * shown as it is; any other text, or one with a time or an ID in it, stands behind Details.
 */
const CHECK_REASON = new RegExp(
  `^(?:${[
    "Can't reach .+ over SSH\\.",
    "Node or Git doesn't run on .+\\.",
    "The runner couldn't check .+\\.",
    "Agent .+ isn't set up in this runner\\.",
    ".+ didn't start on .+",
    "The box provider .+'s (?:list command|commands can't be used).+",
  ].join('|')})$`,
);
/** A time, or an ID such as run_01M9… or dp_check_1f2e…; a word like codex_acp is shown as it is. */
const RAW = /\d{4}-\d\d-\d\dT|\b[a-z]{1,8}_(?:[a-z]+_)?[0-9A-Za-z]{16,}\b/;
/** The runner's reason for a machine it checked, as `say` gives a reason. */
function checkReason(reason: unknown): { text: string | null; detail: string | null } | null {
  if (typeof reason !== 'string' || !reason.trim()) return null;
  return CHECK_REASON.test(reason) && !RAW.test(reason)
    ? { text: reason, detail: null }
    : { text: null, detail: reason };
}
export const GITHUB_TOKEN_STEP = (key: string) =>
  `powershell -NoProfile -ExecutionPolicy Bypass -File .\\tools\\docket-chats\\manage.ps1 -Action GitHubToken -Project ${key}`;

/** The roles a worker can have. The last three share one folded row, as in the prototype. */
export const ROLES = [
  { key: 'implementer', label: 'Implementer' },
  { key: 'reviewer', label: 'Exact-head reviewer' },
] as const;
export const OTHER_ROLES = [
  { key: 'verifier', label: 'Readiness verifier' },
  { key: 'planner', label: 'Planner' },
  { key: 'investigator', label: 'Investigator' },
] as const;
const ROLE_ORDER: string[] = [...ROLES, ...OTHER_ROLES].map((role) => role.key);

/** The shipped ACP adapters whose sign-in file the runner can copy (`credentials.mjs`). */
const PRESET_PACKAGES = ['@agentclientprotocol/codex-acp', '@agentclientprotocol/claude-agent-acp'];
const namesPackage = (text: string) =>
  PRESET_PACKAGES.some((pkg) => text === pkg || text.includes(`${pkg}@`));

/**
 * Copy is offered only for an agent that runs a shipped Codex or Claude ACP preset: the runner's
 * sign-in step names the pinned package, or a project's own agent starts it. A name alone is not.
 */
export function isPreset(name: string, runner: RunnerAgent[], custom: CustomAgent[]): boolean {
  const own = custom.find((agent) => agent.name === name);
  if (own) return own.args.some(namesPackage);
  const reported = runner.find((agent) => agent.name === name);
  return !!reported?.sign_in && namesPackage(reported.sign_in);
}

/** Chats' rule for a working agent (AgentPicker, ChatAvailability): ready, configured or auth_unknown. */
const WORKING_STATES = ['ready', 'configured', 'auth_unknown'];
/** A role option's words: an agent the runner reports signed out or not working says so. */
export function agentLabel(name: string, runner: RunnerAgent[]): string {
  const reported = runner.find((agent) => agent.name === name);
  if (reported?.signed_in === false) return `${name} (signed out)`;
  return reported && !WORKING_STATES.includes(reported.state) ? `${name} (not working)` : name;
}

export type SignInRow = { agent: string; preset: boolean; method: SignInMethod };
/** Each agent of the roles, then of the Chats usage-limit order, once each, in that order. */
export function signInRows(
  settings: Pick<WorkerSettingsData, 'role_agents' | 'remote_sign_in'>,
  fallback: string[],
  runner: RunnerAgent[],
  custom: CustomAgent[],
): SignInRow[] {
  const roles = Object.keys(settings.role_agents).sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
  const names = [
    ...new Set([...roles.map((role) => settings.role_agents[role]!), ...fallback].filter(Boolean)),
  ];
  return names.map((agent) => {
    const preset = isPreset(agent, runner, custom);
    const stored = settings.remote_sign_in[agent];
    return {
      agent,
      preset,
      method: preset && stored === 'copy_from_this_pc' ? stored : 'signed_in_on_machine',
    };
  });
}
const rank = (role: string) => {
  const at = ROLE_ORDER.indexOf(role);
  return at < 0 ? ROLE_ORDER.length : at;
};

/** Workers at once before it is sent: empty, or 1 to 100 as the server takes it. */
export const settingsProblem = (draft: WorkerSettingsData) =>
  draft.total_workers === null || inRange(draft.total_workers, 1, 100)
    ? null
    : 'Workers at once is a whole number from 1 to 100.';
const inRange = (value: number | null, min: number, max: number, whole = true) =>
  value !== null && (!whole || Number.isInteger(value)) && value >= min && value <= max;

/**
 * The settings to save: the stored hold and version, and no copy for an agent shown as unable to.
 * An agent not in `rows` (the runner hasn't reported it) keeps its stored method.
 */
export function saveBody(
  draft: WorkerSettingsData,
  stored: WorkerSettingsData,
  rows: SignInRow[],
): RouteBody<'workers.saveSettings'> {
  const presets = new Map(rows.map((row) => [row.agent, row.preset]));
  const remote = Object.fromEntries(
    Object.entries(draft.remote_sign_in).map(([agent, method]) => [
      agent,
      method === 'copy_from_this_pc' && presets.get(agent) === false
        ? 'signed_in_on_machine'
        : method,
    ]),
  ) as Record<string, SignInMethod>;
  return {
    started_by: draft.started_by,
    total_workers: draft.total_workers,
    role_agents: draft.role_agents,
    own_starts: draft.own_starts,
    remote_sign_in: remote,
    memory_threshold_mb: draft.memory_threshold_mb,
    // A hold is set on Agents; a save here never changes it.
    held: stored.held,
    // The version the draft was made from: a change since then is a conflict, never overwritten.
    expected_version: draft.version,
    idempotency_key: crypto.randomUUID(),
  };
}

export type TokenState =
  | { kind: 'saved'; text: 'Token saved on this PC'; step?: undefined }
  | { kind: 'none'; text: 'No token saved'; step: string }
  | { kind: 'unknown'; text: 'Not known yet'; step?: undefined };
/** From the runner's list of projects with a token on this PC; never a value. */
export function tokenState(machines: Machine[], project: string): TokenState {
  const list = machines.find((machine) => machine.kind === 'local')?.facts.github_token_projects;
  if (!Array.isArray(list) || !list.every((key) => typeof key === 'string'))
    return { kind: 'unknown', text: 'Not known yet' };
  return list.includes(project)
    ? { kind: 'saved', text: 'Token saved on this PC' }
    : { kind: 'none', text: 'No token saved', step: GITHUB_TOKEN_STEP(project) };
}

const NOT_WORKING = /^(Not working|New boxes fail)$/;
/** All the runner can say of an SSH machine its placement() refuses (`machines.mjs` checkSsh). */
const COULD_NOT_CHECK = /^The runner couldn't check /;
/** A machine's kind, slots and state in DKT-452's words; a reason that isn't known is Details. */
export function machineWords(machine: Machine, data: Workers, now: number) {
  const words = machineOf(machine, data, now);
  const config = machine.config as { target?: string; work_dir?: string; provider?: string };
  // DKT-796: what of a saved SSH machine the runner can't use; Settings knows why, the runner doesn't.
  const unusable = machine.kind === 'ssh' ? sshUnusable(config.target, config.work_dir) : [];
  let state = words.state.text;
  let tone = words.state.tone;
  let detail: string | null = null;
  let facts = words.facts;
  if (NOT_WORKING.test(state)) {
    // Docket's own record of failed box starts first, then what the runner's check said.
    const message = machine.kind === 'box' ? machine.health?.message : null;
    const reason = message ? say(message) : checkReason(machine.facts.reason);
    if (reason?.text && !(unusable.length && COULD_NOT_CHECK.test(reason.text))) {
      state = `${state}: ${inline(reason.text)}`;
      // machineOf put a box's failure first among the facts: said once, in the state.
      if (message) {
        const rest = facts.split(' · ').slice(1).join(' · ');
        facts = rest.charAt(0).toUpperCase() + rest.slice(1);
      }
    } else if (reason?.detail) detail = reason.detail;
    else if (!unusable.length) state = `${state}: ${NO_REASON}`;
  }
  if (unusable.length) {
    const why = `its ${listed(unusable)} can't be used. Edit the machine to fix it.`;
    // A reason of the runner's own is kept; Working, Not checked yet or no reason give way.
    state = /^(Working|Not checked yet|Not working)$/.test(state)
      ? `Not working: ${why}`
      : `${state.replace(/[^.]$/, '$&.')} ${why.charAt(0).toUpperCase()}${why.slice(1)}`;
    tone = 'bad';
  }
  const price = machine.hourly_price_usd;
  const kind =
    machine.kind === 'local'
      ? 'This computer'
      : machine.kind === 'ssh'
        ? ['SSH', config.target, config.work_dir].filter(Boolean).join(' · ')
        : ['Cloud boxes', config.provider, price === null ? null : `${formatUsd(price)} an hour`]
            .filter(Boolean)
            .join(' · ');
  return {
    kind,
    slots: machine.slots === null ? 'Follows Workers at once' : String(machine.slots),
    state,
    tone,
    facts,
    detail,
  };
}

/** This week's estimate of a box machine against its weekly cap. */
export function capOf(machine: Machine, data: Workers) {
  const spent = data.weekly_provider_costs.find((c) => c.machine_id === machine.id)?.cost_usd ?? 0;
  const cap = machine.weekly_cap_usd;
  return {
    spent,
    cap,
    text:
      cap === null ? `${money(spent)} this week` : `${money(spent)} of ${formatUsd(cap)} a week`,
    share: cap ? Math.min(1, spent / cap) : 0,
  };
}

/** Each epic's worker cost this week; a worker whose agent reports no tokens is said. */
export function epicCosts(groups: Group[]) {
  return groups.map((group) => ({
    id: group.epic_id,
    title: group.title,
    cost: money(group.week_cost_usd),
    tokens: group.rows.some((row) => row.agent_tokens === null) ? TOKENS_NOT_REPORTED : null,
  }));
}

/** DKT-757: unknown memory never holds a start, so with no report the rule holds nothing yet. */
export function memoryWarning(threshold: number | null, machines: Machine[]): string | null {
  if (threshold === null) return null;
  return machines.some((machine) => typeof machine.facts.free_memory_mb === 'number')
    ? null
    : MEMORY_UNKNOWN;
}

/** One command line as arguments: quotes group, no shell, no credential (as Chats' ACP command). */
export function parseCommand(line: string): string[] | null {
  const matches = [...line.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)];
  if (!matches.length) return null;
  let end = 0;
  for (const match of matches) {
    if (line.slice(end, match.index).trim()) return null;
    end = match.index + match[0].length;
  }
  if (line.slice(end).trim()) return null;
  const args = matches.map((match) => match[0].replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, '$1$2'));
  return args.every(safeAcpCommand) ? args : null;
}
/** An argument with a double quote is single-quoted; one with both quotes can't round-trip. */
export const formatCommand = (args: readonly string[] | undefined) =>
  (args ?? [])
    .map((arg) => (arg.includes('"') ? `'${arg}'` : /[\s']/.test(arg) ? `"${arg}"` : arg))
    .join(' ');

export const BOX_COMMANDS = ['create', 'reach', 'list', 'delete', 'setup'] as const;
export type MachineForm = {
  kind: 'local' | 'ssh' | 'box';
  name: string;
  slots: string;
  sort: number;
  target?: string;
  work_dir?: string;
  provider?: string;
  price?: string;
  cap?: string;
  /** DKT-787: the preset the form was filled from, and the box fields it carries unseen. */
  filled?: { preset: string; carried: Partial<Record<CarriedKey, unknown>> };
} & Partial<Record<(typeof BOX_COMMANDS)[number], string>>;
/** DKT-787: what Fill carries into the saved config without a field of its own. */
const CARRIED = ['stop', 'stop_keeps_files'] as const;
type CarriedKey = (typeof CARRIED)[number];

const number = (text: string | undefined) => {
  const value = text?.trim();
  return value ? Number(value) : null;
};

/** The form as a machine; what the form doesn't show of a stored box stays as stored. */
export function machineBody(
  form: MachineForm,
  stored?: Machine,
): Omit<MachineInput, 'idempotency_key'> {
  const base = {
    project_key: stored ? stored.project_key : undefined,
    name: form.name.trim(),
    kind: form.kind,
    slots: form.kind === 'local' && !form.slots.trim() ? null : (number(form.slots) as number),
    sort: form.sort,
  };
  if (form.kind === 'local')
    return { ...base, config: {}, hourly_price_usd: null, weekly_cap_usd: null };
  if (form.kind === 'ssh')
    return {
      ...base,
      config: { target: form.target?.trim() ?? '', work_dir: form.work_dir?.trim() ?? '' },
      hourly_price_usd: null,
      weekly_cap_usd: null,
    };
  const kept: Record<string, unknown> = stored?.kind === 'box' ? { ...stored.config } : {};
  // DKT-794: where the runner reaches a box and works on it.
  kept.target = form.target?.trim() ?? '';
  kept.work_dir = form.work_dir?.trim() ?? '';
  for (const key of BOX_COMMANDS) {
    const args = parseCommand(form[key] ?? '');
    if (args) kept[key] = args;
    else delete kept[key];
  }
  // DKT-787: a fill makes these the preset's; one the preset lacks goes.
  if (form.filled)
    for (const key of CARRIED) {
      const value = form.filled.carried[key];
      if (value === undefined) delete kept[key];
      else kept[key] = value;
    }
  return {
    ...base,
    config: { ...kept, provider: form.provider?.trim() ?? '' } as MachineInput['config'],
    hourly_price_usd: number(form.price),
    weekly_cap_usd: number(form.cap),
  };
}

/** The editor's fields for a stored machine, or a new one of this kind. */
export function machineForm(machine: Machine | null, sort: number): MachineForm {
  if (!machine) return { kind: 'ssh', name: '', slots: '1', sort };
  const config = machine.config as Record<string, unknown>;
  const text = (key: string) => (typeof config[key] === 'string' ? (config[key] as string) : '');
  const form: MachineForm = {
    kind: machine.kind,
    name: machine.name,
    slots: machine.slots === null ? '' : String(machine.slots),
    sort: machine.sort,
    target: text('target'),
    work_dir: text('work_dir'),
    provider: text('provider'),
    price: machine.hourly_price_usd === null ? '' : String(machine.hourly_price_usd),
    cap: machine.weekly_cap_usd === null ? '' : String(machine.weekly_cap_usd),
  };
  for (const key of BOX_COMMANDS)
    form[key] = Array.isArray(config[key]) ? formatCommand(config[key] as string[]) : '';
  return form;
}

/** What is wrong with the form before it is sent, in plain words, or null. */
export function formProblem(form: MachineForm): string | null {
  if (!form.name.trim()) return 'Give the machine a name.';
  if (form.name.trim().length > 120) return 'A name is at most 120 characters.';
  const slots = number(form.slots);
  if (!(form.kind === 'local' && slots === null) && !inRange(slots, 1, 100))
    return 'Slots is a whole number from 1 to 100.';
  if (form.kind === 'ssh') {
    // DKT-796: the box's checks, with the target taken as it is (an SSH machine has no {name}).
    const missing = placementGap(form);
    if (missing.length)
      return `An SSH machine needs its ${listed(missing)}: without ${missing.length > 1 ? 'them' : 'it'} no worker can start on it.`;
    if (!sshTargetOk(form.target!.trim())) return SSH_TARGET_WORDS;
    if (!workDirOk(form.work_dir!.trim())) return SSH_WORK_DIR_WORDS;
  }
  if (form.kind === 'box') {
    if (!form.provider?.trim()) return 'Name the provider.';
    const missing = placementGap(form);
    if (missing.length)
      return `A box provider needs its ${listed(missing)}: without ${missing.length > 1 ? 'them' : 'it'} no worker can start on its boxes.`;
    if (!boxTargetOk(form.target!.trim())) return BOX_TARGET_WORDS;
    if (!workDirOk(form.work_dir!.trim())) return WORK_DIR_WORDS;
    for (const key of BOX_COMMANDS) {
      const line = form[key]?.trim() ?? '';
      if ((key !== 'setup' || line) && !parseCommand(line))
        return `The ${key} command is a program and its arguments, with no shell and no credential.`;
    }
    for (const value of [form.price, form.cap])
      if (!inRange(number(value), 0, 100_000, false))
        return 'Set the hourly price and the weekly cap in dollars, up to 100,000.';
  }
  return null;
}

/** DKT-787: the runner's box presets, from This PC's facts; none from an older runner. */
export function boxPresets(machines: readonly Machine[]): BoxPreset[] {
  return boxPresetList(machines.find((machine) => machine.kind === 'local')?.facts.box_presets);
}

const MASKED = '[masked secret]';
/** Why Fill can't use a preset: a value the runner or Docket masked would make a broken command. */
export function presetProblem(preset: BoxPreset): string | null {
  const key = BOX_PRESET_KEYS.find((one) => {
    const value: unknown = preset[one];
    return Array.isArray(value)
      ? value.some((part) => String(part).includes(MASKED))
      : typeof value === 'string' && value.includes(MASKED);
  });
  if (key) return `providers.json has a secret-shaped value in ${key}: remove it there.`;
  // Carried values have no field, so the save's checks never see them: checked here. The stop is a
  // command; target and work_dir get the runner's placement rules (ssh.mjs placement).
  if (preset.stop && !preset.stop.every(safeAcpCommand))
    return "providers.json has a value in stop that a box can't use (a shell or a credential): change it there.";
  if (preset.target !== undefined && !boxTargetOk(preset.target))
    return "providers.json has a target that a box can't use: change it there.";
  if (preset.work_dir !== undefined && !workDirOk(preset.work_dir))
    return "providers.json has a work_dir that a box can't use: change it there.";
  return null;
}
/**
 * As the runner's placement() (tools/docket-chats/lib/workers/ssh.mjs) takes a target: a plain host
 * alias. The one copy of the rule: SSH machines, box providers and presets all use it. The runner
 * never fills {name} for an SSH machine, so there it is refused like any other brace (DKT-796).
 */
export const sshTargetOk = (target: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(target);
/** A box's target, once box-loop has put the box's name for {name}. */
export const boxTargetOk = (target: string) => sshTargetOk(target.replaceAll('{name}', 'box'));
/** As placement() takes a work_dir: absolute, not a root, no `..`, nothing that breaks a line. */
export function workDirOk(dir: string): boolean {
  const windows = /^[A-Za-z]:[\\/]/.test(dir);
  const root = windows ? /^[A-Za-z]:[\\/]+$/ : /^\/+$/;
  return (
    (windows || dir.startsWith('/')) &&
    !root.test(dir) &&
    !dir.split(/[\\/]/).includes('..') &&
    !/[\r\n\0"]/.test(dir)
  );
}

/** The form filled from a preset: provider, commands, slots, price and cap; nothing is saved. */
export function fillFromPreset(form: MachineForm, preset: BoxPreset): MachineForm {
  const filled: MachineForm = {
    ...form,
    kind: 'box',
    provider: preset.provider,
    slots: preset.slots === undefined ? form.slots : String(preset.slots),
    price: preset.hourly_price_usd === undefined ? form.price : String(preset.hourly_price_usd),
    cap: preset.weekly_cap_usd === undefined ? form.cap : String(preset.weekly_cap_usd),
    // DKT-794: target and working folder have fields, so Fill fills them like the commands.
    target: preset.target ?? form.target,
    work_dir: preset.work_dir ?? form.work_dir,
    filled: {
      preset: preset.name,
      carried: Object.fromEntries(CARRIED.map((key) => [key, preset[key]])),
    },
  };
  for (const key of BOX_COMMANDS) filled[key] = formatCommand(preset[key]);
  return filled;
}

const CARRIED_WORDS: Record<CarriedKey, string> = {
  stop: 'stop command',
  stop_keeps_files: 'keep-files-on-stop setting',
};
const listed = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
/** What a fill set and removed that the editor doesn't show, or null before any fill. */
export function carriedWords(form: MachineForm, stored: Machine | null): string | null {
  if (!form.filled) return null;
  const had = stored?.kind === 'box' ? (stored.config as Record<string, unknown>) : {};
  const words = (keep: (key: CarriedKey) => boolean) =>
    CARRIED.filter(keep).map((key) => CARRIED_WORDS[key]);
  const sets = words((key) => form.filled!.carried[key] !== undefined);
  const removes = words((key) => form.filled!.carried[key] === undefined && had[key] !== undefined);
  const parts = [
    sets.length ? `sets the box's ${listed(sets)}` : '',
    removes.length ? `removes the ${listed(removes)} this box had` : '',
  ].filter(Boolean);
  const also = parts.length
    ? ` It ${parts.length === 2 ? `also ${parts[0]}, and ${parts[1]}` : sets.length ? `also ${parts[0]}` : parts[0]}.`
    : '';
  return `Filled from ${form.filled.preset}.${also} Nothing is saved until ${stored ? 'Save machine' : 'Add machine'}.`;
}

export const BOX_TARGET_WORDS =
  "The SSH target is a host alias: letters, digits, dots, dashes and underscores, starting with a letter or digit, with {name} where the box's name goes.";
export const WORK_DIR_WORDS =
  "The working folder is a full path on the box, such as /workspaces/workers: not a drive or / alone, and with no '..'.";
export const SSH_TARGET_WORDS =
  'The SSH target is a host alias from your SSH config: letters, digits, dots, dashes and underscores, starting with a letter or digit. Put a user or port in the SSH config, not here.';
export const SSH_WORK_DIR_WORDS =
  "The working folder is a full path on that machine, such as /home/me/workers: not a drive or / alone, with no '..' and no double quote.";
/** DKT-796: which of an SSH machine's target and working folder the runner can't use, in words. */
const sshUnusable = (target: unknown, workDir: unknown) =>
  [
    typeof target === 'string' && sshTargetOk(target) ? '' : 'SSH target',
    typeof workDir === 'string' && workDirOk(workDir) ? '' : 'working folder',
  ].filter(Boolean);
/** DKT-796: for a saved SSH machine the runner can't use, which value, while the form keeps it so. */
export function storedSshProblem(form: MachineForm, stored: Machine | null): string | null {
  if (stored?.kind !== 'ssh' || form.kind !== 'ssh') return null;
  const config = stored.config as { target?: unknown; work_dir?: unknown };
  const saved = sshUnusable(config.target, config.work_dir);
  const now = sshUnusable(form.target?.trim(), form.work_dir?.trim());
  const bad = saved.filter((word) => now.includes(word));
  if (!bad.length) return null;
  return `This SSH machine's ${listed(bad)} can't be used, so no worker can start on it. Change ${bad.length > 1 ? 'them' : 'it'} and save.`;
}
/** DKT-794: which of a box's SSH target and working folder the form lacks, in words. */
const placementGap = (form: MachineForm) =>
  [form.target?.trim() ? '' : 'SSH target', form.work_dir?.trim() ? '' : 'working folder'].filter(
    Boolean,
  );
/** DKT-794: for a stored box provider still without them, why no worker can start, or null. */
export function storedBoxGap(form: MachineForm, stored: Machine | null): string | null {
  if (stored?.kind !== 'box' || form.kind !== 'box') return null;
  const missing = placementGap(form);
  if (!missing.length) return null;
  return `This box provider has ${missing.map((word) => `no ${word}`).join(' and ')}, so no worker can start on it. Set ${missing.length > 1 ? 'them' : 'it'} and save.`;
}
