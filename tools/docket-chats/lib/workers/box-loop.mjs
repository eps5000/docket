import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, sep, isAbsolute } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { BOX_INSTANCE, boxName, createBoxCommands, usesDaytonaSetup } from './boxes.mjs';
import { maskText, openBoxStore } from './box-record.mjs';
import { createBoxSweep } from './box-sweep.mjs';
import { askpass, sshCloneUrl, placement, requestedWorker, limitStop } from './ssh.mjs';

// Carries out what the decision core (box-state.mjs) asks for, and decides nothing itself. Every
// event is saved before its action is called; tries and pauses are the core's. What happens at each
// step, and what Docket hears, is the table in docs/decisions/DKT-563.md.

const MINUTE = 60_000;
/** The longest time of each step that has no limit of its own, and the pause between two tries to reach a box. */
const TIMES = {
  prepare: 20 * MINUTE,
  launch: 5 * MINUTE,
  finish: 6 * MINUTE,
  pause: 3000,
  /** DKT-527: the longest push turn. */
  pushTurn: 10 * MINUTE,
};
/** DKT-700: a box put aside, or a store another process holds, is tried again this often (G3, gap 8). */
const AGAIN = 30_000;
/** Gap 9: how long a dispatch whose record can't be used is passed over before it is offered again. */
const SKIP_FOR = 30 * MINUTE;
/** G41: the pauses before a wake is tried again on a run that stayed parked, as on This PC. */
const wakePause = (tries) => Math.min(2 ** (tries - 1), 15) * MINUTE;
const requested = (entry) => requestedWorker(entry.dispatch);
const REPORTS = {
  report_starting: 'state',
  report_parked: 'state',
  end_dispatch: 'end',
  requeue_dispatch: 'requeue',
};
/** The statuses that are a certain no. Any other failure of a call leaves it unclear. */
const CERTAIN = {
  claim: [400, 404, 409],
  ...Object.fromEntries(
    [...Object.keys(REPORTS), 'report_deleted', 'tell'].map((kind) => [kind, [409]]),
  ),
};

/** `host` is what dispatch-loop.mjs shares: its requests, its custody file and the steps of a start. */
/**
 * G4: an event refused while the box is put aside comes again once it is back. A tick says nothing
 * new, and the same want as the last one queued (the owner's stop, repeated at each heartbeat) once.
 */
export function queueRefused(queue, event) {
  if (event.type === 'tick') return;
  const last = queue.at(-1);
  const same = ['type', 'want', 'by', 'reason'].every((key) => last?.[key] === event[key]);
  if (event.type === 'want' && same) return;
  queue.push(event);
}

/** DKT-447: what a box worker's agents reported, taken once, so that a repeated end is the same. */
export function endUsage(box, read) {
  if (!('endUsage' in box)) box.endUsage = read();
  return box.endUsage;
}

/** DKT-787: why a box machine's settings can't place a worker, or undefined. */
export function boxSettingProblem(machine) {
  const missing = ['target', 'work_dir'].filter((key) => !machine.config?.[key]);
  if (missing.length) return `${machine.name} has no ${missing.join(' and no ')}`;
}

export function boxStop(dispatch, reason) {
  const terminal = limitStop(dispatch, reason);
  return {
    type: 'want',
    want: terminal ? 'end' : 'park',
    by: terminal ? 'docket' : 'owner',
    reason: reason || 'Stopped by the owner',
  };
}

// Transport stays local to the runner. Settings only receives the public preset fields.
async function transport(machine, path = new URL('../../providers.json', import.meta.url)) {
  const provider = machine.config?.provider ?? machine.provider;
  let preset;
  if (provider) {
    try {
      const presets = JSON.parse(await readFile(path, 'utf8'));
      preset = Object.values(presets ?? {}).find(
        (row) => row?.config?.provider === provider,
      )?.config;
    } catch {
      // A local preset is optional.
    }
  }
  const { docket_link: link = preset?.docket_link ?? 'forward' } = machine.config ?? {};
  if (!['forward', 'stream'].includes(link)) throw new Error('Unknown box Docket link');
  return {
    docket_link: link,
    reach_each_connect: (machine.config?.reach_each_connect ?? preset?.reach_each_connect) === true,
  };
}

export async function docketLink(machine, path) {
  return (await transport(machine, path)).docket_link;
}

const git = promisify(execFile);
const snapshotStarts = new Map();

