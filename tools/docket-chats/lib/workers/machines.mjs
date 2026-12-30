import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { freemem as osFreemem } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { createWorktree, execGit, RepositoryError } from '../worktree.mjs';
import { startAgent } from '../acp-client.mjs';
import { allowsPermission } from '../permissions.mjs';
import { createBridge } from '../bridge.mjs';
import { requestedWorker, createSshAdapter } from './ssh.mjs';
import { createBoxCommands } from './boxes.mjs';

const safeBranch = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const safeBase = /^origin\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export function workerPermission(params, cwd, worktree) {
  if (!isAbsolute(cwd) || resolve(cwd) !== resolve(worktree)) return false;
  const call = params?.toolCall;
  if (
    call?.kind === 'execute' &&
    call.rawInput?.cwd !== undefined &&
    !allowsPermission(
      'full',
      { toolCall: { kind: 'execute', locations: [{ path: call.rawInput.cwd }] } },
      cwd,
    )
  )
    return false;
  if (
    call?.kind === 'execute' &&
    (call.locations == null || (Array.isArray(call.locations) && !call.locations.length))
  ) {
    return true;
  }
  return allowsPermission('full', params, cwd);
}

/**
 * A machine adapter has only prepare({dispatch,workspace,machine}) -> cwd,
 * openBridge({dispatch,machine,worktree,runHome}) ->
 *   {mcpServer,sessionId,call,close,ready?},
 * start({agentConfig,cwd,dispatch,workspace,machine,onUpdate,permissionPolicy}) -> ACP agent;
 *   a machine that checks the paths itself asks permissionPolicy(params,cwd,{pathsChecked:true}) too,
 * teardown({agent,bridge,dispatch,workspace,machine,cwd,reason}), and optionally
 * cleanup({dispatch,workspace,machine}) -> 'removed' | 'kept' | 'none' for a requested worker's folder.
 * The dispatch loop owns Docket state and timing;
 * later SSH/box/credential adapters change placement without changing it.
 */
