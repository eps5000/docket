import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute, resolve } from 'node:path';
import { createWorktree } from '../worktree.mjs';
import { startAgent } from '../acp-client.mjs';
import { allowsPermission } from '../permissions.mjs';
import { createBridge } from '../bridge.mjs';
import { createSshAdapter } from './ssh.mjs';
import { createBoxAdapter } from './boxes.mjs';

const exec = promisify(execFile);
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

function repositoryMatches(expected, remote) {
  if (!expected || !remote) return false;
  if (isAbsolute(expected)) return resolve(expected) === resolve(remote);
  const normalized = remote
    .replace(/\\/g, '/')
    .replace(/^git@github\.com:/, 'github.com/')
    .replace(/^https?:\/\//, '')
    .replace(/\.git$/, '');
  return normalized === expected || normalized.endsWith(`/${expected}`);
}

/**
 * A machine adapter has only prepare({dispatch,workspace,machine}) -> cwd,
 * openBridge({dispatch,machine,worktree,runHome}) ->
 *   {mcpServer,sessionId,call,close,ready?},
 * start({agentConfig,cwd,dispatch,workspace,machine,onUpdate,permissionPolicy}) -> ACP agent,
 * and teardown({agent,bridge,dispatch,workspace,machine,cwd,reason}).
 * The dispatch loop owns Docket state and timing;
 * later SSH/box/credential adapters change placement without changing it.
 */
export function createMachines(config) {
  const ssh = createSshAdapter(config);
  return {
    local: {
      async openBridge({ dispatch }) {
        const bridge = await (config.bridge || createBridge(config)).open({
          scope: 'worker',
          item_id: dispatch.item_id,
          project_key: dispatch.project_key,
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
        const remote = (
          await exec('git', ['remote', 'get-url', 'origin'], {
            cwd: config.repository,
            windowsHide: true,
          })
        ).stdout.trim();
        if (!repositoryMatches(workspace.repository, remote))
          throw new Error('Worker repository does not match dispatch');
        if (!safeBase.test(workspace.base_ref) || workspace.base_ref.includes('..'))
          throw new Error('Worker base ref is invalid');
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
        const worktree = createWorktree({
          repository: config.repository,
          chatsFolder: config.workersFolder,
          baseRef: workspace.base_ref,
        });
        const cwd = await worktree({ item_id: dispatch.item_id, scope: 'worker' });
        await exec('git', ['fetch', 'origin', workspace.base_ref.slice(7)], {
          cwd,
          windowsHide: true,
        });
        const current = (
          await exec('git', ['branch', '--show-current'], { cwd, windowsHide: true })
        ).stdout.trim();
        if (!current) {
          const dirty = (
            await exec('git', ['status', '--porcelain'], { cwd, windowsHide: true })
          ).stdout.trim();
          const ahead = Number(
            (
              await exec('git', ['rev-list', '--count', `${workspace.base_ref}..HEAD`], {
                cwd,
                windowsHide: true,
              })
            ).stdout.trim(),
          );
          if (dirty || ahead) throw new Error('Detached worker worktree has local work');
          await exec('git', ['reset', '--hard', workspace.base_ref], { cwd, windowsHide: true });
          const existing = (
            await exec('git', ['branch', '--list', branch], { cwd, windowsHide: true })
          ).stdout.trim();
          await exec('git', existing ? ['switch', branch] : ['switch', '-c', branch], {
            cwd,
            windowsHide: true,
          });
        } else if (current !== branch) throw new Error('Worker worktree has a different branch');
        const dirty = (
          await exec('git', ['status', '--porcelain'], { cwd, windowsHide: true })
        ).stdout.trim();
        if (!dirty) {
          try {
            await exec('git', ['merge', '--ff-only', workspace.base_ref], {
              cwd,
              windowsHide: true,
            });
          } catch {
            /* Preserve agent commits if the branch has diverged. */
          }
        }
        return cwd;
      },
      start({ agentConfig, cwd, onUpdate, permissionPolicy }) {
        return startAgent(agentConfig, cwd, onUpdate, permissionPolicy);
      },
      async teardown({ agent }) {
        await agent?.close();
      },
    },
    ssh,
    box: createBoxAdapter({ ...config, sshAdapter: ssh }),
  };
}
