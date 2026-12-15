import { access, lstat, mkdir, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
const safe = /^[A-Za-z0-9_-]{1,100}$/;
const branchName = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const gitEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  GIT_ASKPASS: '__docket_git_prompt_disabled__',
  SSH_ASKPASS: '__docket_git_prompt_disabled__',
  // The runner recognizes some refusals by their English words.
  LC_ALL: 'C',
};
export const execGit = (cwd, args, timeout, command = 'git') =>
  new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const settle = (error, stdout = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(stdout.trim());
    };
    const child = spawn(command, args, {
      cwd,
      env: gitEnv,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const killTree = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            timeout: 5_000,
            stdio: 'ignore',
          });
        } catch {
          child.kill('SIGKILL');
        }
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 1_048_576) {
        killTree();
        settle(new Error('Git output is too large'));
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    child.once('error', settle);
    child.once('close', (code, signal) => {
      if (timedOut || settled) return;
      if (code === 0) settle(null, stdout);
      else
        settle(
          Object.assign(new Error(`Git command failed (${code ?? signal})`), {
            code,
            gitStderr: stderr,
          }),
        );
    });
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killTree();
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle(new Error('Git command timed out'));
    }, timeout);
  });
const git = (cwd, ...args) => execGit(cwd, args, 15_000);
export class RepositoryError extends Error {}
/** Git refuses a checkout that was killed midway until it is forced twice: it is still locked. */
const removeHint = (path) =>
  `run git worktree remove -f -f "${path}" in the project's own clone. That deletes any files in that folder.`;
/** DKT-700: what origin said, or didn't, about a commit that a requested worker starts at. */
export const missingCommit = (commit, repository) =>
  `Commit ${commit.slice(0, 12)} isn't on a branch of ${repository}. Push it, then ask for this worker again.`;
export const unfetchedCommit = (commit, repository) =>
  `Commit ${commit.slice(0, 12)} could not be fetched from ${repository}. Check that it can be reached, then ask for this worker again.`;
/** Git's own words for a commit that origin doesn't hand out. Anything else is a failed fetch. */
export const ORIGIN_LACKS = /not our ref|couldn't find remote ref/;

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