export function createMachines(config) {
  const git = (cwd, ...args) => (config.gitCommand || execGit)(cwd, args, 60_000);
  // One checked source and cache for every local worker repository.
  const checkedClone = createWorktree({
    repository: config.repository,
    chatsFolder: config.workersFolder,
    gitCommand: config.gitCommand || execGit,
  });
  const ssh = createSshAdapter(config);
  return {
    local: {
      async openBridge({ dispatch }) {
        const bridge = await (config.bridge || createBridge(config)).open({
          scope: 'worker',
          item_id: dispatch.item_id,
          project_key: dispatch.project_key,
          requested: requestedWorker(dispatch),
        });
        return {
          mcpServer: bridge.mcpServer,
          get sessionId() {
            return bridge.sessionId;
          },
          ready: () => bridge.ready?.(),
          call: (name, args) => bridge.call(name, args),
          close: () => bridge.close(),
        };
      },
      async prepare({ dispatch, workspace }) {
        if (!workspace?.repository) {
          const reason = `${dispatch.project_key || 'This project'} has no repository set. Set its GitHub repository in Settings.`;
          throw Object.assign(new Error(reason), { startReason: reason });
        }
        if (!safeBase.test(workspace.base_ref) || workspace.base_ref.includes('..'))
          throw new Error('Worker base ref is invalid');
        const source = {
          item_id: dispatch.item_id,
          project_key: dispatch.project_key,
          repository: workspace.repository,
          main_branch: workspace.base_ref.slice(7),
          scope: 'worker',
        };
        // DKT-531: detached at its commit, in a folder of its own, so the ticket's branch stays free.
        if (requestedWorker(dispatch)) {
          if (workspace.commit && !/^[a-f0-9]{40}$/.test(workspace.commit))
            throw new Error('Worker commit is invalid');
          return checkedClone({ ...source, folder: dispatch.id, commit: workspace.commit });
        }
        const hint = workspace.branch_hint;
        const branch = hint?.replace('<owner>', config.workerBranchOwner || '');
        if (
          !branch ||
          !safeBranch.test(branch) ||
          branch.includes('..') ||
          branch.includes('//') ||
          branch.endsWith('.')
        )
          throw new Error('Worker branch hint is invalid or needs workerBranchOwner');
        const cwd = await checkedClone(source);
        const repoReason = `Worker could not get ${workspace.repository}. Check Git access on this PC and the project's repository setting.`;
        const accessGit = async (...args) => {
          try {
            return await git(cwd, ...args);
          } catch {
            throw new RepositoryError(repoReason);
          }
        };
        try {
          const current = await git(cwd, 'branch', '--show-current');
          if (!current) {
            const dirty = await git(cwd, 'status', '--porcelain');
            const ahead = Number(
              await git(cwd, 'rev-list', '--count', `${workspace.base_ref}..HEAD`),
            );
            if (dirty || ahead)
              throw new RepositoryError('Detached worker worktree has local work');
            await git(cwd, 'reset', '--hard', workspace.base_ref);
            const existing = await git(cwd, 'branch', '--list', branch);
            if (!existing) {
              const remote = await accessGit(
                'ls-remote',
                '--heads',
                'origin',
                `refs/heads/${branch}`,
              );
              if (remote) await accessGit('fetch', 'origin', branch);
              await git(
                cwd,
                'switch',
                '--no-track',
                '-c',
                branch,
                remote ? `origin/${branch}` : workspace.base_ref,
              );
            } else await git(cwd, 'switch', branch);
          } else if (current !== branch)
            throw new RepositoryError('Worker worktree has a different branch');
          const dirty = await git(cwd, 'status', '--porcelain');
          if (!dirty) {
            try {
              await git(cwd, 'merge', '--ff-only', workspace.base_ref);
            } catch (error) {
              if (/timed out/i.test(error.message)) throw error;
              /* Preserve agent commits if the branch has diverged. */
            }
          }
          return cwd;
        } catch (error) {
          if (error instanceof RepositoryError) throw error;
          const open = /already used by worktree|already checked out at/i.test(
            error.gitStderr || '',
          );
          throw new RepositoryError(
            open
              ? `Worker branch ${branch} in ${workspace.repository} is already open in another folder. Resolve that Git worktree before retrying.`
              : `Worker branch ${branch} in ${workspace.repository} could not be prepared. Check its Git worktree before retrying.`,
          );
        }
      },
      start({ agentConfig, cwd, onUpdate, permissionPolicy }) {
        return startAgent(agentConfig, cwd, onUpdate, permissionPolicy);
      },
      async teardown({ agent }) {
        await agent?.close();
      },
      /** Never with force, and only the folder that prepare made for this very dispatch. */
      async cleanup({ dispatch, workspace }) {
        if (!requestedWorker(dispatch)) return 'kept';
        const cwd = resolve(config.workersFolder, dispatch.id);
        if (!existsSync(cwd)) return 'none';
        const known = ['--not', '--remotes', ...(workspace.commit ? [workspace.commit] : [])];
        if (
          (await git(cwd, 'status', '--porcelain')) ||
          (await git(cwd, 'rev-list', '--count', 'HEAD', ...known)) !== '0'
        )
          return 'kept';
        const clone = await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
        await (config.gitCommand || execGit)(clone, ['worktree', 'remove', cwd], 300_000);
        return 'removed';
      },
    },
    ssh,
    // DKT-563: the box loop reaches its boxes as SSH machines. A start of dispatch-loop.mjs never does.
    box: ssh,
  };
}

const MINUTE = 60_000;
/** An unchanged idle report is sent again, and an idle SSH machine's memory read again, this often. */
export const MACHINE_REPORT_EVERY = 5 * MINUTE;
/** A memory read that hasn't answered by then makes the memory unknown. */
export const MEMORY_READ_LIMIT = MINUTE;
const MB = 1024 * 1024;
/** What a box provider's list answer says, in words (boxes.mjs `answerOf`). */
const LIST_WORDS = {
  failed: 'failed',
  not_whole: 'printed an error beside its list',
  not_a_list: "didn't print a list of boxes",
  output_cut: 'printed more than the runner reads',
  limit: "didn't answer within a minute",
  stopped: 'was stopped',
  killed: 'was stopped',
};

/**
 * DKT-757: the runner's own check of each machine while no worker runs there (docs/decisions/
 * DKT-757.md). It reads the machines from Docket at each heartbeat and checks an SSH machine or box
 * provider once at the runner's start and once each time its check key changes: the machine's kind
 * and config, and the commands of the agents to check. An SSH check starts each agent's ACP command
 * and closes it without a prompt; a box provider check runs only its list command, so it never
 * makes, deletes or touches a box. Checks run one at a time and are never awaited in a heartbeat.
 *
 * `reports(busy)` gives the machine reports for this heartbeat, leaving out the machines that a
 * worker reports. An older Docket answers the machine list with 404: then there are none, so the
 * heartbeat stays the one an older Docket accepts (it would refuse `reason`).
 */
