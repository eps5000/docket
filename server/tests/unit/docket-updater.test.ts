/** DKT-106: the host updater's observable request, reporting and recovery behavior. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '..', '..', '..');
const load = (name: string) =>
  import(/* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-deploy/lib', name)).href);
const { serveOnce } = await load('updater.mjs');
const { readState, saveState } = await load('state.mjs');
const { updaterApi } = await load('updater.mjs');
const { censusHolds } = await load('census.mjs');
type Report = {
  attempt_id?: string;
  requested_by?: string;
  from_version?: string;
  requested_at?: string;
  seq: number;
  stage: string;
  state: string;
  outcome?: string;
  detail?: string;
  restore_point?: { backup: string };
};
type DeploySys = { out: (line: string) => void };
type DeployCfg = { runsRule?: string };
type DeployOpts = { expectedDigest?: string; requireParked?: boolean };
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const request = (id = 'upd_12345678', when = 'now') => ({
  id,
  version: '0.2.0',
  when,
  state: 'pending',
  requested_at: new Date().toISOString(),
});
const census = (open = [] as string[], parked = ['run_parked']) => ({
  open: open.map((run_id) => ({ run_id })),
  open_total: open.length,
  parked: parked.map((run_id) => ({ run_id })),
  parked_total: parked.length,
});
function setup() {
  const stateDir = mkdtempSync(join(tmpdir(), 'docket-updater-'));
  dirs.push(stateDir);
  let clock = 1_000_000;
  const sys = {
    platform: 'win32',
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    out: (_s: string) => {},
  };
  const cfg = {
    stateDir,
    container: 'docket-proof',
    composeFiles: ['compose.yaml'],
    quietWaitMinutes: 0.001,
    includePrereleases: false,
  };
  const reports = new Map<number, Report>();
  const report = async (body: Report) => {
    reports.set(body.seq, body);
    return { recorded: true };
  };
  const verify = async () => ({
    manifest: { commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}`, min_updater: '0.1.1' },
  });
  return { sys, cfg, reports, report, verify };
}

describe('docket-deploy serve', () => {
  it('allows ended open runs only for an explicit now update and always checks parked custody', () => {
    const baseline = {
      restarted: [],
      parked: { ticket: { id: 'run_parked', version: 1 } },
      parkedIds: ['run_parked'],
    };
    const c = {
      open: [],
      parked: [{ id: 'run_parked', item_id: 'ticket', version: 1 }],
      leases: [],
      writes: [],
      restarted: [{ id: 'run_ended', item_id: 'ticket2' }],
    };
    expect(
      censusHolds(c, { rule: 'live', baseline, requireParked: true, allowEndedRuns: true, now: 0 }),
    ).toEqual([]);
    expect(censusHolds(c, { rule: 'live', baseline, requireParked: true, now: 0 })).toEqual([
      expect.stringMatching(/runs ended/),
    ]);
    expect(
      censusHolds(
        { ...c, parked: [] },
        { rule: 'live', baseline, requireParked: true, allowEndedRuns: true, now: 0 },
      ),
    ).toEqual([expect.stringMatching(/parked set changed/)]);
  });

  it('allows a quiet request with only parked runs', async () => {
    const h = setup();
    let calls = 0;
    await serveOnce(h.sys, h.cfg, {
      deps: {
        next: async () => ({ request: request('upd_parked123', 'quiet'), census: census() }),
        report: h.report,
        verify: h.verify,
        deploy: async () => {
          calls++;
          return 0;
        },
      },
    });
    expect(calls).toBe(1);
    expect(readState(h.cfg).outcome).toBe('updated');
  });

  it('uses the configured URL and optional bearer credential without needing one in local trust', async () => {
    const calls: { url: string; authorization?: string }[] = [];
    const sys = {
      http: async (url: string, opts: { headers: { authorization?: string } }) => {
        calls.push({ url, authorization: opts.headers.authorization });
        return { status: 200, text: '{}' };
      },
    };
    await updaterApi(sys, { url: 'http://127.0.0.1:7431' }, '/api/updater/next');
    await updaterApi(
      sys,
      { url: 'https://example.test', updaterCredential: 'test-value' },
      '/api/updater/next',
    );
    expect(calls).toEqual([
      { url: 'http://127.0.0.1:7431/api/updater/next', authorization: undefined },
      { url: 'https://example.test/api/updater/next', authorization: 'Bearer test-value' },
    ]);
    await expect(
      updaterApi(sys, { url: 'http://example.test' }, '/api/updater/next'),
    ).rejects.toThrow(/HTTPS/);
  });

  it('holds a quiet request when open runs remain; parked runs alone never block', async () => {
    const h = setup();
    let calls = 0;
    const next = async () => ({
      request: request('upd_quiet123', 'quiet'),
      census: census(['run_open']),
    });
    await serveOnce(h.sys, h.cfg, {
      deps: {
        next,
        report: h.report,
        verify: h.verify,
        deploy: async () => {
          calls++;
          return 0;
        },
      },
    });
    expect(calls).toBe(0);
    expect(readState(h.cfg).outcome).toBe('held');
    expect([...h.reports.values()].filter((r) => r.outcome)).toHaveLength(1);
    expect([...h.reports.values()].at(-1)!.detail).toMatch(/Still busy/);
  });

  it('runs a verified now request once, reports stage starts and ends, then replays one outcome after Docket loses its state', async () => {
    const h = setup();
    const seen: { cfg: DeployCfg; opts: DeployOpts }[] = [];
    const next = async () => ({ request: request(), census: census(['run_open']) });
    const deploy = async (sys: DeploySys, cfg: DeployCfg, opts: DeployOpts) => {
      seen.push({ cfg, opts });
      for (const line of [
        { stage: 'gates', result: 'running', detail: 'gates started' },
        { stage: 'gates', result: 'pass', detail: 'gates green' },
        { stage: 'backup', result: 'running', detail: 'backup started' },
        { stage: 'backup', result: 'pass', detail: 'backup saved' },
        { stage: 'dev', result: 'running', detail: 'dev started' },
        { stage: 'dev', result: 'pass', detail: 'dev proved' },
        {
          stage: 'recovery',
          result: 'ready',
          data: {
            previous_ref: 'old',
            archive: 'backup.zip',
            backup_at: new Date().toISOString(),
            baseline: { restarted: [], parkedIds: ['run_parked'] },
          },
        },
        { stage: 'swap', result: 'running', detail: 'swapping production' },
        { stage: 'swap', result: 'pass', detail: 'swapped' },
        { stage: 'readback', result: 'running', detail: 'readback started' },
        { stage: 'readback', result: 'pass', detail: 'readback passed' },
        { stage: 'result', result: 'deployed', detail: 'done', data: { exit: 0 } },
      ])
        sys.out(JSON.stringify(line));
      return 0;
    };
    const readCensus = async () => ({
      restarted: [{ id: 'run_open' }],
      parked: [{ id: 'run_parked' }],
    });
    await serveOnce(h.sys, h.cfg, {
      deps: { next, report: h.report, verify: h.verify, deploy, readCensus },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.cfg.runsRule).toBe('live');
    expect(seen[0]!.opts.expectedDigest).toBe(`sha256:${'b'.repeat(64)}`);
    expect(seen[0]!.opts.requireParked).toBe(true);
    expect([...h.reports.values()].map((r) => [r.stage, r.state])).toContainEqual([
      'dev_copy',
      'passed',
    ]);
    expect([...h.reports.values()].at(-1)).toMatchObject({
      outcome: 'updated',
      runs_ended: ['run_open'],
      parked_kept: true,
    });
    h.reports.clear(); // Docket restarted from the pre-swap database.
    await serveOnce(h.sys, h.cfg, {
      deps: {
        next: async () => ({ request: null }),
        status: async () => ({ attempt: null }),
        report: h.report,
        readCensus,
      },
    });
    expect([...h.reports.values()].filter((r) => r.outcome)).toHaveLength(1);
    expect(seen).toHaveLength(1);
    const stageCount = readState(h.cfg).reports.length;
    h.reports.clear();
    await serveOnce(h.sys, h.cfg, {
      deps: {
        next: async () => ({ request: null }),
        status: async () => ({
          attempt: { id: 'upd_12345678', outcome: 'updated', stages: Array(stageCount).fill(null) },
        }),
        report: h.report,
      },
    });
    expect(h.reports.size).toBe(0);
  });

  it('rolls back a swap interrupted by a stopped updater and keeps the restore point', async () => {
    const h = setup();
    const next = async () => ({ request: request(), census: census() });
    await expect(
      serveOnce(h.sys, h.cfg, {
        deps: {
          next,
          report: h.report,
          verify: h.verify,
          deploy: async (sys: DeploySys) => {
            sys.out(
              JSON.stringify({
                stage: 'recovery',
                result: 'ready',
                data: {
                  previous_ref: 'old',
                  archive: 'backup.zip',
                  backup_at: new Date().toISOString(),
                  previous_migrations: 4,
                  previous_tools: 1,
                  previous_ordinary_tools: ['a'],
                  previous_relay_tools: ['a'],
                  baseline: { restarted: [], parkedIds: ['run_parked'] },
                },
              }),
            );
            sys.out(
              JSON.stringify({ stage: 'swap', result: 'running', detail: 'swapping production' }),
            );
            throw new Error('interrupted');
          },
          rollback: async (_s: unknown, _c: unknown, opts: { verify: () => Promise<unknown> }) => {
            await opts.verify();
            return { restored: true };
          },
          readback: async () => ({ holds: [], facts: {} }),
          readCensus: async () => ({ restarted: [], parked: [{ id: 'run_parked' }] }),
        },
      }),
    ).resolves.toBe(true);
    expect(readState(h.cfg).outcome).toBe('rolled_back');
    expect([...h.reports.values()].filter((r) => r.outcome)).toHaveLength(1);
    expect([...h.reports.values()].at(-1)!.restore_point!.backup).toBe('backup.zip');
  });

  it.each(['valid', 'wrong name', 'invalid point'])(
    'recovers an unfinished swap after restart (%s)',
    async (scenario) => {
      const h = setup();
      saveState(h.cfg, {
        id: 'upd_restarted123',
        version: '0.2.0',
        when: 'now',
        outcome: null,
        reports: [
          {
            updater: { version: '0.1.0', host: 'windows' },
            attempt_id: 'upd_restarted123',
            version: '0.2.0',
            when: 'now',
            seq: 1,
            stage: 'swap',
            state: 'running',
          },
        ],
        swap_started: true,
        recovery: {
          previous_ref: 'old',
          archive: 'backup.zip',
          backup_at: new Date().toISOString(),
          previous_migrations: 4,
          previous_tools: scenario === 'invalid point' ? 1 : 2,
          previous_ordinary_tools: ['a'],
          previous_relay_tools: ['a', 'record_question_relay_discard'],
          baseline: { restarted: [], parkedIds: ['run_parked'] },
        },
      });
      let recovered = 0;
      await expect(
        serveOnce(h.sys, h.cfg, {
          deps: {
            status: async () => {
              throw new Error('Docket is restarting');
            },
            report: h.report,
            rollback: async (
              _s: unknown,
              _c: unknown,
              opts: { verify: () => Promise<unknown> },
            ) => {
              recovered++;
              await opts.verify();
              return {};
            },
            readback: async (_s: unknown, _c: unknown, { expected }: { expected: unknown }) => {
              const { verifyCatalog } = await load('proc.mjs');
              const sys = {
                http: async (
                  _url: string,
                  init: { body: string; headers: Record<string, string> },
                ) => {
                  const msg = JSON.parse(init.body);
                  if (msg.method === 'initialize')
                    return {
                      status: 200,
                      headers: new Headers({ 'mcp-session-id': msg.params.clientInfo.name }),
                    };
                  if (msg.method === 'notifications/initialized') return { status: 202 };
                  const tools = [{ name: 'a' }];
                  if (init.headers['mcp-session-id'] === 'docket-relay')
                    tools.push({
                      name: scenario === 'wrong name' ? 'wrong' : 'record_question_relay_discard',
                    });
                  return { status: 200, text: JSON.stringify({ result: { tools } }) };
                },
              };
              await verifyCatalog(sys, '', expected, ['a']);
              return { holds: [], facts: {} };
            },
            readCensus: async () => ({ restarted: [], parked: [{ id: 'run_parked' }] }),
          },
        }),
      ).rejects.toThrow(/restarting/);
      expect(recovered).toBe(scenario === 'invalid point' ? 0 : 1);
      if (scenario !== 'valid') {
        expect(readState(h.cfg).outcome).toBe('rollback_failed');
        return;
      }
      expect(readState(h.cfg).outcome).toBe('rolled_back');
      h.reports.clear();
      await serveOnce(h.sys, h.cfg, {
        deps: {
          next: async () => ({ request: null }),
          status: async () => ({ attempt: null }),
          report: h.report,
        },
      });
      expect([...h.reports.values()].filter((r) => r.outcome)).toHaveLength(1);
    },
  );

  it('retains every host attempt and re-reports a rolled-back attempt after database restore', async () => {
    const h = setup();
    const first = request('upd_first123');
    const second = request('upd_second123');
    const third = request('upd_third123');
    for (const item of [first, second, third]) {
      await serveOnce(h.sys, h.cfg, {
        deps: {
          next: async () => ({
            request: { ...item, requested_by: 'owner', from_version: '0.1.0' },
            running: { version: '0.1.0' },
            census: census(),
          }),
          report: h.report,
          verify: h.verify,
          status: async () => ({ attempt: null, history: [] }),
          deploy: async () => (item === third ? 3 : 0),
        },
      });
    }
    const state = readState(h.cfg);
    expect(state.history.map((a: { id: string }) => a.id)).toEqual([first.id, second.id]);
    expect(state.id).toBe(third.id);
    const replay: Report[] = [];
    await serveOnce(h.sys, h.cfg, {
      deps: {
        next: async () => ({ request: null }),
        status: async () => ({ attempt: null, history: [] }),
        report: async (body: Report) => {
          replay.push(body);
          return { recorded: true };
        },
      },
    });
    expect(replay.at(-1)).toMatchObject({
      attempt_id: third.id,
      requested_by: 'owner',
      from_version: '0.1.0',
      requested_at: third.requested_at,
      outcome: 'rolled_back',
    });
    expect(replay.some((r) => r.attempt_id === first.id)).toBe(true);
    expect(replay.some((r) => r.attempt_id === second.id)).toBe(true);
  });
});
