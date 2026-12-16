// @vitest-environment jsdom
/** DKT-454: Settings > Workers. Every rule of the screen fails one of these when it is taken out. */
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../../lib/api';
import { workersFixture } from '../agents/workers.fixture';
import { WorkerSettings } from './WorkerSettings';
// @ts-expect-error The runner module is plain JavaScript and has no declaration file.
import { boxSettingProblem } from '../../../../tools/docket-chats/lib/workers/box-loop.mjs';
// @ts-expect-error The runner module is plain JavaScript and has no declaration file.
import { boxName } from '../../../../tools/docket-chats/lib/workers/boxes.mjs';
// @ts-expect-error The runner module is plain JavaScript and has no declaration file.
import { placement } from '../../../../tools/docket-chats/lib/workers/ssh.mjs';
import {
  GITHUB_TOKEN_STEP,
  agentLabel,
  boxPresets,
  BOX_TARGET_WORDS,
  SSH_TARGET_WORDS,
  SSH_WORK_DIR_WORDS,
  carriedWords,
  fillFromPreset,
  machineForm,
  presetProblem,
  SIGN_OUT_WARNING,
  epicCosts,
  isPreset,
  machineBody,
  machineWords,
  memoryWarning,
  parseCommand,
  formatCommand,
  formProblem,
  MEMORY_UNKNOWN,
  saveBody,
  storedSshProblem,
  signInRows,
  tokenState,
  WORK_DIR_WORDS,
  type MachineForm,
} from './workerSettingsModel';

const api = vi.hoisted(() => ({
  settings: vi.fn(),
  save: vi.fn(),
  workers: vi.fn(),
  chats: vi.fn(),
  workflow: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'workers.settings': api.settings,
    'workers.saveSettings': api.save,
    'workers.list': api.workers,
    'chats.settings': api.chats,
    'workflow.get': api.workflow,
    'workers.createMachine': api.create,
    'workers.updateMachine': api.update,
  },
}));
vi.mock('../../lib/undo', () => ({ showToast: vi.fn(), showErrorToast: vi.fn() }));

const NOW = Date.parse('2026-12-15T12:00:00Z');
const fx = workersFixture(NOW);
/** The shipped presets, as the runner reports their sign-in step. */
const CODEX_STEP = 'In a terminal, run: npx -y @agentclientprotocol/codex-acp@2.12.0 cli login';
const CLAUDE_STEP =
  'In a terminal, run: npx -y @agentclientprotocol/claude-agent-acp@0.117.1 --cli auth login';
const runnerAgents = [
  { name: 'Codex', state: 'ready', sign_in: CODEX_STEP },
  { name: 'Claude', state: 'ready', sign_in: CLAUDE_STEP },
  { name: 'Gemini', state: 'ready', signed_in: false },
];
const settings = {
  project_key: 'RCP',
  started_by: 'orca' as const,
  total_workers: null,
  role_agents: { implementer: 'Codex', reviewer: 'Claude' },
  own_starts: 'over_cap_after_confirm' as const,
  remote_sign_in: { Codex: 'copy_from_this_pc' as const },
  memory_threshold_mb: null,
  held: false,
  version: 3,
};
const chat = {
  agent: 'Claude',
  model: null,
  fallback: ['Gemini', 'Codex'],
  custom_agents: [],
  on_usage_limit: 'next',
  access: 'full',
  wakes_per_hour: 6,
  version: 1,
};
const chatAnswer = {
  settings: chat,
  runner: {
    version: '1',
    last_seen_at: new Date(NOW).toISOString(),
    // Another project's own agent is not this project's choice.
    agents: [
      ...runnerAgents,
      { name: 'Qwen', state: 'unavailable' },
      { name: 'Elsewhere', state: 'ready', project_key: 'DKT' },
    ],
  },
};
const conflict = () => Object.assign(new Error('Changed.'), { code: 'conflict' });

describe('sign-ins for other machines', () => {
  it('lists each agent of the roles, then of the Chats usage-limit order, once each', () => {
    const rows = signInRows(settings, chat.fallback, runnerAgents, []);
    expect(rows.map((row) => row.agent)).toEqual(['Codex', 'Claude', 'Gemini']);
  });
  it('offers the copy only for the shipped Codex and Claude ACP presets', () => {
    expect(isPreset('Codex', runnerAgents, [])).toBe(true);
    expect(isPreset('Claude', runnerAgents, [])).toBe(true);
    expect(isPreset('Gemini', runnerAgents, [])).toBe(false);
    // A name alone is no preset: the runner decides by the package it starts.
    expect(isPreset('Codex', [{ name: 'Codex', state: 'ready' }], [])).toBe(false);
    expect(isPreset('Mine', [], [{ name: 'Mine', command: 'my-agent', args: ['--acp'] }])).toBe(
      false,
    );
    const custom = { name: 'Mine', command: 'npx', args: ['@agentclientprotocol/codex-acp'] };
    expect(isPreset('Mine', [], [custom])).toBe(true);
  });
  it('marks a role option as Chats does: only signed-out and not-working agents', () => {
    const runner = [
      { name: 'A', state: 'configured' },
      { name: 'B', state: 'auth_unknown' },
      { name: 'C', state: 'unavailable' },
      { name: 'D', state: 'ready', signed_in: false },
    ];
    expect(['A', 'B', 'C', 'D', 'E'].map((name) => agentLabel(name, runner))).toEqual([
      'A',
      'B',
      'C (not working)',
      'D (signed out)',
      'E',
    ]);
  });
  it('reads a stored copy for an agent that is not a preset as its own sign-in', () => {
    const stored = { ...settings, remote_sign_in: { Gemini: 'copy_from_this_pc' as const } };
    const rows = signInRows(stored, chat.fallback, runnerAgents, []);
    expect(rows.find((row) => row.agent === 'Gemini')).toMatchObject({
      preset: false,
      method: 'signed_in_on_machine',
    });
    expect(rows.find((row) => row.agent === 'Codex')?.method).toBe('signed_in_on_machine');
    expect(saveBody({ ...stored }, stored, rows).remote_sign_in).toEqual({
      Gemini: 'signed_in_on_machine',
    });
  });
  it('keeps every stored method while the runner has not reported its agents', () => {
    const stored = {
      ...settings,
      remote_sign_in: { Codex: 'copy_from_this_pc' as const, Gemini: 'copy_from_this_pc' as const },
    };
    // No rows: no agent is known to be unable to copy, so nothing is rewritten.
    expect(saveBody({ ...stored }, stored, []).remote_sign_in).toEqual(stored.remote_sign_in);
  });
});

