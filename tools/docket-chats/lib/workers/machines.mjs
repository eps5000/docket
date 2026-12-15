import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { createWorktree, execGit, RepositoryError } from '../worktree.mjs';
import { startAgent } from '../acp-client.mjs';
import { allowsPermission } from '../permissions.mjs';
import { createBridge } from '../bridge.mjs';
import { createSshAdapter } from './ssh.mjs';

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
          requested: dispatch.requested_by === 'producer',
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
        if (dispatch.requested_by === 'producer') {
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
        if (dispatch.requested_by !== 'producer') return 'kept';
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