// Keep the checkout metadata outside the build context. Never follow a repository
// symlink into the host, even for COPY . and Dockerfile-specific ignore files.
export async function projectSnapshot(entry, settings, signal, tokenOf, progress = () => {}) {
  const { repository, base_ref: base } = entry.workspace;
  const file = settings.dockerfile.replaceAll('\\', '/');
  const refused = { result: 'refused', why: 'dockerfile' };
  if (
    !/^origin\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(base) ||
    base.includes('..') ||
    (!isAbsolute(repository) && !/^[\w.-]+\/[\w.-]+$/.test(repository)) ||
    repository.split(/[\\/]/).some((part) => part === '..' || part === '.') ||
    file.split('/').some((part) => !part || part === '.' || part === '..' || part.includes(':'))
  )
    return refused;
  const root = await mkdtemp(join(tmpdir(), 'docket-snapshot-'));
  try {
    const cwd = join(root, 'repo');
    const tree = join(root, 'tree');
    const options = { signal, timeout: 600000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } };
    const token = !isAbsolute(repository) && (await tokenOf(entry));
    const cloneEnv = { ...options.env };
    if (token) {
      const helper = join(root, 'askpass');
      await writeFile(helper, askpass('https://github.com'), { mode: 0o700 });
      Object.assign(cloneEnv, {
        LC_ALL: 'C',
        GIT_ASKPASS: helper,
        GIT_CONFIG_PARAMETERS: "'credential.helper='",
        DOCKET_GIT_PASSWORD: token,
      });
    }
    await git(
      'git',
      [
        'clone',
        '--no-checkout',
        '--depth=1',
        '--single-branch',
        '--branch',
        base.slice(7),
        '--',
        sshCloneUrl(repository),
        cwd,
      ],
      { ...options, env: cloneEnv },
    );
    const run = (...args) =>
      git('git', ['-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', ...args], {
        ...options,
        cwd,
      });
    await run('read-tree', base);
    const { stdout } = await run('--literal-pathspecs', 'ls-files', '--stage', '--', file);
    if (!/^100(644|755) /.test(stdout)) return refused;
    await run('checkout-index', '--all', '--prefix=' + tree + sep);
    return await startFromDockerfile({
      project: entry.dispatch.project_key,
      progress,
      dockerfile: join(tree, file),
      size: settings.size,
      commands: entry.commands(),
      name: entry.name,
      signal,
      limitMs: settings.time_limits.snapshot_min * MINUTE,
    });
  } catch {
    return refused;
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

// Serialize through creation so a concurrent new revision cannot prune the
// snapshot between its activation and the first sandbox referencing it.
async function startFromDockerfile({
  progress,
  project,
  dockerfile,
  size,
  commands,
  name,
  signal,
  limitMs,
}) {
  let bytes;
  try {
    bytes = await readFile(dockerfile);
  } catch {
    return { result: 'refused', why: 'dockerfile' };
  }
  const hash = createHash('sha256')
    .update(bytes)
    .update(JSON.stringify([size.vcpu, size.ram_gib, size.disk_gib]))
    .digest('hex')
    .slice(0, 12);
  const snapshot = 'docket-' + project + '-' + hash;
  const previous = snapshotStarts.get(project);
  const current = (async () => {
    if (previous) {
      progress('Waiting for Daytona snapshot');
      await previous.catch(() => {});
    }
    progress('Building Daytona snapshot');
    const options = { snapshot, signal, limitMs };
    const ensured = await commands.snapshotEnsure(name, { ...options, dockerfile, size });
    if (ensured.result !== 'done') return snapshotFailure(ensured);
    const pruned = await commands.snapshotPrune(name, { ...options, project });
    if (pruned.result !== 'done') return snapshotFailure(pruned);
    progress('Starting Daytona sandbox');
    return commands.create(name, { signal, snapshot });
  })();
  snapshotStarts.set(project, current);
  try {
    return await current;
  } finally {
    if (snapshotStarts.get(project) === current) snapshotStarts.delete(project);
  }
}

function snapshotFailure(answer) {
  return {
    result: 'refused',
    why: answer.why === 'snapshot_rights' ? 'snapshot_rights' : 'snapshot_build',
  };
}

export function createBoxLoop({ options, adapter, clock, state, host }) {
  const { path, persist, steps } = host;
  const times = { ...TIMES, ...options.boxTimes };
  const entries = new Map();
  const secrets = [];
  const log = (text) => host.log(maskText(text, secrets));
  const closing = new AbortController();
  /** Neither has an answer once the runner closes. */
  const request = (operation, body, lease) =>
    host.request(operation, body, lease, undefined, closing.signal);
  const closed = new Promise((_, stop) => {
    closing.signal.addEventListener('abort', () => stop(new Error('The runner is closing')));
  });
  closed.catch(() => {});
  const readRun = (entry) => Promise.race([host.readRun(entry), closed]);
  const complained = new Set();
  const work = new Set();
  let store = null;
  let held = [];
  /** Gap 8: when another process holds the records, they are opened again from this time on. */
  let reopenAt = 0;
  let openingNow = false;
  /**
   * DKT-750: the Docket instance in this runner's box names, from Docket's machines answer. Until
   * it is known, the runner doesn't say it runs boxes (G39), so it never names a box without it.
   */
  let instance = null;
  let instanceAt = 0;
  let toldNoInstance = false;
  let learning = null;
  async function learnInstance() {
    instanceAt = clock.now();
    try {
      const answer = await request('/agent/boxes/machines');
      if (BOX_INSTANCE.test(String(answer?.instance))) instance = answer.instance;
      else if (!toldNoInstance) {
        toldNoInstance = true;
        log("Cloud boxes wait: this Docket doesn't name its instance; update Docket");
      }
    } catch {
      // Unclear: asked again after AGAIN.
    }
  }
  /**
   * Gap 9: offered dispatches whose record can't be used, with when. Docket passes them over for
   * this runner. After SKIP_FOR one is offered again, so that one that ended elsewhere drops out.
   */
  const skipped = new Map();
  async function readProviderKey(provider) {
    const key = await host.credentials?.readProviderKey?.(provider);
    learn();
    return key;
  }
  const accessOptions = {
    home: options.home,
    addKnownSecret(value) {
      know(value);
      host.credentials?.addKnownSecret?.(value);
    },
    daytonaTestUrl: options.daytonaTestUrl,
    daytonaTestSsh: options.daytonaTestSsh,
  };
  /** DKT-527: boxes the core no longer owns. Only tests switch it off, to count provider calls. */
  const sweep =
    options.sweep === false
      ? null
      : createBoxSweep({
          request: (operation, body) => request(operation, body),
          adapter,
          state,
          clock,
          log,
          mask: (text) => maskText(text, secrets),
          readProviderKey,
          accessOptions,
          transport: (machine) => transport(machine, options.providersPath),
          records: () =>
            [...entries.values()]
              .filter((entry) => entry.record && !entry.record.closed)
              .map((entry) => ({
                dispatchId: entry.id,
                record: entry.record,
                earlier: entry.box?.earlier || [],
              })),
          readRecord: (id) => store.read(id),
          token: (project_key) => tokenOf({ dispatch: { project_key } }),
        });

  const track = (promise) => {
    work.add(promise);
    return promise.finally(() => work.delete(promise)).catch(() => {});
  };
  const know = (lease) => {
    secrets.push(lease);
    store?.addKnownSecret(lease);
  };
  /** DKT-451: every sign-in value and token read on this PC is masked from then on. */
  const learn = () => {
    for (const value of host.credentials?.known() || []) if (!secrets.includes(value)) know(value);
  };
  /** The project's GitHub token, read again for each step that needs it; never saved. */
  const tokenOf = async (entry) => {
    const token = (await host.credentials?.token(entry.dispatch.project_key)) ?? null;
    learn();
    return token;
  };

  // ---- Events and actions ----

  function drop(entry) {
    // DKT-527: the names given up at an earlier provider outlive the record (DKT-700 gap 3).
    try {
      sweep?.keepEarlier(entry.box?.earlier);
    } catch {
      log(`Box ${entry.name}: its earlier names could not be kept for the sweep`);
    }
    entry.gone = true;
    entries.delete(entry.id);
    try {
      state.delete(entry.id);
    } catch {
      log(`Box ${entry.name}: its custody entry goes with the next start`);
    }
  }
  function post(entry, event) {
    if (entry.gone || closing.signal.aborted) return;
    // G4: an event that wasn't saved comes again once the box is back. A tick says nothing new.
    if (entry.stuck) return void queueRefused(entry.refused, event);
    entry.posted = track(
      store.advance(entry.id, event, clock.now()).then(
        ({ record }) => {
          entry.record = record;
          entry.toldAside = false;
          if (record.closed) drop(entry);
        },
        (error) => {
          // Nothing is called without its saved step: this box is put aside until retry takes it.
          queueRefused(entry.refused, event);
          putAside(entry, error.message);
        },
      ),
    );
    return entry.posted;
  }
  /** G6: once in the log, with its ticket and box. G1: Docket still hears of the worker. */
  function putAside(entry, why) {
    if (entry.stuck) return;
    entry.stuck = true;
    entry.triedAt = clock.now();
    if (entry.toldAside) return; // Tried again and still refused: said already.
    entry.toldAside = true;
    const ticket = entry.dispatch?.item_id || entry.id;
    log(`Box ${entry.name} of ${ticket} is put aside (${why}); it is tried again every 30 seconds`);
  }
  /** G3: the box's calls end first, so that no second launch can run beside the first. */
  async function takeBack(entry) {
    entry.triedAt = clock.now();
    entry.halt?.();
    await entry.calling;
    const problems = await store.retry(clock.now(), entry.id);
    // G34: only this box's own answer counts; an ID inside another file names nobody here.
    const own = problems.find((one) => one.reason === 'removed') || problems[0];
    if (own?.reason === 'removed') {
      log(`Box ${entry.name}: its record was removed, so the runner lets the box go`);
      return drop(entry);
    }
    if (own) return;
    try {
      entry.record = store.read(entry.id);
    } catch {
      return;
    }
    entry.stuck = false;
    if (entry.record.closed) return drop(entry);
    for (const event of entry.refused.splice(0)) await post(entry, event);
  }
  /** Saved before the running step is stopped, so that its answer doesn't bring its own reason. */
  function wantEnd(entry, reason, by = 'docket') {
    void post(entry, { type: 'want', want: 'end', by, reason });
    entry.halt?.();
  }
  function act({ dispatchId }, action) {
    const entry = entries.get(dispatchId);
    if (entry?.stuck) return;
    if (entry) {
      entry.record = store.read(dispatchId);
      entry.calling = track(perform(entry, action));
    } else if (action.kind === 'claim') {
      // The runner stopped between the record and the custody entry, so this was never sent.
      const refused = { type: 'answer', key: action.key, result: 'refused' };
      void track(store.advance(dispatchId, refused, clock.now()));
    } else log(`Box of ${dispatchId}: no custody entry for ${action.kind}`);
  }
  async function perform(entry, action) {
    let answer;
    try {
      answer = await ACTIONS[action.kind](entry, action);
    } catch (error) {
      const refused = CERTAIN[action.kind]?.includes(error.status);
      answer = { result: refused ? 'refused' : 'unclear' };
    }
    const { after, ...facts } = answer;
    // A closing runner has cut its calls off: what they answer now says nothing.
    await post(entry, { type: 'answer', key: action.key, ...facts });
    if (after && !entry.stuck && !closing.signal.aborted)
      await after().catch((error) => wantEnd(entry, host.startFailureReason(error)));
  }

  // ---- Steps ----

  /** A time limit that `want end` and a closing runner cut short. */
  function limited(entry, ms) {
    const own = new AbortController();
    const timer = setTimeout(() => own.abort(), ms);
    entry.halt = () => own.abort();
    const done = () => {
      clearTimeout(timer);
      entry.halt = null;
    };
    return { signal: AbortSignal.any([own.signal, closing.signal]), done };
  }
  const box = (kind) => (entry) => entry.commands()[kind](entry.name, { signal: closing.signal });

  /** Why this claim can't have a box, as the arguments of wantEnd. */
  function refusal({ dispatch, workspace, machine, commands }) {
    if (!workspace.repository)
      return [
        `${dispatch.project_key} has no repository set. Set its GitHub repository in Settings.`,
      ];
    const problem = boxSettingProblem(machine);
    if (problem) return [problem];
    try {
      placement(machine);
      commands();
    } catch (error) {
      return [`${machine.name} has a wrong setting: ${error.message}`];
    }
  }
  // Only the transport flag survives custody JSON. Rebind before any restored action.
  function bindAccess(entry) {
    if (entry.machine?.config?.reach_each_connect)
      entry.machine.refreshAccess = (signal) => entry.commands().reach(entry.name, { signal });
  }
  async function ownMachine(entry, machine) {
    const config = { ...machine.config };
    Object.assign(config, await transport(machine, options.providersPath));
    if (typeof config.target === 'string')
      config.target = config.target.replaceAll('{name}', entry.name);
    entry.machine = { ...machine, config };
    bindAccess(entry);
    entry.made = undefined;
  }
  const blameTicket = (entry) => {
    entry.box.countsFor = 'ticket';
    persist(entry);
  };
  async function claim(entry, { key }) {
    const answer = await request(path(entry.id, 'claim'), {
      runner_id: host.runnerId,
      idempotency_key: key,
      machine_id: entry.offered.id,
    });
    if (!answer.lease_token || !answer.machine || !answer.workspace)
      throw new Error('Docket dispatch claim is incomplete');
    know(answer.lease_token);
    entry.lease = answer.lease_token;
    entry.dispatch = answer.dispatch || entry.dispatch;
    entry.workspace = answer.workspace;
    entry.runId = entry.dispatch.run_id || null;
    await ownMachine(entry, answer.machine);
    persist(entry);
    // DKT-750 review: Docket's instance changed under this runner. A box under the name it knows
    // would belong to no Docket, so none is made, and the runner asks for the instance again.
    // Review 2: the reservation is released under Docket's own name (none was made), and the end
    // is an interruption, which counts against neither the provider nor the ticket.
    if (answer.box_name !== entry.name) {
      entry.box.reservedAs = answer.box_name ?? entry.name;
      persist(entry);
      log(
        `Box ${entry.name} is not started: Docket names it ${answer.box_name ?? 'nothing'}, so its instance changed; the runner asks for it again`,
      );
      instance = null;
      instanceAt = -Infinity;
      wantEnd(entry, "Not started: Docket's instance changed under the runner");
      return { result: 'done' };
    }
    const refused = refusal(entry);
    if (refused) {
      if (!entry.workspace.repository && !refused[1]) blameTicket(entry);
      wantEnd(entry, ...refused);
    }
    return { result: 'done' };
  }

  const event = (entry, name) => ({
    dispatch_id: entry.id,
    event: name,
    box_name: entry.name,
    provider: entry.record.provider,
    observed_at: new Date(clock.now()).toISOString(),
  });
  async function create(entry, { key }) {
    const settings = entry.machine.config.box_settings;
    const answer =
      settings?.dockerfile && entry.machine.config.provider === 'daytona'
        ? await projectSnapshot(entry, settings, closing.signal, tokenOf, (message) => {
            // Report only the project-relative Dockerfile, never the runner checkout.
            entry.lastOutput =
              message === 'Building Daytona snapshot'
                ? message + ' from ' + settings.dockerfile
                : message;
            entry.lastOutputAt = new Date(clock.now()).toISOString();
          })
        : await box('create')(entry);
    if (['snapshot_rights', 'snapshot_build', 'dockerfile'].includes(answer.why)) {
      const project = entry.dispatch.project_key;
      const reasons = {
        snapshot_rights: `Daytona refused to build ${project}'s snapshot: the saved key can't create snapshots. Save a key that may create snapshots, or clear the Dockerfile to use the setup command.`,
        snapshot_build: `Daytona could not build or prepare ${project}'s snapshot. Check the Dockerfile and snapshot build logs.`,
        dockerfile: `Could not read ${project}'s Dockerfile. Check the file path on the project's main branch and repository access.`,
      };
      blameTicket(entry);
      wantEnd(entry, reasons[answer.why]);
    }
    if (answer.result === 'done')
      void track(
        request('/agent/boxes/events', {
          ...event(entry, 'created'),
          idempotency_key: `${key}:created`,
          lease_token: entry.lease,
        }),
      );
    return answer;
  }

  async function prepare(entry) {
    const { dispatch, workspace, machine, name } = entry;
    const limit = limited(entry, times.prepare);
    const { signal } = limit;
    const commands = entry.commands();
    const fail = (reason) => {
      wantEnd(entry, reason);
      return { result: 'refused' };
    };
    try {
      for (;;) {
        const reached = await commands.reach(name, { signal });
        if (reached.result === 'refused') return fail('The cloud box could not be reached');
        if (reached.result === 'done')
          try {
            await adapter.check({ machine, signal });
            break;
          } catch (error) {
            // Any other answer is one too: its setup may bring Node and Git.
            if (!signal.aborted && error.code !== 'ssh_unavailable') break;
          }
        await pause(times.pause, undefined, { signal });
      }
      if (
        machine.config.setup &&
        !usesDaytonaSetup(machine.config) &&
        machine.refreshAccess &&
        (await machine.refreshAccess(signal)).result !== 'done'
      )
        return fail('The setup connection could not be reached');
      const setup = await commands.setup(name, { signal });
      signal.throwIfAborted();
      if (setup.result !== 'done') return fail('The setup command of the cloud box failed');
      try {
        await adapter.check({ machine, signal });
      } catch (error) {
        if (signal.aborted || error.code === 'ssh_unavailable') throw error;
        return fail('The cloud box has no working Node and Git. Add both to its setup.');
      }
      try {
        const token = await tokenOf(entry);
        entry.cwd = await adapter.prepare({ dispatch, workspace, machine, signal, token });
        entry.box.cwd = entry.cwd; // A restart goes on in the same folder.
      } catch (error) {
        if (!error.refusedByGit) throw error;
        blameTicket(entry);
        return fail(error.startReason);
      }
      persist(entry);
      const { generation } = entry.record;
      const marked = await adapter.markBox({ dispatch, machine, generation, signal });
      // DKT-527: a remote worktree is on the box now. Once, beside the queue; its answer is ignored.
      if (marked.result === 'done')
        void track(
          request('/agent/boxes/events', {
            ...event(entry, 'prepared'),
            idempotency_key: `${entry.id}:${generation}:prepared`,
            lease_token: entry.lease,
          }),
        );
      return { result: marked.result === 'done' ? 'done' : 'unclear' };
    } finally {
      limit.done();
    }
  }

  function cancel(entry) {
    if (entry.record.by !== 'ticket') wantEnd(entry, 'Ticket canceled', 'ticket');
  }
  /**
   * The run as Docket shows it. Nothing, if that can't be read. Every end comes right after finish
   * or the report "deleted", and both look here first: a canceled ticket is the reason of its end.
   */
  async function runNow(entry) {
    try {
      const { status, state: now, over } = await readRun(entry);
      if (status === 'canceled') cancel(entry);
      if (over) return { over, finished: now === 'finished' };
      return { run: now === 'parked' ? 'parked' : now ? 'open' : 'none' };
    } catch {
      return {};
    }
  }
  /** Ends this PC's side of a launch: the agent's link first, its bridge after. */
  async function letGo(entry) {
    const { agent, bridge } = entry;
    entry.agent = entry.bridge = entry.launch = null;
    for (const one of [agent, bridge])
      await Promise.resolve(one?.close()).catch(() =>
        log(`Box ${entry.name}: a link didn't close`),
      );
  }

  function onLink(entry, { launch_id, state: heard }) {
    if (launch_id !== entry.launch?.launchId) return;
    if (entry.early) return void entry.early.push({ launch_id, state: heard });
    if (heard === 'heard') return void (entry.heardAt = clock.now());
    passContact(entry);
    // A lost link: the core proves the old agent stopped, then starts on the same box and run.
    void post(entry, { type: 'agent', state: heard === 'link_lost' ? 'link_lost' : 'ended' });
  }
  /** The wrapper answers every few seconds; the record needs it only once for each heartbeat. */
  function passContact(entry) {
    if (!entry.heardAt) return;
    entry.heardAt = null;
    void post(entry, { type: 'agent', state: 'heard' });
  }

  async function launch(entry, { key, body }) {
    const limit = limited(entry, times.launch);
    const { signal } = limit;
    const stopped = new Promise((_, stop) => {
      signal.addEventListener('abort', () => stop(new Error('The launch was stopped')));
    });
    stopped.catch(() => {});
    const unlessStopped = (step) => Promise.race([step, stopped]);
    entry.early = [];
    entry.launch = {
      launchId: key,
      signal,
      reach: (retrySignal) => entry.commands().reach(entry.name, { signal: retrySignal }),
      onLink: (heard) => onLink(entry, heard),
    };
    let asked = false;
    // G12: a run that exists goes on; without one the worker starts fresh.
    const resuming = !!body?.continue_run && !!entry.runId && (!requested(entry) || entry.bound);
    const binding = requested(entry) && !entry.bound;
    try {
      const agentConfig = host.agents.get(entry.dispatch.agent);
      if (!agentConfig) throw new Error('Selected worker agent is not configured');
      steps.chooseBranch(entry);
      // The bind stores a requested worker's brief, so it is read after that.
      let brief = binding ? null : await unlessStopped(steps.readBrief(entry));
      // These two end by the signal themselves, and take what they opened with them.
      const bridge = await steps.openBridge(entry);
      const agent = await steps.startWorkerAgent(entry, agentConfig).finally(learn);
      await unlessStopped(steps.openAgentSession(entry, agentConfig, agent, bridge));
      await unlessStopped(steps.bridgeReady(bridge));
      asked = true;
      if (resuming) {
        const resumed = await unlessStopped(bridge.call('heartbeat', { run_id: entry.runId }));
        // G41: the run stayed parked, the project was paused meanwhile: no launch is used up.
        if (resumed?.run_state === 'parked') return await stillParked(entry);
      } else if (!requested(entry)) await unlessStopped(steps.claimRun(entry, bridge, brief));
      // G30: a requested worker's run exists already; it is bound to the session, never claimed.
      const bind = binding ? await unlessStopped(steps.createBind(entry, bridge)) : null;
      await unlessStopped(steps.recordSession(entry, bridge, bind));
      brief ??= await unlessStopped(steps.readBrief(entry));
      const after = () => begin(entry, agent, brief, resuming);
      return { result: 'done', run: 'open', after };
    } catch (error) {
      // A launch cut short by the owner's stop keeps the owner's reason.
      if (entry.record.want === 'run') wantEnd(entry, host.startFailureReason(error));
      await letGo(entry);
      return { result: 'unclear', ...(asked ? await runNow(entry) : { run: 'none' }) };
    } finally {
      limit.done();
    }
  }
  /** G41: the wake stays saved and is asked again after 1, 2, 4, 8, then every 15 minutes. */
  async function stillParked(entry) {
    await letGo(entry);
    const tries = (entry.box.wakeTries || 0) + 1;
    Object.assign(entry.box, { wakeTries: tries, wakeAt: clock.now() + wakePause(tries) });
    persist(entry);
    const park = { type: 'want', want: 'park', by: 'worker', reason: 'Run parked' };
    return { result: 'unclear', run: 'parked', after: () => post(entry, park) };
  }
  /** After the launch's answer: what its link said meanwhile, then "working", then the prompt. */
  async function begin(entry, agent, brief, resuming) {
    const { early } = entry;
    entry.early = null;
    for (const heard of early) onLink(entry, heard);
    await entry.posted;
    // An agent whose link was lost meanwhile is not "working": the core finishes it first.
    const wanted = () =>
      entry.record.want === 'run' &&
      entry.record.agent === 'running' &&
      entry.agent === agent &&
      !entry.stuck;
    if (!wanted()) return;
    entry.box.owed = {
      idempotency_key: `${entry.record.launch}:working`,
      state: 'working',
      reason: 'Agent started',
      observed_at: new Date(clock.now()).toISOString(),
    };
    persist(entry);
    await sayWorking(entry);
    if (!wanted()) return;
    // G44: the messages that woke it come first, each confirmed once, also after a restart.
    await steps.sendFirstPrompt(entry, agent, brief, resuming);
    entry.prompted = true;
    if (entry.box.wake) {
      Object.assign(entry.box, { wake: null, wakeTries: 0, wakeAt: 0 });
      persist(entry);
    }
    log('worker started');
  }
  function sayWorking(entry) {
    const { owed } = entry.box;
    if (!owed || entry.saying) return entry.saying;
    entry.saying = track(
      request(path(entry.id, 'state'), owed, entry.lease)
        .catch((error) => {
          if (error.status !== 409) throw error;
        })
        .then(() => dropWorking(entry))
        .finally(() => (entry.saying = null)),
    );
    return entry.saying;
  }
  function dropWorking(entry) {
    if (!entry.box.owed) return;
    entry.box.owed = null;
    persist(entry);
  }

  async function finish(entry, { body }) {
    await letGo(entry);
    const limit = limited(entry, times.finish);
    entry.halt = null; // Nobody's wish to end may cut the proof short.
    try {
      const { reason, run_id, ...answer } = await adapter.finish({
        dispatch: entry.dispatch,
        machine: entry.machine,
        launchId: body.launch_id,
        generation: entry.record.generation,
        signal: limit.signal,
        token: await tokenOf(entry),
      });
      if (reason) log(`Box ${entry.name}: finish ${answer.result} (${reason})`);
      entry.runId ||= run_id;
      return { ...answer, ...(await runNow(entry)) };
    } finally {
      limit.done();
    }
  }

  /** With the copy of the run's credential that finish brought back. */
  async function release(entry) {
    if (requested(entry)) return { result: 'done' };
    const saved = await adapter.savedRun({ dispatch: entry.dispatch });
    if (!saved) return { result: 'refused' };
    const client = host.createClient({ ...saved, clientName: 'docket-worker' });
    try {
      const { run_id } = saved;
      const { reason } = entry.record;
      const answer = await client
        .call('release_lead', { id: entry.dispatch.item_id, run_id, reason })
        .catch((error) => {
          if (error.code !== 'rebind_refused') throw error;
          return { isError: true };
        });
      if (!answer.isError) return { result: 'done' };
      return { result: 'refused', ...(await runNow(entry)) };
    } finally {
      await client.close();
    }
  }

  /** G11: the run is looked up first; one that is parked already counts as done (g). */
  async function parkRun(entry) {
    if (!entry.runId) return { result: 'done', run: 'none' };
    const now = await runNow(entry);
    if (now.over || now.run === 'none' || now.run === 'parked') return { result: 'done', ...now };
    const args = { run_id: entry.runId, reason: entry.record.reason || 'Parked' };
    if (entry.bridge && entry.agent?.alive()) {
      await entry.bridge.call('park_run', args);
      return { result: 'done', run: 'parked' };
    }
    const saved = await adapter.savedRun({ dispatch: entry.dispatch });
    if (!saved) return { result: 'refused' };
    const client = host.createClient({ ...saved, clientName: 'docket-worker' });
    try {
      const answer = await client.call('park_run', args);
      return answer.isError ? { result: 'refused', ...(await runNow(entry)) } : { result: 'done' };
    } finally {
      await client.close();
    }
  }

  /** No late "working" may reach Docket after a later report. */
  async function report(entry, operation, body) {
    dropWorking(entry);
    await entry.saying;
    const answer = await request(operation, body, entry.lease);
    // A replacement wakes under the same lease. Save its pinned config
    // before acknowledging starting, so restart and create use the same one.
    if (body.state === 'starting' && answer?.machine) {
      await ownMachine(entry, answer.machine);
      persist(entry);
    } else if (
      body.state === 'starting' &&
      entry.record.step?.takesSlot &&
      entry.machine.config.box_settings
    ) {
      throw new Error('Docket did not return the replacement sandbox settings');
    }
    return { result: 'done' };
  }
  const ACTIONS = {
    claim,
    create,
    prepare,
    launch,
    finish,
    list: box('list'),
    stop_box: box('stop'),
    delete: box('delete'),
    release_run: release,
    park_run: parkRun,
    /** G8: saved before it is sent, and repeated as it is until it has an answer; k. */
    async heartbeat(entry, { key }) {
      if (!entry.box.beat) {
        const workers = [workerOf(entry)];
        entry.box.beat = { idempotency_key: key, runner_id: host.runnerId, machines: [], workers };
        persist(entry);
      }
      let answer;
      try {
        answer = await request('/agent/workers/heartbeat', entry.box.beat);
      } catch (error) {
        if (error.status) forget(entry);
        throw error;
      }
      const worker = answer.workers?.find((one) => one.dispatch_id === entry.id);
      const own = (answer.instructions || []).filter((one) => one.dispatch_id === entry.id);
      // A stop comes before what the answer says of the worker, as in the shared heartbeat.
      for (const one of own) if (one.action === 'stop') await instructed(one);
      hear(entry, worker);
      for (const one of own) if (one.action !== 'stop') await instructed(one);
      // Only now: a restart before this repeats the heartbeat, and its answer brings them again.
      forget(entry);
      return { result: worker?.accepted ? 'done' : 'refused' };
    },
    async report_deleted(entry, { body }) {
      if (!entry.record.ended) await runNow(entry);
      const box_name = entry.box.reservedAs ?? body.box_name;
      return report(entry, '/agent/boxes/events', { ...body, box_name, lease_token: entry.lease });
    },
    tell: (entry, { key, body }) =>
      report(entry, path(entry.id, 'state'), {
        ...body,
        idempotency_key: key,
        state: entry.record.acceptedState,
      }),
  };
  /**
   * G12: Docket's end releases only a run that is bound to the dispatch. After a launch without an
   * answer the run is bound first, with the launch ID as the agent's session (o: implementers only;
   * a requested worker's child run is closed by the end itself, f).
   */
  async function bindBeforeEnd(entry) {
    const { record } = entry;
    if (record.runBound || entry.box.bound || !entry.runId || !record.launch || requested(entry))
      return;
    const session = {
      idempotency_key: `${record.launch}:bind`,
      agent: entry.dispatch.agent,
      model: entry.dispatch.model ?? null,
      acp_session_id: record.launch,
      mcp_session_id: entry.mcpSessionId ?? null,
      run_id: entry.runId,
    };
    await request(path(entry.id, 'session'), session, entry.lease).catch((error) => {
      if (!error.status) throw error; // Unclear: the end waits and the bind is asked again.
    });
    entry.box.bound = true;
    persist(entry);
  }
  for (const [kind, operation] of Object.entries(REPORTS))
    ACTIONS[kind] = async (entry, { body }) => {
      let usage = {};
      if (kind === 'end_dispatch') {
        await bindBeforeEnd(entry);
        usage = { usage: endUsage(entry.box, () => host.usageReport(entry)) };
        persist(entry);
      }
      const { countsFor } = entry.box;
      const blame = body.outcome === 'failed' && countsFor && { counts_for: countsFor };
      const renamed = kind === 'end_dispatch' && entry.box.reservedAs && { outcome: 'interrupted' };
      return report(entry, path(entry.id, operation), { ...body, ...(renamed || blame), ...usage });
    };

  function forget(entry) {
    entry.box.beat = null;
    persist(entry);
  }

  // ---- Wakes, parks and the owner's stop ----

  /** What Docket said about one worker. Its `paused` comes from DKT-700 on; older ones say nothing. */
  function hear(entry, worker) {
    if (!worker?.accepted || entry.stuck || !entry.record) return;
    entry.paused = !!worker.paused;
    const { want, by } = entry.record;
    // The pause came after the wake: the box goes again, and the wake waits for the pause's end.
    if (entry.paused && entry.box.wake && want === 'run' && by === 'docket')
      void post(entry, { type: 'want', want: 'park', by: 'docket', reason: 'Project paused' });
    // A saved wake is tried with what this answer says, never with an older one.
    else void track(wake(entry));
  }
  /** G10: the wake is saved as an event before the heartbeat that brought it counts as answered. */
  async function instructed({ dispatch_id, action, reason }) {
    const entry = entries.get(dispatch_id);
    if (!entry) return false;
    if (action === 'stop') {
      // A saved wake is used up: the owner's park holds until the next wake (review 1, as This PC).
      Object.assign(entry.box, { wake: null, wakeTries: 0, wakeAt: 0 });
      persist(entry);
      // The owner's stop parks a worker that has a run; without one the core ends it.
      await post(entry, boxStop(entry.dispatch, reason));
      // DKT-527: then the push turn ends at once; its own park would come first otherwise.
      entry.pushTurn?.stop.abort();
      entry.halt?.(); // A start under way is cut short; a run that exists is parked.
    } else if (action === 'wake') {
      Object.assign(entry.box, { wake: { reason: reason || 'Woken' }, wakeTries: 0, wakeAt: 0 });
      persist(entry);
      await wake(entry);
    }
    return true;
  }
  /** A saved wake goes on when the run is parked, the project isn't, and its pause is over. */
  async function wake(entry) {
    const { record, box } = entry;
    if (!box.wake || entry.stuck || !record || record.closed) return;
    if (record.want !== 'park' || entry.paused || clock.now() < (box.wakeAt || 0)) return;
    await post(entry, { type: 'want', want: 'run', by: 'docket', reason: box.wake.reason });
  }
  /** G42: the box's own step between "the run is parked" and "want park", while its agent runs. */
  async function parkedByWorker(entry) {
    try {
      await options.boxHooks?.parking?.({
        dispatchId: entry.id,
        agentRunning: !!entry.agent?.alive(),
      });
      await pushTurn(entry);
    } catch {
      log(`Box ${entry.name}: its parking step failed`);
    }
    // An owner's stop or a cancel during the push turn has its own reason already.
    if (entry.record.want !== 'run' || entry.canceled) return;
    await post(entry, { type: 'want', want: 'park', by: 'worker', reason: 'Run parked' });
  }
  /**
   * DKT-527: work that is not on origin gets one more turn of the still-running agent, at most 10
   * minutes, to commit and push it. finish checks the branch once more after it.
   */
  async function pushTurn(entry) {
    const { agent } = entry;
    if (!agent?.alive()) return;
    let work;
    try {
      work = await adapter.checkWork({
        dispatch: entry.dispatch,
        machine: entry.machine,
        token: await tokenOf(entry), // The agent still works: its secrets stay on the box.
      });
    } catch {
      work = { clean: false, reason: 'its work could not be read' };
    }
    if (work.clean) return;
    const stop = new AbortController();
    entry.pushTurn = { stop, until: clock.now() + times.pushTurn };
    const stopped = new Promise((done) => {
      stop.signal.addEventListener('abort', done);
      closing.signal.addEventListener('abort', done);
    });
    const over = () => stop.signal.aborted || closing.signal.aborted;
    const where = entry.branch ? ` to ${entry.branch}` : '';
    const text = `Your run is parked, but work on this box is not on origin (${work.reason}). Commit and push it${where} now, then end your turn. Start nothing new: after this turn the runner checks the work again, deletes the box if all of it is on origin, and otherwise keeps the box for the producer.`;
    try {
      // Review N2: the turn in which the agent parked may still run; this one comes after it.
      if (entry.turnRunning && entry.prompt) await Promise.race([entry.prompt, stopped]);
      if (over() || !agent.alive() || entry.record.want !== 'run') return;
      entry.turnRunning = true;
      const turn = agent
        .prompt({ sessionId: entry.acpSessionId, prompt: [{ type: 'text', text }] })
        .catch(() => log(`Box ${entry.name}: its push turn failed`))
        .finally(() => {
          if (entry.prompt === turn) entry.turnRunning = false;
        });
      entry.prompt = turn;
      await Promise.race([turn, stopped]);
    } finally {
      if (over()) await agent.cancel?.(entry.acpSessionId)?.catch?.(() => {});
      entry.pushTurn = null;
    }
  }
  /** The push turn ends at once at its time limit or when the ticket is canceled. */
  function watchTurn(entry) {
    const { pushTurn: turn } = entry;
    if (!turn) return;
    if (clock.now() >= turn.until) return void turn.stop.abort();
    void track(
      readRun(entry).then(({ status }) => {
        if (status !== 'canceled') return;
        entry.canceled = true;
        turn.stop.abort();
        cancel(entry);
      }),
    );
  }

  // ---- The shared heartbeat: values from memory, and nothing of a box is waited for ----

  /** `alive` is the careful answer: after `exited` Docket may start a second worker. */
  function alive({ record, stuck, agent }) {
    if ((record.step && !stuck) || !record.launch || agent?.alive()) return true;
    if (record.agent === 'ended' || record.finish.stopped) return false;
    return clock.now() - record.lastContact < 3 * MINUTE;
  }
  const workerOf = (entry) => ({
    dispatch_id: entry.id,
    lease_token: entry.lease,
    process_state: alive(entry) ? 'alive' : 'exited',
    turn_state: entry.prompted ? (entry.turnRunning ? 'running' : 'idle') : 'parked',
    // DKT-451: the agent may print what it was handed; Docket gets it masked.
    ...(entry.lastOutput
      ? { last_output: maskText(entry.lastOutput, secrets), last_output_at: entry.lastOutputAt }
      : {}),
  });
  const reported = () =>
    [...entries.values()].filter(
      ({ record: r }) =>
        r && r.claim === 'accepted' && r.custody === 'held' && !r.ended && !r.beatDue,
    );
  /** Reads the ticket and its run. An answer that can't be had concludes nothing. */
  async function look(entry) {
    if (entry.looking) return;
    entry.looking = true;
    try {
      const { status, state: now, over } = await readRun(entry);
      const { want, agent } = entry.record;
      // First the ticket: canceling it ends the run too, and that must not look like a failure.
      if (status === 'canceled') cancel(entry);
      else if (want !== 'run' || agent !== 'running') return;
      else if (over) void post(entry, { type: 'run_over', finished: now === 'finished' });
      // DKT-527: not waited for here: its push turn may take 10 minutes.
      else if (now === 'parked' && !entry.parking) {
        entry.parking = true;
        void parkedByWorker(entry).finally(() => (entry.parking = false));
      } else if (now) {
        if (entry.prompted) host.scheduleMessages(entry); // The brief comes first.
        await entry.bridge?.call('heartbeat', { run_id: entry.runId });
      }
    } catch {
      log('worker observation failed');
    } finally {
      entry.looking = false;
    }
  }

  async function open() {
    if (openingNow || closing.signal.aborted) return;
    openingNow = true;
    const folder = join(options.home, 'workers', 'boxes');
    const saved = state.claims().filter((one) => one.box);
    for (const { lease } of saved) if (lease && !secrets.includes(lease)) secrets.push(lease);
    held = [];
    let opened;
    try {
      opened = await openBoxStore(folder, {
        send: (one, action) => (held ? held.push([one, action]) : act(one, action)),
        reportUnusable: ({ boxName: name, dispatchId, file, reason }) =>
          log(`Box ${name || dispatchId || file}: its record can't be used (${reason})`),
        knownSecrets: [...secrets],
      });
      await opened.start(clock.now());
    } catch (error) {
      if (error.code !== 'no_box_saved') {
        await opened?.close().catch(() => {});
        // Gap 8: the boxes of state.json are named once; their records are tried every 30 seconds.
        if (!reopenAt) {
          const names = saved.map((one) => one.box.name || one.id).join(', ') || 'none';
          const why = error.code || 'their records could not be opened';
          log(`Cloud boxes wait for their records (${why}). Boxes in state.json: ${names}`);
        }
        reopenAt = clock.now() + AGAIN;
        openingNow = false;
        return;
      }
    }
    reopenAt = 0;
    store = opened;
    // A restart doesn't end a worker: the core asks with a heartbeat first, then goes on (DKT-700).
    for (const one of saved) {
      if (entries.has(one.id)) continue;
      const entry = enter(one);
      try {
        entry.record = store.read(one.id);
      } catch (error) {
        putAside(entry, `its record can't be used: ${error.message}`);
        continue;
      }
      if (entry.record.closed) drop(entry);
    }
    // DKT-750: before the runner says it runs boxes. Saved boxes go on meanwhile, by their records.
    await learnInstance();
    const first = held;
    held = null;
    openingNow = false;
    for (const [one, action] of first) act(one, action);
    // DKT-527: at each start too, before any claim: Docket names the box machines.
    if (sweep) void track(sweep.run());
  }
  function enter(fields) {
    const entry = {
      ...fields,
      /** DKT-750: the name made with Docket's instance when it was taken; its record holds it too. */
      get name() {
        return this.record?.boxName ?? this.box?.name ?? fields.id;
      },
      record: null,
      adapter,
      lastOutput: '',
      refused: [],
      cwd: fields.box?.cwd,
    };
    entry.commands = () =>
      (entry.made ||= createBoxCommands(entry.machine.config, {
        ...accessOptions,
        readProviderKey,
        log,
        mask: (text) => maskText(text, secrets),
      }));
    bindAccess(entry);
    entries.set(entry.id, entry);
    return entry;
  }

  let opening = track(open());
  return {
    /** Only then may Docket offer a box. */
    on: () => !!store && !!instance && !closing.signal.aborted,
    count: () => entries.size,
    /** Takes an offered dispatch, and returns after the answer to its claim. False: not this one. */
    async take(dispatch, machine) {
      const { id } = dispatch;
      const identity = { dispatchId: id, claimAttempt: 1, boxName: boxName(id, instance) };
      const earlier = [];
      try {
        const before = store.read(id);
        identity.claimAttempt = before.claimAttempt + 1;
        // Names given up at another provider mean nothing here; state.json keeps them for the sweep.
        if (before.provider === machine.provider) identity.givenUpCreates = before.givenUpCreates;
        else if (before.givenUpCreates.length)
          earlier.push({ provider: before.provider, names: before.givenUpCreates });
      } catch {
        // No record yet, or one that begin refuses.
      }
      try {
        await store.begin({ ...identity, provider: machine.provider });
      } catch (error) {
        if (!complained.has(id)) log(`Box ${identity.boxName} is not started: ${error.message}`);
        complained.add(id);
        // Gap 9: Docket offers the next box ticket instead of this one.
        if (!skipped.has(id)) skipped.set(id, clock.now());
        return false;
      }
      skipped.delete(id);
      // Review N4: at this provider the name is the core's again; what the sweep kept of it goes.
      sweep?.forget(machine.provider, identity.boxName);
      const entry = enter({
        id,
        dispatch,
        offered: machine,
        status: 'box',
        box: { earlier, name: identity.boxName },
      });
      entry.record = store.read(id);
      try {
        persist(entry);
      } catch {
        log(`Box ${entry.name} is not started: its custody entry can't be saved`);
        wantEnd(entry, 'Not started');
        await entry.posted;
        return false;
      }
      await post(entry, { type: 'tick' });
      await entry.calling;
      return entries.has(id);
    },
    /** Once with every heartbeat, before anything in it is waited for. */
    beat() {
      if (!store) {
        if (reopenAt && clock.now() >= reopenAt) opening = track(open());
        return;
      }
      if (!instance && !learning && clock.now() - instanceAt >= AGAIN)
        learning = track(learnInstance().finally(() => (learning = null)));
      for (const entry of entries.values()) {
        if (entry.stuck) {
          if (!entry.retrying && clock.now() - entry.triedAt >= AGAIN)
            entry.retrying = track(takeBack(entry).finally(() => (entry.retrying = null)));
          continue;
        }
        const { record } = entry;
        if (!record) continue;
        passContact(entry);
        if (!record.step) void post(entry, { type: 'tick' });
        if (record.ended) continue;
        void sayWorking(entry);
        watchTurn(entry);
        void track(look(entry));
      }
      // DKT-527: never awaited here; one pass at a time.
      if (sweep?.due()) void track(sweep.run());
    },
    /** Gap 9: sent with each wait, so that Docket offers another dispatch. */
    skips() {
      for (const [id, since] of skipped) if (clock.now() - since >= SKIP_FOR) skipped.delete(id);
      return [...skipped.keys()].slice(0, 20);
    },
    /** G42: for the sweep and the push turn. Copies: changing them changes nothing. */
    boxRecords: () =>
      [...entries.values()]
        .filter((entry) => entry.record)
        .map((entry) => ({
          dispatchId: entry.id,
          record: structuredClone(entry.record),
          earlier: structuredClone(entry.box?.earlier || []),
        })),
    workers: () => reported().map(workerOf),
    machines: () => reported().map((entry) => entry.machine),
    /** What Docket answered to one worker of a heartbeat. An old heartbeat says nothing of a new claim. */
    heard({ dispatch_id, lease_token }, answer) {
      const entry = entries.get(dispatch_id);
      if (lease_token !== entry?.lease) return;
      if (answer?.accepted) return hear(entry, answer);
      void post(entry, { type: 'custody_lost' });
      entry.halt?.();
    },
    /** An instruction for a box, saved before it returns (G10). False: it is about another worker. */
    instructed,
    /** Until nothing is under way; a step that hangs is waited for too. */
    async idle() {
      while (work.size) await Promise.allSettled(work);
    },
    async close() {
      closing.abort();
      await opening;
      await Promise.all([...entries.values()].map(letGo));
      await this.idle();
      await store?.close();
    },
  };
}