describe('the GitHub token', () => {
  const local = (facts: Record<string, unknown>) => [fx.machine({ facts })];
  it('says saved, not saved with the step, or not known yet, from the runner list only', () => {
    expect(tokenState(local({ github_token_projects: ['RCP'] }), 'RCP').text).toBe(
      'Token saved on this PC',
    );
    const none = tokenState(local({ github_token_projects: ['DKT'] }), 'RCP');
    expect(none).toMatchObject({ kind: 'none', text: 'No token saved' });
    expect(none.step).toBe(GITHUB_TOKEN_STEP('RCP'));
    expect(GITHUB_TOKEN_STEP('RCP')).toMatch(/manage\.ps1 -Action GitHubToken -Project RCP$/);
    expect(tokenState(local({}), 'RCP').text).toBe('Not known yet');
    expect(tokenState([], 'RCP').text).toBe('Not known yet');
    expect(tokenState(local({ github_token_projects: 'RCP' }), 'RCP').text).toBe('Not known yet');
  });
});

describe('machine state', () => {
  const data = fx.data();
  it('says Working, Not checked yet, or Not working with its reason', () => {
    const ssh = fx.machine({
      id: 'wm_ssh',
      name: 'Home server',
      kind: 'ssh',
      config: { target: 'homebox', work_dir: '/w' },
      state: 'unknown',
      last_seen: null,
    });
    expect(machineWords(fx.machine(), data, NOW).state).toBe('Working');
    expect(machineWords({ ...ssh, state: 'ready' }, data, NOW).state).toBe('Working');
    expect(machineWords(ssh, data, NOW).state).toBe('Not checked yet');
    expect(machineWords({ ...ssh, state: 'unavailable' }, data, NOW).state).toBe(
      'Not working: the runner gave no reason.',
    );
    const broken = fx.box({
      used_slots: 0,
      health: { state: 'not_working', message: 'Agent could not start', until: null },
    });
    expect(machineWords(broken, data, NOW).state).toBe('Not working: agent could not start');
    // The reason is said once, in the state, not again in the facts.
    expect(machineWords(broken, data, NOW).facts).not.toMatch(/could not start/i);
    const raw = fx.box({
      used_slots: 0,
      health: { state: 'not_working', message: 'model_not_found for run_01KB', until: null },
    });
    expect(machineWords(raw, data, NOW)).toMatchObject({
      state: 'Not working',
      detail: 'model_not_found for run_01KB',
    });
    expect(machineWords(fx.box({ state: 'unknown', health: undefined }), data, NOW).state).toBe(
      'Not checked yet',
    );
  });
  it("says the runner's reason for an SSH machine or box provider that its check found not working", () => {
    const ssh = fx.machine({
      id: 'wm_ssh',
      name: 'Home server',
      kind: 'ssh',
      config: { target: 'homebox', work_dir: '/w' },
      state: 'unavailable',
      facts: { reason: "Can't reach homebox over SSH." },
    });
    expect(machineWords(ssh, data, NOW).state).toBe("Not working: can't reach homebox over SSH.");
    // Memory the runner couldn't read is said to be unknown.
    expect(machineWords(ssh, data, NOW).facts).toMatch(/^Memory unknown/);
    const agent = {
      ...ssh,
      facts: { reason: "codex didn't start on homebox: npx: command not found" },
    };
    expect(machineWords(agent, data, NOW).state).toBe(
      "Not working: codex didn't start on homebox: npx: command not found",
    );
    const list = fx.box({
      state: 'unavailable',
      used_slots: 0,
      health: undefined,
      facts: { reason: "The box provider Namespace's list command failed. Error: not signed in." },
    });
    expect(machineWords(list, data, NOW).state).toBe(
      "Not working: the box provider Namespace's list command failed. Error: not signed in.",
    );
    // Docket's own record of failed box starts still comes first.
    const both = {
      ...list,
      health: { state: 'not_working' as const, message: 'Agent could not start', until: null },
    };
    expect(machineWords(both, data, NOW).state).toBe('Not working: agent could not start');
    // A text Settings doesn't know stands behind Details, never raw as Docket's words.
    const raw = {
      ...ssh,
      facts: { reason: "codex didn't start on homebox: exit 3 at 2026-12-16T09:00:00Z" },
    };
    expect(machineWords(raw, data, NOW)).toMatchObject({
      state: 'Not working',
      detail: "codex didn't start on homebox: exit 3 at 2026-12-16T09:00:00Z",
    });
    // An ID stands behind Details too, but a word with an underscore in it is shown as it is.
    const id = (reason: string) => machineWords({ ...ssh, facts: { reason } }, data, NOW);
    expect(id("codex didn't start on homebox: run_01M9YWKP12BWDDXVY5GNDJ7GXN")).toMatchObject({
      state: 'Not working',
      detail: "codex didn't start on homebox: run_01M9YWKP12BWDDXVY5GNDJ7GXN",
    });
    expect(id("codex didn't start on homebox: spawn codex_acp ENOENT").state).toBe(
      "Not working: codex didn't start on homebox: spawn codex_acp ENOENT",
    );
  });
  it('says which saved value of an SSH machine the runner can’t use, keeping its own reason (DKT-796)', () => {
    const ssh = fx.machine({
      id: 'wm_ssh',
      name: 'Home server',
      kind: 'ssh',
      config: { target: 'me@homebox', work_dir: '/w' },
      state: 'unavailable',
      facts: { reason: "The runner couldn't check me@homebox." },
    });
    const target = "Not working: its SSH target can't be used. Edit the machine to fix it.";
    // The runner's vague words give way, as do Working, Not checked yet and no reason.
    expect(machineWords(ssh, data, NOW)).toMatchObject({ state: target, tone: 'bad' });
    expect(machineWords({ ...ssh, facts: {} }, data, NOW).state).toBe(target);
    expect(machineWords({ ...ssh, state: 'ready' }, data, NOW)).toMatchObject({
      state: target,
      tone: 'bad',
    });
    expect(machineWords({ ...ssh, state: 'unknown', last_seen: null }, data, NOW).state).toBe(
      target,
    );
    const both = { ...ssh, config: { target: '{name}.lan', work_dir: 'w' } };
    expect(machineWords(both, data, NOW).state).toBe(
      "Not working: its SSH target and working folder can't be used. Edit the machine to fix it.",
    );
    // A reason of the runner's own is kept, and Settings' is said after it.
    const own = { ...ssh, facts: { reason: "Can't reach me@homebox over SSH." } };
    expect(machineWords(own, data, NOW).state).toBe(
      "Not working: can't reach me@homebox over SSH. Its SSH target can't be used. Edit the machine to fix it.",
    );
    const raw = { ...ssh, facts: { reason: 'exit 3 at 2026-12-16T09:00:00Z' } };
    expect(machineWords(raw, data, NOW)).toMatchObject({
      state: target,
      detail: 'exit 3 at 2026-12-16T09:00:00Z',
    });
    // A usable SSH machine keeps the runner's words, the vague ones too.
    const fine = { ...ssh, config: { target: 'homebox', work_dir: '/w' } };
    expect(machineWords(fine, data, NOW).state).toBe(
      "Not working: the runner couldn't check me@homebox.",
    );
  });
  it('says what kind each machine is and its slots', () => {
    const pc = machineWords(fx.machine({ slots: null }), data, NOW);
    expect(pc).toMatchObject({ kind: 'This computer', slots: 'Follows Workers at once' });
    const ssh = fx.machine({ kind: 'ssh', config: { target: 'homebox', work_dir: '/w' } });
    expect(machineWords(ssh, data, NOW).kind).toBe('SSH · homebox · /w');
    expect(machineWords(fx.box(), data, NOW)).toMatchObject({
      kind: 'Cloud boxes · namespace · $0.25 an hour',
      slots: '1',
    });
  });
});

