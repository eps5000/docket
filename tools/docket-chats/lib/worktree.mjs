import { lstat, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const safe = /^[A-Za-z0-9_-]{1,100}$/;
const branchName = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const gitEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  GIT_ASKPASS: '__docket_git_prompt_disabled__',
  SSH_ASKPASS: '__docket_git_prompt_disabled__',
};
const git = async (cwd, ...args) =>
  (
    await exec('git', args, {
      cwd,
      env: gitEnv,
      windowsHide: true,
      timeout: 15_000,
    })
  ).stdout.trim();
const workerGit = async (cwd, ...args) => {
  await exec('git', args, { cwd, windowsHide: true });
};

export class RepositoryError extends Error {}

export function repositoryIdentity(value) {
  if (typeof value !== 'string' || !value || /[\r\n\0]/.test(value)) return null;
  if (isAbsolute(value)) return `local:${resolve(value).toLowerCase()}`;
  const safePair = (pair) =>
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(pair) &&
    !pair.split('/').some((part) => part === '.' || part === '..');
  if (safePair(value)) return `github.com/${value.toLowerCase()}`;
  let host, path;
  const scp = /^git@([A-Za-z0-9.-]+):([^?#]+)$/.exec(value);
  if (scp) [host, path] = [scp[1], scp[2]];
  else {
    try {
      const url = new URL(value);
      if (
        !['https:', 'ssh:'].includes(url.protocol) ||
        url.password ||
        (url.username && !(url.protocol === 'ssh:' && url.username === 'git')) ||
        url.search ||
        url.hash ||
        url.port
      )
        return null;
      host = url.hostname;
      path = url.pathname.replace(/^\//, '');
    } catch {
      return null;
    }
  }
  path = path.replace(/\.git$/i, '');
  return host && /^[A-Za-z0-9.-]+$/.test(host) && safePair(path)
    ? `${host.toLowerCase()}/${path.toLowerCase()}`
    : null;
}

async function exists(path) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new RepositoryError(
        'An unsafe chat folder needs to be fixed before this chat can start.',
      );
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
const origin = async (path) =>
  repositoryIdentity(await git(path, 'remote', 'get-url', 'origin').catch(() => ''));
const commonDir = async (path) =>
  resolve(path, await git(path, 'rev-parse', '--git-common-dir')).toLowerCase();
const projectName = (turn) =>
  /^[\p{L}\p{N} ._-]{1,80}$/u.test(turn.project_name || '')
    ? turn.project_name
    : turn.project_key || 'This project';

/** Resolve a chat's recorded repository before any ACP agent starts. */
export function createWorktree({
  repository,
  chatsFolder,
  baseRef = 'origin/main',
  fetchIntervalMs = 120_000,
}) {
  const locks = new Map();
  const fetched = new Map();
  return async function ensureWorktree(turn) {
    // DKT-278 local worker mode still uses this helper with its own origin gate.
    if (turn.scope === 'worker') {
      if (
        !safe.test(turn.item_id || '') ||
        !/^origin\/[A-Za-z0-9._/-]+$/.test(baseRef) ||
        baseRef.includes('..')
      )
        throw new Error('Invalid worker worktree path or base ref');
      const root = resolve(chatsFolder);
      await mkdir(root, { recursive: true });
      if ((await lstat(root)).isSymbolicLink())
        throw new Error('Worker folder symlink is not allowed');
      const target = join(root, turn.item_id);
      if (await exists(target)) {
        const inside = relative(await realpath(root), await realpath(target));
        if (!inside || inside.startsWith('..') || isAbsolute(inside))
          throw new Error('Worker worktree is outside its folder');
        return target;
      }
      await workerGit(repository, 'fetch', 'origin', baseRef.slice(7));
      await workerGit(repository, 'worktree', 'add', '--detach', target, baseRef);
      return target;
    }
    const project = projectName(turn);
    const key = repositoryIdentity(turn.repository);
    if (!key)
      throw new RepositoryError(
        `${project} has no valid repository set, so this chat can't start. Set its GitHub repository in Settings, then try again.`,
      );
    const branch = turn.main_branch;
    if (
      typeof branch !== 'string' ||
      !branchName.test(branch) ||
      branch.includes('..') ||
      branch.endsWith('/')
    )
      throw new RepositoryError(
        `${project} has no valid main branch, so this chat can't start. Set it in Settings, then try again.`,
      );
    const name = turn.scope === 'advisor' ? `${turn.project_key}-advisor` : turn.item_id;
    if (!safe.test(name || '')) throw new RepositoryError('Invalid chat worktree name');
    const previous = locks.get(key) || Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(async () => {
        const root = resolve(chatsFolder);
        await mkdir(root, { recursive: true });
        if ((await lstat(root)).isSymbolicLink())
          throw new RepositoryError('Chats folder symlink is not allowed');
        const canonicalRoot = await realpath(root);
        const hash = createHash('sha256').update(key).digest('hex').slice(0, 12);
        const repoRoot = join(root, '.repositories');
        await mkdir(repoRoot, { recursive: true });
        if ((await lstat(repoRoot)).isSymbolicLink())
          throw new RepositoryError('Repository folder symlink is not allowed');
        let clone = null;
        if (repository && (await origin(repository)) === key) clone = repository;
        if (!clone) {
          for (let i = 0; i < 20; i++) {
            const candidate = join(repoRoot, `${hash}${i ? `-${i}` : ''}`);
            if (await exists(candidate)) {
              if ((await origin(candidate)) === key) {
                clone = candidate;
                break;
              }
              continue;
            }
            const url = key.startsWith('local:') ? turn.repository : `https://${key}.git`;
            try {
              await git(root, 'clone', '--no-checkout', '--', url, candidate);
              if ((await origin(candidate)) !== key) throw new Error('origin mismatch');
            } catch {
              throw new RepositoryError(
                `${project}'s repository could not be cloned, so this chat can't start. Check its GitHub repository in Settings, then try again.`,
              );
            }
            clone = candidate;
            fetched.set(await commonDir(candidate), Date.now());
            break;
          }
        }
        if (!clone)
          throw new RepositoryError(
            `${project}'s repository origin could not be verified, so this chat can't start. Correct its GitHub repository in Settings, then try again.`,
          );
        const primary = join(root, name);
        let target = primary;
        let migrated = false;
        if ((await exists(primary)) && (await origin(primary)) !== key) {
          migrated = true;
          target = null;
          for (let i = 0; i < 20; i++) {
            const candidate = join(root, `${name}-${hash}${i ? `-${i}` : ''}`);
            if (!(await exists(candidate)) || (await origin(candidate)) === key) {
              target = candidate;
              break;
            }
          }
          if (!target)
            throw new RepositoryError(
              `${project}'s chat folder has the wrong origin, so this chat can't start. Fix the folder, then try again.`,
            );
        }
        const hadTarget = await exists(target);
        if (hadTarget) {
          const inside = relative(canonicalRoot, await realpath(target));
          if (
            !inside ||
            inside.startsWith('..') ||
            isAbsolute(inside) ||
            (await origin(target)) !== key
          )
            throw new RepositoryError(
              `${project}'s chat folder has the wrong origin, so this chat can't start. Fix the folder, then try again.`,
            );
        }
        let warning = false;
        const fetchFrom =
          hadTarget && (await commonDir(target)) !== (await commonDir(clone)) ? target : clone;
        const fetchKey = await commonDir(fetchFrom);
        if (!fetched.has(fetchKey) || Date.now() - fetched.get(fetchKey) >= fetchIntervalMs) {
          try {
            await git(fetchFrom, 'fetch', 'origin', branch);
            fetched.set(fetchKey, Date.now());
          } catch {
            if (!hadTarget)
              throw new RepositoryError(
                `${project}'s main branch could not be fetched, so this chat can't start. Check its GitHub repository and main branch in Settings, then try again.`,
              );
            warning = true;
          }
        }
        if (!hadTarget) {
          try {
            await git(clone, 'worktree', 'add', '--detach', target, `origin/${branch}`);
          } catch {
            throw new RepositoryError(
              `${project}'s main branch could not be opened, so this chat can't start. Check its GitHub repository and main branch in Settings, then try again.`,
            );
          }
        } else if (!warning) {
          const currentBranch = await git(target, 'symbolic-ref', '-q', 'HEAD').catch(() => '');
          const changed = await git(target, 'status', '--porcelain', '--untracked-files=no').catch(
            () => 'unknown',
          );
          if (!currentBranch && !changed) {
            try {
              await git(target, 'merge-base', '--is-ancestor', 'HEAD', `origin/${branch}`);
              await git(target, 'merge', '--ff-only', `origin/${branch}`);
            } catch {
              warning = true;
            }
          }
        }
        const sha = await git(target, 'rev-parse', '--short=12', 'HEAD').catch(() => null);
        if (!sha)
          throw new RepositoryError(
            `${project}'s chat folder could not be checked, so this chat can't start. Fix the folder, then try again.`,
          );
        return {
          cwd: target,
          migrated,
          notice: migrated && !hadTarget,
          projectName: project,
          warning: warning
            ? `This chat is on commit ${sha} and may be behind ${project}'s main branch. Check its code before continuing.\n`
            : null,
        };
      });
    locks.set(key, task);
    try {
      return await task;
    } finally {
      if (locks.get(key) === task) locks.delete(key);
    }
  };
}
