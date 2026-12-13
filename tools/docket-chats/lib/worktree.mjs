import { lstat, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const safe = /^[A-Za-z0-9_-]{1,100}$/;
async function git(cwd, ...args) {
  await exec('git', args, { cwd, windowsHide: true });
}

export function createWorktree({ repository, chatsFolder, baseRef = 'origin/main' }) {
  return async function ensureWorktree(turn) {
    const name = turn.scope === 'advisor' ? `${turn.project_key}-advisor` : turn.item_id;
    if (!safe.test(name || '')) throw new Error('Invalid chat worktree name');
    const target = resolve(chatsFolder, name);
    if (target !== join(resolve(chatsFolder), name)) throw new Error('Invalid chat worktree path');
    await mkdir(chatsFolder, { recursive: true });
    const folderInfo = await lstat(chatsFolder);
    if (folderInfo.isSymbolicLink()) throw new Error('Chats folder symlink is not allowed');
    const canonicalFolder = await realpath(chatsFolder);
    let exists = false;
    try {
      const targetInfo = await lstat(target);
      if (targetInfo.isSymbolicLink()) throw new Error('Chat worktree symlink is not allowed');
      if (!targetInfo.isDirectory()) throw new Error('Chat worktree path is not a directory');
      const canonicalTarget = await realpath(target);
      const inside = relative(canonicalFolder, canonicalTarget);
      if (!inside || inside.startsWith('..') || isAbsolute(inside))
        throw new Error('Chat worktree is outside chats folder');
      exists = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (exists) return target;
    if (!/^origin\/[A-Za-z0-9._/-]+$/.test(baseRef) || baseRef.includes('..'))
      throw new Error('Invalid worktree base ref');
    await git(repository, 'fetch', 'origin', baseRef.slice(7));
    await git(repository, 'worktree', 'add', '--detach', target, baseRef);
    return target;
  };
}