describe('cost', () => {
  it("lists each epic's cost this week, and says when tokens were not reported", () => {
    const groups = [
      fx.group([fx.row({ agent_tokens: null, cost_usd: null })]),
      fx.group([fx.row()], { epic_id: 'RCP-5', title: 'Search', week_cost_usd: 3 }),
    ];
    expect(epicCosts(groups)).toEqual([
      { id: 'RCP-1', title: 'Execution capacity', cost: '~$12.60', tokens: 'Tokens not reported' },
      { id: 'RCP-5', title: 'Search', cost: '~$3.00', tokens: null },
    ]);
  });
});

describe('memory rule', () => {
  it('says that unknown memory never holds a start while no machine reports its free memory', () => {
    const quiet = [fx.machine({ facts: {} })];
    expect(memoryWarning(null, quiet)).toBeNull();
    expect(memoryWarning(2048, quiet)).toBe(
      'No machine reports its free memory yet, so this rule holds no start until one does.',
    );
    expect(memoryWarning(2048, [fx.machine()])).toBeNull();
  });
});

describe('the machine editor', () => {
  it('splits a command into arguments, with no shell and no credential', () => {
    expect(parseCommand('nsc create --duration "2 h"')).toEqual([
      'nsc',
      'create',
      '--duration',
      '2 h',
    ]);
    expect(formatCommand(['nsc', 'create', '--duration', '2 h'])).toBe(
      'nsc create --duration "2 h"',
    );
    for (const args of [
      ['nsc', 'create', '--label', 'say "hi"'],
      ['nsc', 'a"b', "it's"],
    ])
      expect(parseCommand(formatCommand(args))).toEqual(args);
    expect(parseCommand('')).toBeNull();
    expect(parseCommand('bash -c "nsc create"')).toBeNull();
    expect(parseCommand('nsc create --token=abc')).toBeNull();
  });
  it('builds an SSH machine and a box, and keeps what the form does not show', () => {
    expect(
      machineBody({
        kind: 'ssh',
        name: 'Home server',
        slots: '2',
        target: 'homebox',
        work_dir: '/w',
        sort: 3,
      }),
    ).toMatchObject({
      kind: 'ssh',
      name: 'Home server',
      slots: 2,
      sort: 3,
      config: { target: 'homebox', work_dir: '/w' },
      hourly_price_usd: null,
      weekly_cap_usd: null,
    });
    const stored = fx.box({
      config: {
        provider: 'namespace',
        create: ['a'],
        reach: ['a'],
        list: ['a'],
        delete: ['a'],
        stop: ['s'],
        name_prefix: 'dk',
      },
    });
    const body = machineBody(
      {
        kind: 'box',
        name: 'Namespace',
        slots: '3',
        provider: 'namespace',
        create: 'nsc create',
        reach: 'nsc ssh',
        list: 'nsc list',
        delete: 'nsc destroy',
        setup: '',
        price: '0.3',
        cap: '25',
        sort: 1,
        target: ' {name}.boxes.example ',
        work_dir: '/srv/workers',
      },
      stored,
    );
    expect(body).toMatchObject({
      config: {
        target: '{name}.boxes.example',
        work_dir: '/srv/workers',
        provider: 'namespace',
        create: ['nsc', 'create'],
        reach: ['nsc', 'ssh'],
        list: ['nsc', 'list'],
        delete: ['nsc', 'destroy'],
        stop: ['s'],
        name_prefix: 'dk',
      },
      hourly_price_usd: 0.3,
      weekly_cap_usd: 25,
      slots: 3,
    });
    expect('setup' in body.config).toBe(false);
  });
});

/** DKT-787: the shipped Namespace preset, as the runner sends it (boxes.mjs boxPresets). */
const shipped = JSON.parse(
  readFileSync(`${__dirname}/../../../../tools/docket-chats/providers.json`, 'utf8'),
) as Record<
  string,
  { slots: number; hourly_price_usd: number; weekly_cap_usd: number; config: object }
>;
const NAMESPACE = {
  name: 'namespace',
  ...shipped.namespace!.config,
  slots: shipped.namespace!.slots,
  hourly_price_usd: shipped.namespace!.hourly_price_usd,
  weekly_cap_usd: shipped.namespace!.weekly_cap_usd,
} as Record<string, unknown> & { name: string };
const MASKED = {
  ...NAMESPACE,
  name: 'leaky',
  create: ['devbox', 'create', '{name}', '--label', '[masked secret]'],
};
const withPresets = (presets: unknown) => fx.machine({ facts: { box_presets: presets } });