export function createMachineReport({
  enabled = true,
  request,
  ssh,
  agents,
  boxCommands = createBoxCommands,
  readProviderKey,
  freemem = osFreemem,
  clock = { now: () => Date.now() },
  log = () => {},
  mask = (text) => text,
}) {
  let machines = null;
  const records = new Map();
  const controllers = new Set();
  let queue = Promise.resolve();
  let closed = false;
  const record = (id) => {
    if (!records.has(id))
      records.set(id, {
        key: null,
        pending: null,
        result: null,
        memoryAt: 0,
        read: null,
        reached: false,
      });
    return records.get(id);
  };
  const said = (text) => mask(String(text)).slice(0, 300);
  const freeMemory = () => Math.floor(freemem() / MB);

  /** The agents to check, one per command, and the names this runner doesn't have. */
  function toCheck(names) {
    const missing = [];
    const byCommand = new Map();
    for (const name of names) {
      const agent = agents.get(name);
      if (!agent) missing.push(name);
      else {
        const command = JSON.stringify([agent.command, agent.args || []]);
        if (!byCommand.has(command)) byCommand.set(command, agent);
      }
    }
    return { missing, agents: [...byCommand.values()] };
  }
  const keyOf = (machine, check) =>
    createHash('sha256')
      .update(
        JSON.stringify([
          machine.kind,
          machine.config,
          check.agents.map((agent) => [agent.command, agent.args || []]),
          check.missing,
        ]),
      )
      .digest('hex');

  async function checkSsh(machine, check, signal) {
    const target = machine.config?.target || machine.id;
    let facts;
    try {
      facts = await ssh.check({ machine, agents: check.agents, signal });
    } catch (error) {
      return {
        state: 'unavailable',
        reason:
          error?.code === 'ssh_unavailable'
            ? `Can't reach ${target} over SSH.`
            : error?.code === 'remote_command_failed'
              ? `Node or Git doesn't run on ${target}.`
              : `The runner couldn't check ${target}.`,
      };
    }
    const memory =
      Number.isInteger(facts?.free_memory_mb) && facts.free_memory_mb >= 0
        ? facts.free_memory_mb
        : undefined;
    const failed = check.agents.find((agent) => facts?.agents?.[agent.name] !== 'ready');
    const why = failed && facts?.reasons?.[failed.name];
    const reason = check.missing.length
      ? `Agent ${check.missing[0]} isn't set up in this runner.`
      : failed
        ? `${failed.name} didn't start on ${target}${why ? `: ${why}` : '.'}`
        : null;
    // It reached Node there, so its memory can be read again even when an agent didn't start.
    return { state: reason ? 'unavailable' : 'ready', reason, memory, reached: true };
  }

  async function checkBox(machine, signal) {
    const provider = machine.name || machine.config?.provider || machine.id;
    let words = '';
    // boxes.mjs logs the command's own words, masked and cut to 300 characters; the reason
    // ends with them.
    const heard = (line) => {
      const said = /^Box list \w+ \(\w+\): (".*")$/s.exec(line)?.[1];
      if (said) words = JSON.parse(said).replace(/\s+/g, ' ').trim();
      return log(line);
    };
    let commands;
    try {
      commands = boxCommands(machine.config, { log: heard, mask, readProviderKey });
    } catch (error) {
      return {
        state: 'unavailable',
        reason: `The box provider ${provider}'s commands can't be used: ${error.message}`,
      };
    }
    const answer = await commands.list(undefined, { signal });
    if (answer.result === 'refused' && ['key', 'no_key'].includes(answer.why)) {
      return {
        state: 'unavailable',
        reason:
          provider + ': ' + (answer.why === 'key' ? 'key not accepted' : 'no key saved') + '.',
      };
    }
    return answer.result === 'done'
      ? { state: 'ready', reason: null }
      : {
          state: 'unavailable',
          reason: `The box provider ${provider}'s list command ${LIST_WORDS[answer.why] || 'failed'}.${words && ` ${words}`}`,
        };
  }

  function enqueue(machine, key, check) {
    const one = record(machine.id);
    one.pending = key;
    queue = queue
      .then(async () => {
        if (closed || one.pending !== key) return;
        const controller = new AbortController();
        controllers.add(controller);
        let result;
        try {
          result =
            machine.kind === 'ssh'
              ? await checkSsh(machine, check, controller.signal)
              : await checkBox(machine, controller.signal);
        } catch {
          result = { state: 'unavailable', reason: "The runner couldn't check this machine." };
        } finally {
          controllers.delete(controller);
        }
        if (closed || one.pending !== key) return;
        // Once per key: a failed check waits for a change of the machine or a restart.
        one.key = key;
        one.pending = null;
        one.result = { state: result.state, reason: result.reason ? said(result.reason) : null };
        one.memory = result.memory;
        one.memoryAt = clock.now();
        one.reached = result.reached === true;
        log(`machine ${machine.id} checked: ${result.state}`);
      })
      .catch(() => log('machine check failed'));
  }

  function readMemory(machine, one) {
    const controller = new AbortController();
    const read = { controller, startedAt: clock.now() };
    one.read = read;
    Promise.resolve()
      .then(() => ssh.readMemory({ machine, signal: controller.signal }))
      .then(
        ({ free_memory_mb }) => {
          if (one.read !== read) return;
          one.read = null;
          one.memory = free_memory_mb;
          one.memoryAt = clock.now();
        },
        () => {
          if (one.read !== read) return;
          // Never the last value: memory that couldn't be read is unknown, so it holds no start.
          one.read = null;
          one.memory = undefined;
          one.memoryAt = clock.now();
        },
      );
  }

  /** Memory reads for idle SSH machines whose check reached Node; one with a worker is never read. */
  function readMemories(busy) {
    const now = clock.now();
    for (const machine of machines) {
      const one = records.get(machine.id);
      if (machine.kind !== 'ssh' || !one?.result) continue;
      if (one.read && (busy.has(machine.id) || now - one.read.startedAt >= MEMORY_READ_LIMIT)) {
        one.read.controller.abort();
        one.read = null;
        one.memory = undefined;
        one.memoryAt = now;
      }
      if (busy.has(machine.id)) {
        // Its worker reports it; once idle again, its memory is read at once.
        one.memory = undefined;
        one.memoryAt = 0;
        continue;
      }
      if (!one.reached || one.read || one.pending) continue;
      if (now - one.memoryAt >= MACHINE_REPORT_EVERY) readMemory(machine, one);
    }
  }

  return {
    /** Reads the machines and starts the checks whose key changed. It never throws. */
    async refresh() {
      if (closed || !enabled) return;
      let answer;
      try {
        answer = await request('/agent/workers/machines');
      } catch (error) {
        if (error?.status === 404) machines = null;
        return;
      }
      if (!Array.isArray(answer?.machines)) return;
      machines = answer.machines.filter(
        (machine) =>
          typeof machine?.id === 'string' && ['local', 'ssh', 'box'].includes(machine.kind),
      );
      const ids = new Set(machines.map((machine) => machine.id));
      for (const id of records.keys()) if (!ids.has(id)) records.delete(id);
      for (const machine of machines) {
        if (machine.kind === 'local') continue;
        const check =
          machine.kind === 'ssh'
            ? toCheck(Array.isArray(machine.agents) ? machine.agents : [])
            : { missing: [], agents: [] };
        const key = keyOf(machine, check);
        const one = record(machine.id);
        if (one.key !== key && one.pending !== key) enqueue(machine, key, check);
      }
    },
    /** Whether this Docket takes idle reports, This PC's memory and reasons. */
    known: () => machines !== null,
    /** This PC's free memory, from the OS. */
    freeMemory,
    /** The idle machines' reports for this heartbeat: when they change, else every 5 minutes. */
    reports(busy = new Set()) {
      if (!machines || closed) return [];
      readMemories(busy);
      const now = clock.now();
      const out = [];
      for (const machine of machines) {
        if (busy.has(machine.id)) continue;
        const one = record(machine.id);
        let report;
        if (machine.kind === 'local')
          report = { id: machine.id, state: 'ready', facts: { free_memory_mb: freeMemory() } };
        else if (!one.result) continue;
        else {
          // Review 1: a value older than 5 minutes is sent only while its read is under way.
          const fresh = now - one.memoryAt < MACHINE_REPORT_EVERY || one.read;
          report = {
            id: machine.id,
            state: one.result.state,
            ...(one.result.reason && { reason: one.result.reason }),
            facts:
              machine.kind === 'ssh' && one.memory !== undefined && fresh
                ? { free_memory_mb: one.memory }
                : {},
          };
        }
        // This PC's memory moves all the time: it alone never makes a report.
        const seen = JSON.stringify([
          report.state,
          report.reason,
          machine.kind === 'local' ? null : report.facts,
        ]);
        if (one.seen === seen && now - one.sentAt < MACHINE_REPORT_EVERY) continue;
        one.seen = seen;
        one.sentAt = now;
        out.push(report);
      }
      return out;
    },
    /** Settles once the checks started so far are done (tests). */
    async idle() {
      let before;
      do {
        before = queue;
        await queue;
      } while (before !== queue);
    },
    close() {
      closed = true;
      for (const controller of controllers) controller.abort();
      for (const one of records.values()) one.read?.controller.abort();
    },
  };
}
