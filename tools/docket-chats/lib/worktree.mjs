import { mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const safe = /^[A-Za-z0-9_-]{1,100}$/;
async function git(cwd, ...args) {
  await exec('git', args, { cwd, windowsHide: true });
}

export function createWorktree({ repository, chatsFolder }) {
  return async function ensureWorktree(turn) {
    const name = turn.scope === 'advisor' ? `${turn.project_key}-advisor` : turn.item_id;
    if (!safe.test(name || '')) throw new Error('Invalid chat worktree name');
    const target = resolve(chatsFolder, name);
    if (target !== join(resolve(chatsFolder), name)) throw new Error('Invalid chat worktree path');
    await mkdir(chatsFolder, { recursive: true });
    await git(repository, 'fetch', 'origin', 'main');
    let exists = false;
    try {
      exists = (await stat(target)).isDirectory();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!exists) await git(repository, 'worktree', 'add', '--detach', target, 'origin/main');
    else {
      await git(target, 'fetch', 'origin', 'main');
      await git(target, 'merge', '--ff-only', 'origin/main');
    }
    return target;
  };
}