describe('box presets (DKT-787)', () => {
  it('are read from This PC’s facts only, and none from an older runner', () => {
    expect(boxPresets([withPresets([NAMESPACE]), fx.box()]).map((p) => p.name)).toEqual([
      'namespace',
    ]);
    expect(boxPresets([fx.machine({ facts: {} })])).toEqual([]);
    expect(boxPresets([withPresets('namespace')])).toEqual([]);
    // An entry that doesn't parse is left out; the rest stay.
    expect(
      boxPresets([withPresets([{ name: 'broken', provider: 'x' }, NAMESPACE])]).map((p) => p.name),
    ).toEqual(['namespace']);
    expect(boxPresets([fx.box({ facts: { box_presets: [NAMESPACE] } })])).toEqual([]);
  });

  it('fill provider, commands, slots, price, cap, target and work_dir, and carry the stop', () => {
    const [preset] = boxPresets([withPresets([NAMESPACE])]);
    const form = fillFromPreset({ kind: 'box', name: 'Namespace', slots: '1', sort: 2 }, preset!);
    expect(form).toMatchObject({
      name: 'Namespace',
      provider: 'namespace',
      create: formatCommand(NAMESPACE.create as string[]),
      reach: 'devbox configure-ssh {name}',
      list: 'devbox list --output json',
      delete: 'devbox delete {name} --force',
      setup: '',
      slots: '3',
      price: '0.24',
      cap: '20',
      // DKT-794: shown in their own fields, not carried unseen.
      target: '{name}.devbox.namespace',
      work_dir: '/workspaces/workers',
    });
    expect(form.filled!.carried).not.toHaveProperty('target');
    expect(formProblem(form)).toBeNull();
    const body = machineBody(form);
    expect(body).toMatchObject({ slots: 3, hourly_price_usd: 0.24, weekly_cap_usd: 20 });
    // The saved config is the preset's: a Namespace box passes box-loop's target and work_dir check.
    expect(body.config).toEqual(shipped.namespace!.config);
    expect(carriedWords(form, null)).toBe(
      "Filled from namespace. It also sets the box's stop command and keep-files-on-stop setting. Nothing is saved until Add machine.",
    );
    // A preset without them keeps what the owner typed in the two fields.
    const bare = Object.fromEntries(
      Object.entries(NAMESPACE).filter(([key]) => key !== 'target' && key !== 'work_dir'),
    );
    const typed = { kind: 'box', name: 'B', slots: '1', sort: 2, target: 'mine', work_dir: '/w' };
    expect(
      fillFromPreset(typed as MachineForm, boxPresets([withPresets([bare])])[0]!),
    ).toMatchObject({ target: 'mine', work_dir: '/w' });
  });

  it('remove what the preset lacks from a stored box, and say so', () => {
    const stored = fx.box({
      config: {
        provider: 'old',
        create: ['a', '{name}'],
        reach: ['a', '{name}'],
        list: ['a'],
        delete: ['a', '{name}'],
        stop: ['s', '{name}'],
        stop_keeps_files: true,
        name_prefix: 'dk',
      },
    });
    const noStop = Object.fromEntries(
      Object.entries(NAMESPACE).filter(([key]) => !key.startsWith('stop')),
    );
    const [preset] = boxPresets([withPresets([noStop])]);
    const form = fillFromPreset(machineForm(stored, 1), preset!);
    const body = machineBody(form, stored);
    expect(body.config).toMatchObject({ target: '{name}.devbox.namespace', name_prefix: 'dk' });
    expect('stop' in body.config).toBe(false);
    expect('stop_keeps_files' in body.config).toBe(false);
    expect(carriedWords(form, stored)).toBe(
      'Filled from namespace. It removes the stop command and keep-files-on-stop setting this box had. Nothing is saved until Save machine.',
    );
    // A stop without its flag keeps the stop and drops only the flag, and says just that.
    const noFlag = Object.fromEntries(
      Object.entries(NAMESPACE).filter(([key]) => key !== 'stop_keeps_files'),
    );
    const flagless = fillFromPreset(
      machineForm(stored, 1),
      boxPresets([withPresets([noFlag])])[0]!,
    );
    expect(machineBody(flagless, stored).config).toMatchObject({ stop: NAMESPACE.stop });
    expect('stop_keeps_files' in machineBody(flagless, stored).config).toBe(false);
    expect(carriedWords(flagless, stored)).toBe(
      "Filled from namespace. It also sets the box's stop command, and removes the keep-files-on-stop setting this box had. Nothing is saved until Save machine.",
    );
    // Without a fill, what the form doesn't show stays as stored.
    expect(machineBody(machineForm(stored, 1), stored).config).toMatchObject({
      stop: ['s', '{name}'],
    });
    expect(carriedWords(machineForm(stored, 1), stored)).toBeNull();
  });

  it('never fill a masked value: the preset says where the secret-shaped value is', () => {
    const [masked, fine] = boxPresets([withPresets([MASKED, NAMESPACE])]);
    expect(presetProblem(masked!)).toBe(
      'providers.json has a secret-shaped value in create: remove it there.',
    );
    expect(presetProblem(fine!)).toBeNull();
  });

  it('never fill a carried stop the save would refuse, or a target or work_dir the runner would', () => {
    const one = (over: object) => boxPresets([withPresets([{ ...NAMESPACE, ...over }])])[0]!;
    const stop =
      "providers.json has a value in stop that a box can't use (a shell or a credential): change it there.";
    expect(presetProblem(one({ stop: ['devbox', 'stop', '{name}', '--token=made-up'] }))).toBe(
      stop,
    );
    expect(presetProblem(one({ stop: ['bash', '-c', 'devbox stop {name}'] }))).toBe(stop);
    for (const target of ['a box', 'api_key=made-up', '-oProxyCommand=x'])
      expect(presetProblem(one({ target })), target).toBe(
        "providers.json has a target that a box can't use: change it there.",
      );
    for (const work_dir of ['workers', '/', '/srv/../etc', 'line\nbreak', 'C:\\'])
      expect(presetProblem(one({ work_dir })), work_dir).toBe(
        "providers.json has a work_dir that a box can't use: change it there.",
      );
    // A folder named like a shell is still a folder, and a Windows folder is one too.
    for (const work_dir of ['/opt/sh', '/srv/command', 'C:\\workers'])
      expect(presetProblem(one({ work_dir })), work_dir).toBeNull();
  });
});

