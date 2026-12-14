import { access, lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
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
const execGit = (cwd, args, timeout) =>
  new Promise((resolve, reject) => {
    let expired = false;
    let termination = Promise.resolve();
    const child = execFile(
      'git',
      args,
      { cwd, env: gitEnv, windowsHide: true, detached: process.platform !== 'win32' },
      async (error, stdout) => {
        clearTimeout(timer);
        if (expired) {
          await termination;
          reject(new Error('Git command timed out'));
        } else if (error) reject(error);
        else resolve(stdout.trim());
      },
    );
    const timer = setTimeout(() => {
      expired = true;
      if (process.platform === 'win32') {
        termination = new Promise((done) => {
          execFile(
            'taskkill',
            ['/PID', String(child.pid), '/T', '/F'],
            { windowsHide: true, timeout: 5_000 },
            () => {
              child.kill('SIGKILL');
              done();
            },
          );
        });
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    }, timeout);
  });
const git = (cwd, ...args) => execGit(cwd, args, 15_000);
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
        (url.protocol === 'ssh:' && url.username && url.username !== 'git') ||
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
const fileExists = async (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const samePath = (left, right) => resolve(left).toLowerCase() === resolve(right).toLowerCase();
const exactOrigin = async (path) => {
  const top = await git(path, 'rev-parse', '--show-toplevel');
  if (!samePath(path, top)) return null;
  return repositoryIdentity(await git(path, 'remote', 'get-url', 'origin'));
};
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
  gitCommand = execGit,
  now = Date.now,
}) {
  const locks = new Map();
  const fetched = new Map();
  const command = (cwd, ...args) => gitCommand(cwd, args, 15_000);
  const longCommand = (timeout, cwd, ...args) => gitCommand(cwd, args, timeout);
  return async function ensureWorktree(turn, { onCloneStart } = {}) {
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
    if (turn.repository === undefined || turn.main_branch === undefined)
      throw new RepositoryError(
        `Docket needs updating before ${project}'s chat can start. Update Docket, then try again.`,
      );
    const key = repositoryIdentity(turn.repository);
    if (!key)
      throw new RepositoryError(
        `${project} has no valid repository set, so this chat can't start. Set its GitHub repository in Settings, then try again.`,
      );
    const repoLabel = key.startsWith('github.com/')
      ? key.slice('github.com/'.length)
      : 'local repository';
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
        if (repository && (await exactOrigin(repository).catch(() => null)) === key)
          clone = repository;
        if (!clone) {
          for (let i = 0; i < 20; i++) {
            const candidate = join(repoRoot, `${hash}${i ? `-${i}` : ''}`);
            if (await exists(candidate)) {
              if (
                (await exactOrigin(candidate).catch(() => null)) === key &&
                (await fileExists(join(candidate, '.git', 'docket-chat-complete')))
              ) {
                clone = candidate;
                break;
              }
              continue;
            }
            const url = key.startsWith('local:') ? turn.repository : `https://${key}.git`;
            const temporary = join(repoRoot, `.clone-${hash}-${randomUUID()}`);
            await onCloneStart?.(project);
            try {
              await longCommand(600_000, root, 'clone', '--no-checkout', '--', url, temporary);
              if ((await exactOrigin(temporary)) !== key) throw new Error('origin mismatch');
              await writeFile(join(temporary, '.git', 'docket-chat-complete'), '');
              await rename(temporary, candidate);
            } catch {
              await rm(temporary, { recursive: true, force: true }).catch(() => {});
              throw new RepositoryError(
                `Docket couldn't get ${project}'s code (${repoLabel}). Check that Git on this PC can open that repository, and that the name in Settings is right, then try again.`,
              );
            }
            clone = candidate;
            fetched.set(`${await commonDir(candidate)}|${branch}`, { at: now(), ok: true });
            break;
          }
        }
        if (!clone)
          throw new RepositoryError(
            `${project}'s repository origin could not be verified, so this chat can't start. Correct its GitHub repository in Settings, then try again.`,
          );
        const primary = join(root, name);
        const incompleteMarker = (path) =>
          join(repoRoot, `.creating-${createHash('sha256').update(resolve(path)).digest('hex')}`);
        const checkedOrigin = async (path) => {
          let value;
          try {
            value = await exactOrigin(path);
          } catch {
            throw new RepositoryError(
              `${project}'s chat folder origin could not be verified, so this chat can't start. Fix its Git folder, then try again.`,
            );
          }
          if (!value)
            throw new RepositoryError(
              `${project}'s chat folder Git root could not be verified, so this chat can't start. Fix its Git folder, then try again.`,
            );
          return value;
        };
        const validTarget = async (path) =>
          (await checkedOrigin(path)) === key &&
          (await fileExists(
            resolve(path, await command(path, 'rev-parse', '--git-path', 'index')),
          )) &&
          !(await fileExists(incompleteMarker(path)));
        let target = primary;
        let migrated = false;
        if (await exists(primary)) {
          migrated = (await checkedOrigin(primary)) !== key;
          if (!(await validTarget(primary))) {
            target = null;
            for (let i = 0; i < 20; i++) {
              const candidate = join(root, `${name}-${hash}${i ? `-${i}` : ''}`);
              if (!(await exists(candidate)) || (await validTarget(candidate))) {
                target = candidate;
                break;
              }
            }
            if (!target)
              throw new RepositoryError(
                `${project}'s chat folder has no safe location, so this chat can't start. Fix the folder, then try again.`,
              );
          }
        }
        const hadTarget = await exists(target);
        if (hadTarget) {
          const inside = relative(canonicalRoot, await realpath(target));
          if (
            !inside ||
            inside.startsWith('..') ||
            isAbsolute(inside) ||
            !(await validTarget(target))
          )
            throw new RepositoryError(
              `${project}'s chat folder has the wrong origin, so this chat can't start. Fix the folder, then try again.`,
            );
        }
        let warning = false;
        const fetchFrom =
          hadTarget && (await commonDir(target)) !== (await commonDir(clone)) ? target : clone;
        const fetchKey = `${await commonDir(fetchFrom)}|${branch}`;
        const lastFetch = fetched.get(fetchKey);
        if (!lastFetch || now() - lastFetch.at >= fetchIntervalMs) {
          try {
            await command(fetchFrom, 'fetch', 'origin', branch);
            fetched.set(fetchKey, { at: now(), ok: true });
          } catch {
            fetched.set(fetchKey, { at: now(), ok: false });
            if (!hadTarget)
              throw new RepositoryError(
                `Docket couldn't get ${project}'s code (${repoLabel}). Check that Git on this PC can open that repository, and that its name and main branch in Settings are right, then try again.`,
              );
            warning = true;
          }
        } else if (!lastFetch.ok) {
          if (!hadTarget)
            throw new RepositoryError(
              `Docket couldn't get ${project}'s code (${repoLabel}). Check that Git on this PC can open that repository, and that its name and main branch in Settings are right, then try again.`,
            );
          warning = true;
        }
        if (!hadTarget) {
          await writeFile(incompleteMarker(target), '');
          try {
            await longCommand(
              300_000,
              clone,
              'worktree',
              'add',
              '--force',
              '--detach',
              target,
              `origin/${branch}`,
            );
            if (
              (await exactOrigin(target)) !== key ||
              !(await fileExists(
                resolve(target, await command(target, 'rev-parse', '--git-path', 'index')),
              ))
            )
              throw new Error('new worktree origin mismatch');
            await rm(incompleteMarker(target));
          } catch {
            throw new RepositoryError(
              `${project}'s chat folder could not be opened. Check its permissions and free space on this PC, and its main branch in Settings, then try again.`,
            );
          }
        } else if (!warning) {
          let currentBranch;
          try {
            currentBranch = await command(target, 'symbolic-ref', '-q', 'HEAD');
          } catch (error) {
            if (error.code === 1) currentBranch = '';
            else warning = true;
          }
          let changed;
          try {
            changed = await command(target, 'status', '--porcelain', '--untracked-files=no');
          } catch {
            changed = 'unknown';
            warning = true;
          }
          if (!warning && !currentBranch && !changed) {
            try {
              await command(target, 'merge-base', '--is-ancestor', 'HEAD', `origin/${branch}`);
              await command(
                target,
                'merge',
                '--ff-only',
                '--no-overwrite-ignore',
                `origin/${branch}`,
              );
            } catch {
              warning = true;
            }
          }
          if (currentBranch || changed) {
            const ahead = await command(
              target,
              'rev-list',
              '--count',
              `HEAD..origin/${branch}`,
            ).catch(() => '0');
            if (Number(ahead) > 0) warning = true;
          }
        }
        const sha = await git(target, 'rev-parse', '--short=12', 'HEAD').catch(() => null);
        if (!sha)
          throw new RepositoryError(
            `${project}'s chat folder could not be checked, so this chat can't start. Fix the folder, then try again.`,
          );
        return {
          cwd: target,
          migrated: migrated || target !== primary,
          notice: migrated && !hadTarget,
          oldFolderName: migrated && !hadTarget ? name : null,
          projectName: project,
          warning: warning
            ? `This chat is on commit ${sha} and may be behind ${project}'s main branch. Check its code before continuing.\n`
            : null,
        };
      });
    locks.set(key, task);
    try {
      return await task;
    } catch (error) {
      if (error instanceof RepositoryError) throw error;
      throw new RepositoryError(
        `${project}'s chat folder could not be prepared. Check its permissions and free space on this PC, then try again.`,
      );
    } finally {
      if (locks.get(key) === task) locks.delete(key);
    }
  };
}