async function exists(path, kind = 'chat') {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new RepositoryError(
        `An unsafe ${kind} folder needs to be fixed before this ${kind} can start.`,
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
const sameRealPath = async (left, right) =>
  (await realpath(left)).toLowerCase() === (await realpath(right)).toLowerCase();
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
  gitTimeoutMs = 15_000,
  fetchTimeoutMs = 60_000,
  mergeTimeoutMs = 120_000,
  setupTimeoutMs = 600_000,
  gitCommand = execGit,
  now = Date.now,
}) {
  const locks = new Map();
  const fetched = new Map();
  let cleanupPromise = null;
  return async function ensureWorktree(turn, { onCloneStart } = {}) {
    const worker = turn.scope === 'worker';
    if (worker) {
      if (
        !safe.test(turn.item_id || '') ||
        !/^origin\/[A-Za-z0-9._/-]+$/.test(baseRef) ||
        baseRef.includes('..')
      )
        throw new Error('Invalid worker worktree path or base ref');
      if (!turn.repository)
        throw new RepositoryError(
          `${turn.project_key || 'This project'} has no repository set. Set its GitHub repository in Settings.`,
        );
    }
    const project = projectName(turn);
    const kind = worker ? 'worker' : 'chat';
    if (turn.repository === undefined || turn.main_branch === undefined)
      throw new RepositoryError(
        `Docket needs updating before ${project}'s ${kind} can start. Update Docket, then try again.`,
      );
    const key = repositoryIdentity(turn.repository);
    if (!key)
      throw new RepositoryError(
        worker
          ? `${project} has no valid repository set, so this worker can't start. Set its GitHub repository in Settings.`
          : `${project} has no valid repository set, so this chat can't start. Set its GitHub repository in Settings, then try again.`,
      );
    const repoLabel = key.startsWith('github.com/')
      ? key.slice('github.com/'.length)
      : worker
        ? basename(turn.repository)
        : 'local repository';
    const repoSuffix = worker ? ` for ${repoLabel}` : '';
    const codeSuffix = worker ? ` (${repoLabel})` : '';
    const branch = turn.main_branch;
    if (
      typeof branch !== 'string' ||
      !branchName.test(branch) ||
      branch.includes('..') ||
      branch.endsWith('/')
    )
      throw new RepositoryError(
        `${project} has no valid main branch, so this ${kind} can't start. Set it in Settings, then try again.`,
      );
    const name =
      turn.scope === 'advisor' ? `${turn.project_key}-advisor` : turn.folder || turn.item_id;
    if (!safe.test(name || '')) throw new RepositoryError(`Invalid ${kind} worktree name`);
    const deadline = Date.now() + setupTimeoutMs;
    const timed = (cwd, args, limit) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0)
        throw new RepositoryError(
          `${project}'s ${kind} code setup took too long${codeSuffix}. Check Git access on this PC, then try again.`,
        );
      return gitCommand(cwd, args, Math.min(limit, remaining));
    };
    const command = (cwd, ...args) => timed(cwd, args, gitTimeoutMs);
    const longCommand = (timeout, cwd, ...args) => timed(cwd, args, timeout);
    const probe = async (path, branch) => {
      const args = [
        'rev-parse',
        '--show-toplevel',
        '--git-common-dir',
        '--git-path',
        'index',
        'HEAD',
        `refs/remotes/origin/${branch}`,
      ];
      let lines;
      try {
        lines = (await command(path, ...args)).split(/\r?\n/);
      } catch (error) {
        if (error.code !== 128) throw error;
        lines = (await command(path, ...args.slice(0, -1))).split(/\r?\n/);
      }
      if (lines.length < 4) throw new Error('incomplete Git probe');
      const rootMatches = await sameRealPath(path, lines[0]);
      if (!rootMatches) return { rootMatches: false };
      const identity = repositoryIdentity(await command(path, 'remote', 'get-url', 'origin'));
      return {
        rootMatches,
        identity,
        common: (await realpath(resolve(path, lines[1]))).toLowerCase(),
        index: resolve(path, lines[2]),
        head: lines[3],
        branchHead: lines[4] || null,
      };
    };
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
        cleanupPromise ??= (async () => {
          for (const entry of await readdir(repoRoot, { withFileTypes: true })) {
            if (
              !entry.isDirectory() ||
              !/^\.clone-[a-f0-9]{12}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
                entry.name,
              )
            )
              continue;
            const path = resolve(repoRoot, entry.name);
            const inside = relative(resolve(repoRoot), path);
            if (!inside || inside.startsWith('..') || isAbsolute(inside)) continue;
            const info = await lstat(path).catch(() => null);
            if (!info || info.isSymbolicLink() || Date.now() - info.mtimeMs < 86_400_000) continue;
            await rm(path, { recursive: true, force: true }).catch(() => {});
          }
        })().catch(() => {});
        await cleanupPromise;
        const primary = join(root, name);
        const incompleteMarker = (path) =>
          join(repoRoot, `.creating-${createHash('sha256').update(resolve(path)).digest('hex')}`);
        const inspectTarget = async (path, ignoreMarker = false) => {
          if (!ignoreMarker && (await fileExists(incompleteMarker(path))))
            return { state: 'incomplete' };
          let details;
          try {
            details = await probe(path, branch);
          } catch {
            throw new RepositoryError(
              `${project}'s ${kind} folder origin could not be verified, so this ${kind} can't start. Fix its Git folder, then try again.`,
            );
          }
          if (!details.rootMatches)
            throw new RepositoryError(
              `${project}'s ${kind} folder Git root could not be verified, so this ${kind} can't start. Fix its Git folder, then try again.`,
            );
          if (!details.identity)
            throw new RepositoryError(
              `${project}'s ${kind} folder origin could not be verified, so this ${kind} can't start. Fix its Git folder, then try again.`,
            );
          if (details.identity !== key) return { state: 'wrong' };
          if (!(await fileExists(details.index))) return { state: 'incomplete' };
          return { state: 'valid', details };
        };
        let target = primary;
        let migrated = false;
        let targetInfo = null;
        let movedNotice = false;
        const alternates = Array.from({ length: 20 }, (_, i) =>
          join(root, `${name}-${hash}${i ? `-${i}` : ''}`),
        );
        const existingAlternate = async () => {
          for (const candidate of alternates) {
            if (!(await exists(candidate, kind))) continue;
            const inspected = await inspectTarget(candidate);
            if (inspected.state === 'valid') return { path: candidate, info: inspected.details };
          }
          return null;
        };
        if (await exists(primary, kind)) {
          const inspected = await inspectTarget(primary);
          if (worker && inspected.state !== 'valid')
            throw new RepositoryError(
              inspected.state === 'incomplete'
                ? `${project}'s worker folder for ${repoLabel} is incomplete. Before retrying, ${removeHint(primary)}`
                : `${project}'s worker folder has the wrong repository (${repoLabel}). Restore its original Git folder before retrying.`,
            );
          migrated = inspected.state === 'wrong';
          if (inspected.state === 'valid') targetInfo = inspected.details;
          else {
            const alternate = await existingAlternate();
            target = alternate?.path || null;
            targetInfo = alternate?.info || null;
            if (!target)
              target =
                (
                  await Promise.all(
                    alternates.map(async (path) => ({ path, used: await exists(path, kind) })),
                  )
                ).find((entry) => !entry.used)?.path || null;
            if (!target)
              throw new RepositoryError(
                `${project}'s ${kind} folder has no safe location, so this ${kind} can't start. Fix the folder, then try again.`,
              );
          }
        } else {
          const alternate = await existingAlternate();
          if (alternate) {
            target = alternate.path;
            targetInfo = alternate.info;
          }
        }
        const hadTarget = await exists(target, kind);
        if (hadTarget) {
          const inside = relative(canonicalRoot, await realpath(target));
          if (!inside || inside.startsWith('..') || isAbsolute(inside) || !targetInfo)
            throw new RepositoryError(
              `${project}'s ${kind} folder has the wrong origin, so this ${kind} can't start. Fix the folder, then try again.`,
            );
        }
        let clone = null;
        let cloneInfo = null;
        if (!hadTarget) {
          if (repository) {
            const configured = await probe(repository, branch).catch(() => null);
            if (configured?.rootMatches && configured.identity === key) {
              clone = repository;
              cloneInfo = configured;
            }
          }
          if (!clone) {
            for (let i = 0; i < 20; i++) {
              const candidate = join(repoRoot, `${hash}${i ? `-${i}` : ''}`);
              if (await exists(candidate, kind)) {
                if (await fileExists(join(candidate, '.git', 'docket-chat-complete'))) {
                  const cached = await probe(candidate, branch).catch(() => null);
                  if (cached?.rootMatches && cached.identity === key) {
                    clone = candidate;
                    cloneInfo = cached;
                    break;
                  }
                }
                continue;
              }
              const url = key.startsWith('local:') ? turn.repository : `https://${key}.git`;
              const temporary = join(repoRoot, `.clone-${hash}-${randomUUID()}`);
              await onCloneStart?.(project);
              try {
                await longCommand(600_000, root, 'clone', '--no-checkout', '--', url, temporary);
                const created = await probe(temporary, branch);
                if (!created.rootMatches || created.identity !== key)
                  throw new Error('origin mismatch');
                await writeFile(join(temporary, '.git', 'docket-chat-complete'), '');
                await rename(temporary, candidate);
                cloneInfo = {
                  ...created,
                  common: (await realpath(join(candidate, '.git'))).toLowerCase(),
                };
              } catch {
                await rm(temporary, { recursive: true, force: true }).catch(() => {});
                throw new RepositoryError(
                  `Docket couldn't get ${project}'s code (${repoLabel}). Check that Git on this PC can open that repository, and that the name in Settings is right, then try again.`,
                );
              }
              clone = candidate;
              fetched.set(`${cloneInfo.common}|${branch}`, { at: now(), ok: true });
              break;
            }
          }
          if (!clone)
            throw new RepositoryError(
              `${project}'s repository origin could not be verified, so this ${kind} can't start. Correct its GitHub repository in Settings, then try again.`,
            );
          const registered = new Set(
            (await command(clone, 'worktree', 'list', '--porcelain'))
              .split(/\r?\n/)
              .filter((line) => line.startsWith('worktree '))
              .map((line) => resolve(line.slice('worktree '.length)).toLowerCase()),
          );
          const unavailable = async (path) => {
            const canonical = join(await realpath(dirname(path)), basename(path));
            const marker = incompleteMarker(path);
            const marked = await fileExists(marker);
            const folderExists = marked && (await exists(path, kind));
            if (marked && !folderExists) await rm(marker, { force: true }).catch(() => {});
            return (
              registered.has(resolve(path).toLowerCase()) ||
              registered.has(resolve(canonical).toLowerCase()) ||
              folderExists
            );
          };
          if (await unavailable(target)) {
            if (worker)
              throw new RepositoryError(
                `${project}'s worker folder for ${repoLabel} is missing or renamed. Restore it, or ${removeHint(target)}`,
              );
            movedNotice = target === primary && !(await fileExists(incompleteMarker(primary)));
            target = null;
            for (const candidate of alternates) {
              if (!(await exists(candidate, kind)) && !(await unavailable(candidate))) {
                target = candidate;
                break;
              }
            }
            if (!target)
              throw new RepositoryError(
                `${project}'s ${kind} folder has no safe location, so this ${kind} can't start. Fix the folder, then try again.`,
              );
          }
        }
        let warning = false;
        const fetchFrom = hadTarget ? target : clone;
        const fetchKey = `${hadTarget ? targetInfo.common : cloneInfo.common}|${branch}`;
        const lastFetch = fetched.get(fetchKey);
        if (
          !lastFetch ||
          turn.folder || // It must start at the latest main, or it checks old code.
          (!hadTarget && !lastFetch.ok) ||
          now() - lastFetch.at >= fetchIntervalMs
        ) {
          try {
            await longCommand(fetchTimeoutMs, fetchFrom, 'fetch', 'origin', branch);
            fetched.set(fetchKey, { at: now(), ok: true });
            if (hadTarget)
              targetInfo.branchHead = await command(
                target,
                'rev-parse',
                `refs/remotes/origin/${branch}`,
              );
          } catch {
            if (hadTarget) fetched.set(fetchKey, { at: now(), ok: false });
            else fetched.delete(fetchKey);
            if (worker || !hadTarget)
              throw new RepositoryError(
                `Docket couldn't get ${project}'s code (${repoLabel}). Check that Git on this PC can open that repository, and that its name and main branch in Settings are right, then try again.`,
              );
            warning = true;
          }
        } else if (!lastFetch.ok) {
          if (worker || !hadTarget)
            throw new RepositoryError(
              `Docket couldn't get ${project}'s code (${repoLabel}). Check that Git on this PC can open that repository, and that its name and main branch in Settings are right, then try again.`,
            );
          warning = true;
        }
        if (!hadTarget && turn.commit) {
          const { commit } = turn;
          const kept = `refs/docket/origin/${commit}`;
          const here = await command(clone, 'cat-file', '-e', `${commit}^{commit}`).then(
            () => true,
            () => false,
          );
          // Git doesn't ask origin for a commit that is already here, so that one has to be on a
          // branch of origin. One that origin gave keeps a ref, for the next worker that needs it.
          const refs = here ? '+refs/heads/*:refs/remotes/origin/*' : `${commit}:${kept}`;
          try {
            await longCommand(fetchTimeoutMs, clone, 'fetch', 'origin', refs);
            const places = ['refs/remotes/origin', 'refs/docket/origin'];
            const list = ['for-each-ref', '--count=1', '--contains', commit, ...places];
            if (!(await command(clone, ...list))) throw new Error('not on origin');
          } catch (error) {
            if (error.message === 'Git command timed out') throw error;
            const lacks = error.message === 'not on origin' || ORIGIN_LACKS.test(error.gitStderr);
            throw new RepositoryError((lacks ? missingCommit : unfetchedCommit)(commit, repoLabel));
          }
        }
        if (!hadTarget) {
          await writeFile(incompleteMarker(target), '');
          try {
            const start = turn.commit || `origin/${branch}`;
            await longCommand(300_000, clone, 'worktree', 'add', '--detach', target, start);
            const created = await inspectTarget(target, true);
            if (created.state !== 'valid') throw new Error('new worktree origin mismatch');
            targetInfo = created.details;
            await rm(incompleteMarker(target));
          } catch {
            if (!(await exists(target, kind)))
              await rm(incompleteMarker(target), { force: true }).catch(() => {});
            throw new RepositoryError(
              `${project}'s ${kind} folder${repoSuffix} could not be opened. Check its permissions and free space on this PC, and its main branch in Settings, then try again.`,
            );
          }
          // A requested worker (its own folder) stays at the commit that it began with.
        } else if (!turn.folder && !warning && targetInfo.branchHead !== targetInfo.head) {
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
            let mergeAttempted = false;
            try {
              await command(target, 'merge-base', '--is-ancestor', 'HEAD', `origin/${branch}`);
              mergeAttempted = true;
              await longCommand(
                mergeTimeoutMs,
                target,
                'merge',
                '--ff-only',
                '--no-overwrite-ignore',
                `origin/${branch}`,
              );
              targetInfo.head = targetInfo.branchHead;
            } catch {
              warning = true;
              if (mergeAttempted)
                targetInfo.head = await command(target, 'rev-parse', 'HEAD').catch(() => null);
            }
          }
          if (currentBranch || changed) {
            try {
              const ahead = await command(target, 'rev-list', '--count', `HEAD..origin/${branch}`);
              if (Number(ahead) > 0) warning = true;
            } catch {
              warning = true;
            }
          }
        }
        const sha = targetInfo?.head?.slice(0, 12);
        if (!sha)
          throw new RepositoryError(
            `${project}'s ${kind} folder${repoSuffix} could not be checked, so this ${kind} can't start. Fix the folder, then try again.`,
          );
        if (Date.now() > deadline)
          throw new RepositoryError(
            `${project}'s ${kind} code setup took too long${codeSuffix}. Check Git access on this PC, then try again.`,
          );
        const result = {
          cwd: target,
          created: !hadTarget,
          migrated: migrated || target !== primary,
          notice: (migrated || movedNotice) && !hadTarget,
          noticeKind: movedNotice ? 'moved' : migrated && !hadTarget ? 'wrong' : null,
          oldFolderName: (migrated || movedNotice) && !hadTarget ? name : null,
          newFolderName: movedNotice ? basename(target) : null,
          projectName: project,
          warning: warning
            ? `This chat is on commit ${sha} and may be behind ${project}'s main branch. Check its code before continuing.\n`
            : null,
        };
        return worker ? result.cwd : result;
      });
    locks.set(key, task);
    try {
      return await task;
    } catch (error) {
      if (error instanceof RepositoryError) throw error;
      throw new RepositoryError(
        `${project}'s ${kind} folder${repoSuffix} could not be prepared. Check its permissions and free space on this PC, then try again.`,
      );
    } finally {
      if (locks.get(key) === task) locks.delete(key);
    }
  };
}