describe('the machine form', () => {
  it('says what is missing before anything is sent', () => {
    const ssh = {
      kind: 'ssh' as const,
      name: 'Home',
      slots: '1',
      sort: 1,
      target: 'h',
      work_dir: '/w',
    };
    expect(formProblem(ssh)).toBeNull();
    expect(formProblem({ ...ssh, name: ' ' })).toBe('Give the machine a name.');
    expect(formProblem({ ...ssh, name: 'x'.repeat(121) })).toBe(
      'A name is at most 120 characters.',
    );
    for (const slots of ['0', '1.5', '101'])
      expect(formProblem({ ...ssh, slots })).toBe('Slots is a whole number from 1 to 100.');
    // DKT-796: each missing one is named, then the runner's placement rules, as a box gets them.
    expect(formProblem({ ...ssh, target: ' ', work_dir: '' })).toBe(
      'An SSH machine needs its SSH target and working folder: without them no worker can start on it.',
    );
    expect(formProblem({ ...ssh, target: '' })).toBe(
      'An SSH machine needs its SSH target: without it no worker can start on it.',
    );
    expect(formProblem({ ...ssh, work_dir: '' })).toBe(
      'An SSH machine needs its working folder: without it no worker can start on it.',
    );
    // One table for Settings and the runner: what the form refuses, placement() refuses, and the
    // reverse. An SSH target's {name} is never filled, so it is refused like any brace.
    const targets: [string, boolean][] = [
      ['homebox', true],
      ['home-box.lan_2', true],
      ['me@homebox', false],
      ['homebox:22', false],
      ['-oProxyCommand=x', false],
      ['{name}.boxes.example', false],
      ['home box', false],
    ];
    for (const [target, ok] of targets) {
      expect(formProblem({ ...ssh, target }), target).toBe(ok ? null : SSH_TARGET_WORDS);
      if (ok) expect(placement({ config: { target, work_dir: '/w' } }).target).toBe(target);
      else expect(() => placement({ config: { target, work_dir: '/w' } }), target).toThrow();
    }
    const folders: [string, boolean][] = [
      ['/srv/work', true],
      ['C:\\workers', true],
      ['srv/work', false],
      ['/', false],
      ['C:\\', false],
      ['/srv/../etc', false],
      ['/srv/a"b', false],
    ];
    for (const [work_dir, ok] of folders) {
      expect(formProblem({ ...ssh, work_dir }), work_dir).toBe(ok ? null : SSH_WORK_DIR_WORDS);
      if (ok) expect(placement({ config: { target: 'h', work_dir } }).target).toBe('h');
      else expect(() => placement({ config: { target: 'h', work_dir } }), work_dir).toThrow();
    }
    // The editor's line is for a saved value the runner can't use, not for one being typed.
    const usable = fx.machine({ kind: 'ssh', config: { target: 'homebox', work_dir: '/w' } });
    expect(storedSshProblem({ ...ssh, target: 'me@homebox' }, usable)).toBeNull();
    // This PC alone may follow Workers at once.
    expect(formProblem({ kind: 'local', name: 'This PC', slots: '', sort: 0 })).toBeNull();
    const box = {
      kind: 'box' as const,
      name: 'Boxes',
      slots: '1',
      sort: 2,
      provider: 'p',
      create: 'p create',
      reach: 'p ssh',
      list: 'p list',
      delete: 'p rm',
      setup: '',
      price: '0.2',
      cap: '20',
      target: '{name}.boxes.example',
      work_dir: '/srv/workers',
    };
    expect(formProblem(box)).toBeNull();
    expect(formProblem({ ...box, provider: '' })).toBe('Name the provider.');
    // DKT-794: each missing one is named; the runner's placement rules, as presets get them.
    expect(formProblem({ ...box, target: ' ', work_dir: '' })).toBe(
      'A box provider needs its SSH target and working folder: without them no worker can start on its boxes.',
    );
    expect(formProblem({ ...box, target: '' })).toBe(
      'A box provider needs its SSH target: without it no worker can start on its boxes.',
    );
    expect(formProblem({ ...box, work_dir: undefined })).toBe(
      'A box provider needs its working folder: without it no worker can start on its boxes.',
    );
    for (const target of ['a box', '-oProxyCommand=x', '{name}/x', 'user@{name}'])
      expect(formProblem({ ...box, target }), target).toBe(BOX_TARGET_WORDS);
    for (const work_dir of ['workers', '/', '/srv/../etc', 'C:\\', 'a"b'])
      expect(formProblem({ ...box, work_dir }), work_dir).toBe(WORK_DIR_WORDS);
    // A plain alias without {name}, and a Windows folder, are the runner's to take.
    for (const ok of [{ target: 'onebox' }, { work_dir: 'C:\\workers' }])
      expect(formProblem({ ...box, ...ok })).toBeNull();
    expect(formProblem({ ...box, list: '' })).toBe(
      'The list command is a program and its arguments, with no shell and no credential.',
    );
    expect(formProblem({ ...box, setup: 'sh -c x' })).toBe(
      'The setup command is a program and its arguments, with no shell and no credential.',
    );
    for (const price of [{ cap: '' }, { price: '100001' }])
      expect(formProblem({ ...box, ...price })).toBe(
        'Set the hourly price and the weekly cap in dollars, up to 100,000.',
      );
  });
});

