import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createWorktree } from '../worktree.mjs';
import { startAgent } from '../acp-client.mjs';

const exec = promisify(execFile);
const safeBranch = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/**
 * A machine adapter has only prepare({dispatch,workspace}) -> cwd,
 * start({agentConfig,cwd,onUpdate,permissionPolicy}) -> ACP agent, and
 * teardown({agent,bridge}). The dispatch loop owns Docket state and timing;
 * later SSH/box/credential adapters change placement without changing it.
 */
export function createMachines(config) {
  const worktree = createWorktree({
    repository: config.repository,
    chatsFolder: config.workersFolder,
  });
  return {
    local: {
      async prepare({ dispatch, workspace }) {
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
        const cwd = await worktree({ item_id: dispatch.item_id, scope: 'worker' });
        const current = (
          await exec('git', ['branch', '--show-current'], { cwd, windowsHide: true })
        ).stdout.trim();
        if (!current) await exec('git', ['switch', '-c', branch], { cwd, windowsHide: true });
        else if (current !== branch) throw new Error('Worker worktree has a different branch');
        return cwd;
      },
      start({ agentConfig, cwd, onUpdate, permissionPolicy }) {
        return startAgent(agentConfig, cwd, onUpdate, permissionPolicy);
      },
      async teardown({ agent, bridge }) {
        try {
          await agent?.close();
        } finally {
          await bridge?.close();
        }
      },
    },
  };
}