describe('the screen', () => {
  beforeEach(() => {
    vi.setSystemTime(NOW);
    api.settings.mockResolvedValue({ settings });
    api.chats.mockResolvedValue(chatAnswer);
    api.workflow.mockResolvedValue({ source: 'default', content_md: '', version_no: 0 });
    api.workers.mockResolvedValue(
      fx.data({
        machines: [
          fx.machine({ facts: { github_token_projects: ['RCP'], free_memory_mb: 9318 } }),
          fx.box(),
        ],
        groups: [fx.group([fx.row({ agent_tokens: null, cost_usd: null })], { held: true })],
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
    vi.useRealTimers();
  });
  function show() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <WorkerSettings projects={[{ key: 'RCP', name: 'Recipes' }] as never} scope="RCP" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return qc;
  }
  const saveButton = () => screen.getByRole('button', { name: 'Save worker settings' });
  const editDocket = async () =>
    fireEvent.change(await screen.findByLabelText('Who starts workers'), {
      target: { value: 'docket' },
    });

  it('saves the settings with the stored hold and version', async () => {
    api.settings.mockResolvedValue({ settings: { ...settings, held: true } });
    api.save.mockResolvedValue({ settings: { ...settings, version: 4 }, waiting: [] });
    show();
    fireEvent.change(await screen.findByLabelText('Who starts workers'), {
      target: { value: 'docket' },
    });
    fireEvent.change(screen.getByLabelText('Workers at once'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Your own starts'), {
      target: { value: 'within_caps' },
    });
    fireEvent.change(screen.getByLabelText('Wait when free memory is under'), {
      target: { value: '2048' },
    });
    fireEvent.change(screen.getByLabelText('Implementer agent'), { target: { value: 'Claude' } });
    fireEvent.click(screen.getByText('Readiness verifier, planner, investigator'));
    fireEvent.change(screen.getByLabelText('Planner agent'), { target: { value: 'Gemini' } });
    fireEvent.change(screen.getByLabelText('Claude sign-in on other machines'), {
      target: { value: 'copy_from_this_pc' },
    });
    expect(screen.getByText(/New starts are held\. Release them on/)).toBeTruthy();
    const roles = screen.getByRole('region', { name: 'Agents by role' });
    expect(roles.textContent).toContain('Gemini, then Codex');
    expect(within(roles).queryByRole('option', { name: 'Elsewhere' })).toBeNull();
    expect(within(roles).getAllByRole('option', { name: 'Gemini (signed out)' })).toHaveLength(5);
    expect(within(roles).getAllByRole('option', { name: 'Qwen (not working)' })).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Save worker settings' }));
    await waitFor(() => expect(api.save).toHaveBeenCalled());
    const body = api.save.mock.calls[0]![0].body;
    expect(api.save.mock.calls[0]![0].params).toEqual({ key: 'RCP' });
    expect(body).toMatchObject({
      started_by: 'docket',
      total_workers: 5,
      own_starts: 'within_caps',
      memory_threshold_mb: 2048,
      role_agents: { implementer: 'Claude', reviewer: 'Claude', planner: 'Gemini' },
      remote_sign_in: { Codex: 'copy_from_this_pc', Claude: 'copy_from_this_pc' },
      held: true,
      expected_version: 3,
    });
  });

  it('empties Workers at once to Docket’s run limit', async () => {
    api.settings.mockResolvedValue({ settings: { ...settings, total_workers: 4 } });
    api.save.mockResolvedValue({ settings, waiting: [] });
    show();
    fireEvent.change(await screen.findByLabelText('Workers at once'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save worker settings' }));
    await waitFor(() => expect(api.save).toHaveBeenCalled());
    expect(api.save.mock.calls[0]![0].body.total_workers).toBeNull();
  });

  it('refuses Workers at once outside 1 to 100 before sending', async () => {
    show();
    fireEvent.change(await screen.findByLabelText('Workers at once'), { target: { value: '101' } });
    fireEvent.click(saveButton());
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Workers at once is a whole number from 1 to 100.',
    );
    expect(api.save).not.toHaveBeenCalled();
  });

  it('waits for the agents before Save, so a stored copy is never rewritten', async () => {
    let answer!: (value: unknown) => void;
    api.chats.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    api.save.mockResolvedValue({ settings, waiting: [] });
    show();
    await editDocket();
    expect(saveButton().hasAttribute('disabled')).toBe(true);
    answer(chatAnswer);
    await waitFor(() => expect(saveButton().hasAttribute('disabled')).toBe(false));
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalled());
    expect(api.save.mock.calls[0]![0].body.remote_sign_in).toEqual({ Codex: 'copy_from_this_pc' });
  });

  it('keeps Save off and says why while the agents cannot be read', async () => {
    api.chats.mockRejectedValue(new Error('Chats could not be read.'));
    show();
    await editDocket();
    const signIns = screen.getByRole('region', { name: 'Sign-ins for other machines' });
    expect(await within(signIns).findByText('Chats could not be read.')).toBeTruthy();
    expect(saveButton().hasAttribute('disabled')).toBe(true);
  });

  it('keeps a stored copy while the runner has not reported its agents', async () => {
    api.chats.mockResolvedValue({ ...chatAnswer, runner: null });
    api.save.mockResolvedValue({ settings, waiting: [] });
    show();
    const signIns = await screen.findByRole('region', { name: 'Sign-ins for other machines' });
    await waitFor(() =>
      expect(signIns.textContent).toContain(
        'The sign-ins show once the runner reports its agents.',
      ),
    );
    await editDocket();
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalled());
    expect(api.save.mock.calls[0]![0].body.remote_sign_in).toEqual({ Codex: 'copy_from_this_pc' });
  });

  it('sends the version the draft was made from, so a change since is a conflict', async () => {
    api.save.mockRejectedValue(conflict());
    const qc = show();
    await editDocket();
    api.settings.mockResolvedValue({ settings: { ...settings, version: 4 } });
    await qc.refetchQueries({ queryKey: queryKeys.workerSettings('RCP') });
    await waitFor(() => expect(saveButton().hasAttribute('disabled')).toBe(false));
    fireEvent.click(saveButton());
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Worker settings changed since you opened them.',
    );
    expect(api.save.mock.calls[0]![0].body.expected_version).toBe(3);
  });

  it('says how to start the runner while it is off', async () => {
    api.workers.mockResolvedValue(fx.data({ runner: { state: 'off', last_seen_at: null } }));
    show();
    const machines = await screen.findByRole('region', { name: 'Machines' });
    const link = await within(machines).findByRole('link', { name: 'How to start it' });
    expect(link.getAttribute('href')).toBe('/settings#chats');
  });

  it('leaves the kit border and look on every control', async () => {
    // Read from disk: a `?raw` import of CSS is empty under vitest.
    const css = readFileSync(`${__dirname}/workerSettings.css`, 'utf8');
    expect(css).toContain('.tl .ws select');
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g))
      if (/\b(select|input|textarea)\b/.test(selector!))
        expect(body).not.toMatch(/border|background|color|padding/);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a machine…' }));
    fireEvent.change(await screen.findByLabelText('Kind'), { target: { value: 'box' } });
    await screen.findByLabelText('Namespace weekly cap in dollars');
    const plain = document.querySelectorAll('input:not([type=checkbox]):not(.input)');
    expect([...plain].map((input) => input.id)).toEqual([]);
  });

  it('says what a refused save means and keeps the draft', async () => {
    api.save.mockRejectedValueOnce(
      Object.assign(new Error('Worker settings changed since you read them. Reload and retry.'), {
        code: 'conflict',
      }),
    );
    show();
    fireEvent.change(await screen.findByLabelText('Who starts workers'), {
      target: { value: 'docket' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save worker settings' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Worker settings changed since you opened them.',
    );
    expect(screen.getByLabelText<HTMLSelectElement>('Who starts workers').value).toBe('docket');
    api.save.mockRejectedValueOnce(
      Object.assign(new Error('Number must be less than or equal to 100'), { code: 'validation' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save worker settings' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')?.textContent).toContain(
        'Number must be less than or equal to 100',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>('Who starts workers').value).toBe('orca'),
    );
  });

  it('shows sign-ins, the warning beside Copy, the token state and no secret', async () => {
    api.workers.mockResolvedValue(
      fx.data({
        machines: [
          fx.machine({
            facts: { github_token_projects: ['DKT'], token: 'ghp_SECRETSECRETSECRETSECRET' },
          }),
        ],
      }),
    );
    show();
    const signIns = await screen.findByRole('region', { name: 'Sign-ins for other machines' });
    const codex = within(signIns).getByLabelText('Codex sign-in on other machines');
    expect((codex as HTMLSelectElement).value).toBe('copy_from_this_pc');
    expect(within(signIns).getAllByText(SIGN_OUT_WARNING)).toHaveLength(1);
    expect(within(signIns).queryByLabelText('Gemini sign-in on other machines')).toBeNull();
    expect(
      within(signIns)
        .getByText(/Gemini/)
        .closest('[data-sign-in]')?.textContent,
    ).toContain('Signed in on that machine');
    expect(await within(signIns).findByText('No token saved')).toBeTruthy();
    expect(within(signIns).getByText(GITHUB_TOKEN_STEP('RCP'))).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ghp_|SECRET/);
  });

  it('shows the machines, the cloud cap meter, epic costs and the epic hold', async () => {
    show();
    const machines = await screen.findByRole('region', { name: 'Machines' });
    expect(await within(machines).findByText('Namespace')).toBeTruthy();
    expect(within(machines).getByRole('button', { name: 'Edit Namespace' })).toBeTruthy();
    const spending = screen.getByRole('region', { name: 'Cloud spending' });
    expect(spending?.textContent).toContain('~$3.40 of $20.00 a week');
    expect(spending?.textContent).toContain('Execution capacity');
    expect(spending?.textContent).toContain('~$12.60');
    expect(spending?.textContent).toContain('Tokens not reported');
    expect(spending?.textContent).toContain('Estimates are not bills.');
    expect(screen.getByText(/Execution capacity holds its new starts\./)).toBeTruthy();
    expect(screen.queryByText(/New starts are held/)).toBeNull();
    expect(screen.getByRole('region', { name: /^Workers for Recipes/ }).textContent).toContain(
      '4 per epic',
    );
  });

  it('saves a new weekly cap for a box with its stored version', async () => {
    api.workers.mockResolvedValue(fx.data({ machines: [fx.box({ version: 5 })] }));
    api.update.mockResolvedValue({ machine: fx.box({ weekly_cap_usd: 30, version: 2 }) });
    show();
    const spending = await screen.findByRole('region', { name: 'Cloud spending' });
    const cap = await within(spending).findByLabelText('Namespace weekly cap in dollars');
    fireEvent.change(cap, { target: { value: '30' } });
    fireEvent.click(within(spending).getByRole('button', { name: 'Save cap for Namespace' }));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    const { params, body } = api.update.mock.calls[0]![0];
    expect(params).toEqual({ id: 'wm_box' });
    expect(body).toMatchObject({ weekly_cap_usd: 30, expected_version: 5, kind: 'box' });
  });

  /** A box with its SSH target and working folder (DKT-794). */
  const placed = (over: Parameters<typeof fx.box>[0] = {}) =>
    fx.box({
      ...over,
      config: { ...fx.box().config, target: '{name}.boxes.example', work_dir: '/srv/workers' },
    });

  it('edits a machine at the version it was opened at, and says when it changed', async () => {
    api.workers.mockResolvedValue(fx.data({ machines: [placed({ version: 7 })] }));
    api.update.mockRejectedValue(conflict());
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Namespace' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Namespace' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save machine' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'This machine changed since you opened it. Close and open it again.',
    );
    expect(api.update.mock.calls[0]![0].body.expected_version).toBe(7);
  });

  it('keeps the editor’s Save focusable while it saves, and sends once', async () => {
    let finish!: (value: unknown) => void;
    api.create.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a machine…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a machine' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Home server' } });
    fireEvent.change(within(dialog).getByLabelText('SSH target'), { target: { value: 'h' } });
    fireEvent.change(within(dialog).getByLabelText('Working folder'), { target: { value: '/w' } });
    const add = within(dialog).getByRole('button', { name: 'Add machine' });
    fireEvent.click(add);
    await waitFor(() => expect(add.getAttribute('aria-disabled')).toBe('true'));
    expect(add.hasAttribute('disabled')).toBe(false);
    fireEvent.click(add);
    expect(api.create).toHaveBeenCalledTimes(1);
    finish({ machine: fx.machine({ id: 'wm_new', kind: 'ssh' }) });
  });

  it('adds an SSH machine through the editor', async () => {
    api.create.mockResolvedValue({ machine: fx.machine({ id: 'wm_new', kind: 'ssh' }) });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a machine…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a machine' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Home server' } });
    fireEvent.change(within(dialog).getByLabelText('SSH target'), {
      target: { value: 'homebox' },
    });
    fireEvent.change(within(dialog).getByLabelText('Working folder'), {
      target: { value: '/w' },
    });
    fireEvent.change(within(dialog).getByLabelText('Slots'), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add machine' }));
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    expect(api.create.mock.calls[0]![0].body).toMatchObject({
      project_key: 'RCP',
      kind: 'ssh',
      name: 'Home server',
      slots: 2,
      sort: 2,
      config: { target: 'homebox', work_dir: '/w' },
    });
  });

  it('refuses an SSH machine whose target or working folder the runner refuses (DKT-796)', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a machine…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a machine' });
    const type = (label: string, text: string) =>
      fireEvent.change(within(dialog).getByLabelText(label), { target: { value: text } });
    const refused = async (target: string, work_dir: string, words: string) => {
      // The runner's own placement() refuses the machine as Settings would have saved it.
      expect(() => placement({ config: { target, work_dir } }), `${target} ${work_dir}`).toThrow();
      type('SSH target', target);
      type('Working folder', work_dir);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Add machine' }));
      await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(words));
    };
    type('Name', 'Home server');
    await refused(
      'me@homebox',
      '/srv/work',
      'The SSH target is a host alias from your SSH config: letters, digits, dots, dashes and underscores, starting with a letter or digit. Put a user or port in the SSH config, not here.',
    );
    await refused(
      'homebox',
      'srv/work',
      "The working folder is a full path on that machine, such as /home/me/workers: not a drive or / alone, with no '..' and no double quote.",
    );
    expect(api.create).not.toHaveBeenCalled();
  });

  it('says a saved SSH machine’s value the runner can’t use, until it is changed (DKT-796)', async () => {
    const saved = fx.machine({
      id: 'wm_ssh',
      name: 'Home server',
      kind: 'ssh',
      config: { target: 'me@homebox', work_dir: '/srv/../work' },
    });
    api.workers.mockResolvedValue(fx.data({ machines: [fx.machine(), saved] }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Home server' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Home server' });
    expect(
      within(dialog).getByText(
        "This SSH machine's SSH target and working folder can't be used, so no worker can start on it. Change them and save.",
      ),
    ).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('SSH target'), {
      target: { value: 'homebox' },
    });
    expect(
      within(dialog).getByText(
        "This SSH machine's working folder can't be used, so no worker can start on it. Change it and save.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save machine' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(SSH_WORK_DIR_WORDS);
    expect(api.update).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Working folder'), {
      target: { value: '/srv/work' },
    });
    expect(within(dialog).queryByText(/so no worker can start on it/)).toBeNull();
  });

  it('keeps the editor open with the server’s words on a refusal', async () => {
    api.create.mockRejectedValue(
      Object.assign(new Error('Set the box hourly price and weekly cap before saving it.'), {
        code: 'validation',
      }),
    );
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a machine…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a machine' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Home server' } });
    fireEvent.change(within(dialog).getByLabelText('SSH target'), { target: { value: 'h' } });
    fireEvent.change(within(dialog).getByLabelText('Working folder'), { target: { value: '/w' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add machine' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Set the box hourly price and weekly cap before saving it.',
    );
  });

  it('says nothing of memory until the machines are read', async () => {
    api.settings.mockResolvedValue({ settings: { ...settings, memory_threshold_mb: 2048 } });
    api.workers.mockReturnValue(new Promise(() => {}));
    show();
    await screen.findByLabelText('Wait when free memory is under');
    expect(screen.queryByText(MEMORY_UNKNOWN)).toBeNull();
  });

  it('says beside the memory rule that it holds nothing while no machine reports memory', async () => {
    api.settings.mockResolvedValue({ settings: { ...settings, memory_threshold_mb: 2048 } });
    api.workers.mockResolvedValue(fx.data({ machines: [fx.machine({ facts: {} })] }));
    show();
    expect(
      await screen.findByText(
        'No machine reports its free memory yet, so this rule holds no start until one does.',
      ),
    ).toBeTruthy();
  });
  const openBoxEditor = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Add a machine…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a machine' });
    fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'box' } });
    return dialog;
  };
  const value = (dialog: HTMLElement, label: string) =>
    (within(dialog).getByLabelText(label) as HTMLInputElement).value;

  it('fills a box provider from a preset, and saves nothing until Add machine (DKT-787)', async () => {
    api.workers.mockResolvedValue(fx.data({ machines: [withPresets([NAMESPACE])] }));
    api.create.mockResolvedValue({ machine: fx.box({ id: 'wm_new' }) });
    show();
    const dialog = await openBoxEditor();
    const fill = within(dialog).getByRole('button', { name: 'Fill from a preset' });
    expect(fill.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(fill);
    const menu = within(dialog).getByRole('menu', { name: 'Presets' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /namespace/ }));
    expect(within(dialog).queryByRole('menu')).toBeNull();
    expect(value(dialog, 'Provider')).toBe('namespace');
    expect(value(dialog, 'Create command')).toMatch(/^devbox create --name \{name\}/);
    expect(value(dialog, 'Reach command')).toBe('devbox configure-ssh {name}');
    expect(value(dialog, 'Slots')).toBe('3');
    expect(value(dialog, 'Hourly price in dollars')).toBe('0.24');
    expect(value(dialog, 'Weekly cap in dollars')).toBe('20');
    expect(within(dialog).getByRole('status').textContent).toMatch(
      /Nothing is saved until Add machine/,
    );
    expect(api.create).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Namespace' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add machine' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]![0].body).toMatchObject({
      kind: 'box',
      name: 'Namespace',
      slots: 3,
      hourly_price_usd: 0.24,
      weekly_cap_usd: 20,
      config: shipped.namespace!.config,
    });
  });

  it('moves through the preset menu by key, and Escape and Tab close it but not the dialog (DKT-787)', async () => {
    api.workers.mockResolvedValue(fx.data({ machines: [withPresets([NAMESPACE, MASKED])] }));
    show();
    const dialog = await openBoxEditor();
    const fill = within(dialog).getByRole('button', { name: 'Fill from a preset' });
    fireEvent.click(fill);
    const menu = within(dialog).getByRole('menu', { name: 'Presets' });
    const [first, last] = within(menu).getAllByRole('menuitem');
    expect(document.activeElement).toBe(first);
    for (const [key, to] of [
      ['ArrowDown', last],
      ['ArrowDown', first],
      ['ArrowUp', last],
      ['Home', first],
      ['End', last],
    ] as const) {
      fireEvent.keyDown(document.activeElement!, { key });
      expect(document.activeElement, key).toBe(to);
    }
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    // The same dialog is still open (a closed one would leave this element detached).
    expect(dialog.isConnected).toBe(true);
    expect(within(dialog).queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(fill);
    fireEvent.click(fill);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(within(dialog).queryByRole('menu')).toBeNull();
  });

  it('lists a preset with a masked value as one it cannot fill, with the reason (DKT-787)', async () => {
    api.workers.mockResolvedValue(fx.data({ machines: [withPresets([MASKED])] }));
    show();
    const dialog = await openBoxEditor();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fill from a preset' }));
    const item = within(dialog).getByRole('menuitem', { name: /leaky/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toContain(
      'providers.json has a secret-shaped value in create: remove it there.',
    );
    fireEvent.click(item);
    expect(value(dialog, 'Provider')).toBe('');
    expect(value(dialog, 'Create command')).toBe('');
    expect(document.body.textContent).not.toMatch(/ghp_|github_pat_/);
  });

  it('offers no preset while the runner has sent none (an older runner) (DKT-787)', async () => {
    api.workers.mockResolvedValue(fx.data({ machines: [fx.machine({ facts: {} })] }));
    show();
    const dialog = await openBoxEditor();
    expect(within(dialog).getByLabelText('Provider')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Fill from a preset' })).toBeNull();
  });

  it('says a stored box without its SSH target or working folder can start no worker (DKT-794)', async () => {
    api.workers.mockResolvedValue(fx.data({ machines: [fx.box()] }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Namespace' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Namespace' });
    const line =
      'This box provider has no SSH target and no working folder, so no worker can start on it. Set them and save.';
    expect(within(dialog).getByText(line)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('SSH target'), {
      target: { value: '{name}.boxes.example' },
    });
    expect(
      within(dialog).getByText(
        'This box provider has no working folder, so no worker can start on it. Set it and save.',
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save machine' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'A box provider needs its working folder: without it no worker can start on its boxes.',
    );
    expect(api.update).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Working folder'), {
      target: { value: '/srv/workers' },
    });
    expect(within(dialog).queryByText(/so no worker can start on it/)).toBeNull();
    // The hint says what {name} does, in words.
    expect(
      within(dialog).getByLabelText('SSH target').getAttribute('aria-describedby'),
    ).toBeTruthy();
    expect(dialog.textContent).toContain("Docket puts in each box's own name");
  });

  it('adds a box provider by hand that the runner can place a worker on (DKT-794)', async () => {
    api.workers.mockResolvedValue(fx.data({ machines: [fx.machine({ facts: {} })] }));
    api.create.mockResolvedValue({ machine: fx.box({ id: 'wm_new' }) });
    show();
    const dialog = await openBoxEditor();
    const type = (label: string, text: string) =>
      fireEvent.change(within(dialog).getByLabelText(label), { target: { value: text } });
    type('Name', 'Boxes');
    type('Provider', 'madeup');
    type('Create command', 'madeup create {name}');
    type('Reach command', 'madeup ssh-config {name}');
    type('List command', 'madeup list');
    type('Delete command', 'madeup delete {name}');
    type('SSH target', '{name}.boxes.example');
    type('Working folder', '/srv/workers');
    type('Hourly price in dollars', '0.2');
    type('Weekly cap in dollars', '10');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add machine' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const body = api.create.mock.calls[0]![0].body;
    expect(body.config).toMatchObject({ target: '{name}.boxes.example', work_dir: '/srv/workers' });
    // box-loop's own check, then its placement once {name} is the box's name (as ownMachine does).
    const machine = { name: body.name, config: body.config };
    expect(boxSettingProblem(machine)).toBeUndefined();
    const name = boxName('dp_01M9ZWTZ0NJV9K3V6AY3V3B10C', 'abcd2345');
    const target = body.config.target.replaceAll('{name}', name);
    expect(placement({ config: { ...body.config, target } })).toMatchObject({
      target: `${name}.boxes.example`,
      workDir: '/srv/workers',
    });
  });
});
