import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRunner } from '../lib/runner.mjs';
import { createWorktree, repositoryIdentity } from '../lib/worktree.mjs';

const exec = promisify(execFile);
const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');
const git = (cwd, ...args) => exec('git', args, { cwd, windowsHide: true });

test('repository identity accepts HTTPS and SSH spelling but rejects credentials and path escapes', () => {
  const expected = 'github.com/owner/project';
  for (const value of [
    'OWNER/Project',
    'https://GitHub.Com/Owner/Project.git',
    'https://person@GitHub.Com/Owner/Project.git',
    'git@GITHUB.com:Owner/Project.git',
    'ssh://git@github.com/Owner/Project',
  ])
    assert.equal(repositoryIdentity(value), expected);
  for (const value of [
    'https://person:secret@github.com/owner/project.git',
    'owner/..',
    'https://github.com/owner/../project',
  ])
    assert.equal(repositoryIdentity(value), null);
});

async function repository(home, name) {
  const bare = join(home, `${name}.git`);
  const checkout = join(home, name);
  await git(home, 'init', '--bare', '-b', 'main', bare);
  await git(home, 'clone', bare, checkout);
  await git(checkout, 'checkout', '-b', 'main');
  await writeFile(join(checkout, 'project.txt'), name);
  await git(checkout, 'add', 'project.txt');
  await git(
    checkout,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    name,
  );
  await git(checkout, 'push', '-u', 'origin', 'main');
  return { bare, checkout };
}

async function harness(t, overrides = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dkt-615-'));
  const docketRepo = await repository(home, 'docket');
  const gameRepo = await repository(home, 'gameflow');
  const events = join(home, 'events.jsonl');
  const turns = [];
  const output = [];
  const finishes = [];
  const seeds = [];
  let renewals = 0;
  const docket = {
    async wait() {
      return { turn: turns[0] || null };
    },
    async claim() {
      return turns.shift();
    },
    async settings() {
      return {
        settings: { fallback: overrides.fallback || [], on_usage_limit: 'next', custom_agents: [] },
      };
    },
    async seed(chatId) {
      seeds.push(chatId);
      return {
        brief_md: 'Docket seed marker',
        messages: [{ id: 'cm_history', body: 'Earlier chat fact' }],
      };
    },
    async session() {
      return { registered: true };
    },
    async output(_id, body) {
      output.push(body.text);
      return { ack: body.sequence };
    },
    async finish(_id, body) {
      finishes.push(body);
      return { state: body.outcome };
    },
    async heartbeat() {
      return { ok: true, project_agents: [] };
    },
    async renew() {
      renewals++;
      return { renewed: true };
    },
  };
  const options = {
    home: join(home, 'runner'),
    chatsFolder: join(home, 'chats'),
    repository: docketRepo.checkout,
    fetchIntervalMs: 0,
    agents: ['fixture', 'backup'].map((name) => ({
      name,
      command: process.execPath,
      args: [fixture],
      env: {
        FAKE_AGENT_EVENTS: events,
        FAKE_AGENT_NAME: name,
        ...(name === 'fixture' && overrides.limitPrimary
          ? {
              FAKE_ACP_MODE: 'limit',
              FAKE_ACP_LIMIT_FIXTURE: resolve(
                'tools/docket-chats/tests/fixtures/limits/claude.json',
              ),
            }
          : {}),
      },
    })),
    docket,
    bridge: {
      async open() {
        return {
          sessionId: 'mcp-fixture',
          mcpServer: { name: 'docket', command: process.execPath, args: ['fake-bridge'], env: [] },
          async close() {},
        };
      },
    },
    ...(overrides.worktree ? { worktree: overrides.worktree } : {}),
    ...(overrides.leaseRenewMs ? { leaseRenewMs: overrides.leaseRenewMs } : {}),
    ...(overrides.setupTimeoutMs ? { setupTimeoutMs: overrides.setupTimeoutMs } : {}),
  };
  let runner = createRunner(options);
  t.after(async () => {
    await runner.close();
    await rm(home, { recursive: true, force: true });
  });
  let count = 0;
  const turn = (project, scope = 'advisor', role = 'advisor', extra = {}) => {
    count++;
    const id = `ct_${count}`;
    const project_key = project === 'docket' ? 'DKT' : 'GF';
    const chat_id = scope === 'advisor' ? `ch_a_${project_key}` : `ch_e_${project_key}-1`;
    const item_id = scope === 'advisor' ? null : `${project_key}-1`;
    const value = {
      id,
      chat_id,
      project_key,
      scope,
      role,
      item_id,
      agent: 'fixture',
      access: 'full',
      trigger: [],
      repository: project === 'docket' ? docketRepo.bare : gameRepo.bare,
      main_branch: 'main',
      ...extra,
    };
    turns.push(value);
    return value;
  };
  const agentEvents = async () => {
    try {
      return (await readFile(events, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    } catch {
      return [];
    }
  };
  return {
    home,
    docketRepo,
    gameRepo,
    turns,
    output,
    finishes,
    seeds,
    get renewals() {
      return renewals;
    },
    turn,
    agentEvents,
    get runner() {
      return runner;
    },
    async restart() {
      await runner.close();
      runner = createRunner(options);
    },
  };
}

test('Advisor, planner and producer use each project repository across resume, restart and fallback', async (t) => {
  const h = await harness(t);
  for (const [project, scope, role] of [
    ['docket', 'advisor', 'advisor'],
    ['gameflow', 'advisor', 'advisor'],
    ['gameflow', 'epic', 'planner'],
    ['docket', 'epic', 'producer'],
  ]) {
    h.turn(project, scope, role);
    await h.runner.runOnce();
  }
  const starts = (await h.agentEvents()).filter((e) => e.event === 'initialize');
  assert.equal(starts.length, 4);
  for (const start of starts) {
    const expected = start.cwd.includes('GF') ? h.gameRepo.bare : h.docketRepo.bare;
    assert.equal((await git(start.cwd, 'remote', 'get-url', 'origin')).stdout.trim(), expected);
  }
  const latestPromptOrigin = async () => {
    const cwd = (await h.agentEvents()).filter((e) => e.event === 'prompt').at(-1).cwd;
    return (await git(cwd, 'remote', 'get-url', 'origin')).stdout.trim();
  };
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.ok((await h.agentEvents()).some((e) => e.event === 'resume'));
  assert.equal(await latestPromptOrigin(), h.gameRepo.bare);
  await h.restart();
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.equal(await latestPromptOrigin(), h.gameRepo.bare);
  h.turn('gameflow', 'advisor', 'advisor', {
    agent: 'backup',
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.ok((await h.agentEvents()).some((e) => e.agent === 'backup' && e.event === 'new'));
  assert.equal(await latestPromptOrigin(), h.gameRepo.bare);
  assert.equal(h.finishes.at(-1).outcome, 'ok');
});

test('usage limit switches agents within one turn and both prompts stay in the project repository', async (t) => {
  const h = await harness(t, { fallback: ['backup'], limitPrimary: true });
  h.turn('gameflow');
  await h.runner.runOnce();
  const prompts = (await h.agentEvents()).filter((e) => e.event === 'prompt');
  assert.deepEqual(
    prompts.map((e) => e.agent),
    ['fixture', 'backup'],
  );
  for (const prompt of prompts)
    assert.equal(
      (await git(prompt.cwd, 'remote', 'get-url', 'origin')).stdout.trim(),
      h.gameRepo.bare,
    );
  assert.equal(h.finishes.at(-1).outcome, 'ok');
});

test('missing repository and broken origin fail before an agent starts', async (t) => {
  const h = await harness(t);
  h.turn('gameflow', 'advisor', 'advisor', { repository: null });
  await h.runner.runOnce();
  assert.equal((await h.agentEvents()).length, 0);
  assert.match(h.output.join(''), /repository.*Settings/i);
  assert.equal(h.finishes.at(-1).outcome, 'failed');
  h.turn('gameflow', 'advisor', 'advisor', { repository: join(h.home, 'missing.git') });
  await h.runner.runOnce();
  assert.equal((await h.agentEvents()).length, 0);
  assert.equal(h.finishes.at(-1).outcome, 'failed');
  assert.match(h.output.join(''), /Git on this PC can open that repository/i);
  h.turn('gameflow', 'advisor', 'advisor', { main_branch: null });
  await h.runner.runOnce();
  assert.equal((await h.agentEvents()).length, 0);
  assert.match(h.output.join(''), /main branch.*Settings/i);
  h.turn('gameflow', 'advisor', 'advisor', {
    repository: 'https://person:secret@github.com/owner/project.git',
  });
  await h.runner.runOnce();
  assert.equal((await h.agentEvents()).length, 0);
  assert.ok(!h.output.join('').includes('secret'));
});

test('an older server without project repository fields asks for a Docket update', async (t) => {
  const h = await harness(t);
  h.turn('gameflow', 'advisor', 'advisor', { repository: undefined, main_branch: undefined });
  await h.runner.runOnce();
  assert.equal((await h.agentEvents()).length, 0);
  assert.match(h.output.join(''), /Docket needs updating/i);
});

test('a wrong old chat folder is preserved and a fresh seeded session starts in the right code', async (t) => {
  const h = await harness(t);
  const chats = join(h.home, 'chats');
  await mkdir(chats);
  const wrong = join(chats, 'GF-advisor');
  await git(h.docketRepo.checkout, 'worktree', 'add', '--detach', wrong, 'origin/main');
  await writeFile(join(wrong, 'agent-note.md'), 'old work');
  const turn = h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  const start = (await h.agentEvents()).find((e) => e.event === 'initialize');
  assert.ok(start && start.cwd !== wrong);
  assert.equal(
    (await git(start.cwd, 'remote', 'get-url', 'origin')).stdout.trim(),
    h.gameRepo.bare,
  );
  assert.equal(await readFile(join(wrong, 'agent-note.md'), 'utf8'), 'old work');
  assert.equal((await h.agentEvents()).filter((e) => e.event === 'resume').length, 0);
  assert.ok(h.seeds.includes(turn.chat_id));
  assert.match(h.output.join(''), /old folder had the wrong repository/i);
  assert.match(h.output.join(''), /GF-advisor.*chats folder/i);
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.equal((h.output.join('').match(/old folder had the wrong repository/gi) || []).length, 1);
  assert.equal((await h.agentEvents()).filter((e) => e.event === 'resume').length, 1);
});

test('a failed fetch of an existing correct folder runs the turn with a commit warning', async (t) => {
  const h = await harness(t);
  h.turn('gameflow');
  await h.runner.runOnce();
  await rename(h.gameRepo.bare, `${h.gameRepo.bare}.away`);
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.equal(h.finishes.at(-1).outcome, 'ok');
  assert.doesNotMatch(h.output.join(''), /commit [0-9a-f]{12}.*may be behind/i);
  assert.match(
    JSON.stringify(
      (await h.agentEvents()).filter((event) => event.event === 'prompt').at(-1).prompt,
    ),
    /commit [0-9a-f]{12}.*may be behind/i,
  );
});

test('runner heartbeat agent check starts in the private runner home', async (t) => {
  const h = await harness(t);
  await h.runner.heartbeatRunner();
  const starts = (await h.agentEvents()).filter((event) => event.event === 'initialize');
  assert.equal(starts.length, 2);
  assert.ok(starts.every((event) => event.cwd === join(h.home, 'runner')));
});

test('a plain child of another checkout cannot stand in for its own repository root', async (t) => {
  const h = await harness(t);
  const child = join(h.docketRepo.checkout, 'plain-child');
  await mkdir(child);
  const ensure = createWorktree({ repository: child, chatsFolder: join(h.home, 'separate-chats') });
  const folder = await ensure({
    project_key: 'DKT',
    project_name: 'Docket',
    scope: 'advisor',
    repository: h.docketRepo.bare,
    main_branch: 'main',
  });
  const parentCommon = (
    await git(h.docketRepo.checkout, 'rev-parse', '--git-common-dir')
  ).stdout.trim();
  const chatCommon = (await git(folder.cwd, 'rev-parse', '--git-common-dir')).stdout.trim();
  assert.notEqual(resolve(folder.cwd, chatCommon), resolve(h.docketRepo.checkout, parentCommon));
  assert.equal(
    resolve(folder.cwd).replaceAll('\\', '/').toLowerCase(),
    (await git(folder.cwd, 'rev-parse', '--show-toplevel')).stdout
      .trim()
      .replaceAll('\\', '/')
      .toLowerCase(),
  );
});

test('a plain chat folder inside a checkout cannot move the parent HEAD', async (t) => {
  const h = await harness(t);
  const chats = join(h.docketRepo.checkout, 'nested-chats');
  await mkdir(join(chats, 'GF-advisor'), { recursive: true });
  const parentHead = (await git(h.docketRepo.checkout, 'rev-parse', 'HEAD')).stdout.trim();
  const ensure = createWorktree({ repository: h.docketRepo.checkout, chatsFolder: chats });
  await assert.rejects(
    ensure({
      project_key: 'GF',
      project_name: 'Gameflow',
      scope: 'advisor',
      repository: h.gameRepo.bare,
      main_branch: 'main',
    }),
    /Git root could not be verified/,
  );
  assert.equal((await git(h.docketRepo.checkout, 'rev-parse', 'HEAD')).stdout.trim(), parentHead);
});

test('a damaged chat Git origin fails closed and stays in place for recovery', async (t) => {
  const h = await harness(t);
  const chats = join(h.home, 'damaged-chats');
  const ensure = createWorktree({ repository: h.docketRepo.checkout, chatsFolder: chats });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const original = await ensure(turn);
  await rename(join(original.cwd, '.git'), join(original.cwd, '.git.saved'));
  await assert.rejects(ensure(turn), /could not be verified|cannot be verified/i);
  await rename(join(original.cwd, '.git.saved'), join(original.cwd, '.git'));
  const recovered = await ensure(turn);
  assert.equal(recovered.cwd, original.cwd);
  assert.equal(recovered.notice, false);
});

test('an unreadable existing chat origin starts no agent process on that turn', async (t) => {
  const h = await harness(t, { fallback: ['backup'] });
  h.turn('gameflow');
  await h.runner.runOnce();
  const promptCount = (await h.agentEvents()).filter((event) => event.event === 'prompt').length;
  const folder = join(h.home, 'chats', 'GF-advisor');
  await rename(join(folder, '.git'), join(folder, '.git.saved'));
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.equal(h.finishes.at(-1).outcome, 'failed');
  assert.match(h.output.join(''), /origin could not be verified/i);
  assert.equal(
    (await h.agentEvents()).filter((event) => event.event === 'prompt').length,
    promptCount,
  );
});

test('a removed chat folder moves to one new path without forcing old registration', async (t) => {
  const h = await harness(t);
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: join(h.home, 'removed-chats'),
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const first = await ensure(turn);
  await rm(first.cwd, { recursive: true });
  const second = await ensure(turn);
  assert.notEqual(second.cwd, first.cwd);
  assert.equal(second.noticeKind, 'moved');
  assert.equal((await ensure(turn)).cwd, second.cwd);
  assert.equal(await readFile(join(second.cwd, 'project.txt'), 'utf8'), 'gameflow');
});

test('failed checkouts leave no vacant name used after 21 attempts and a runner restart', async (t) => {
  const h = await harness(t);
  const chatsFolder = join(h.home, 'failed-add-chats');
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const failing = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder,
    gitCommand: async (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add')
        throw new Error('Git removed the incomplete folder');
      return (await git(cwd, ...args)).stdout.trim();
    },
  });
  for (let i = 0; i < 21; i++)
    await assert.rejects(failing(turn), /chat folder could not be opened/i);
  const restarted = createWorktree({ repository: h.docketRepo.checkout, chatsFolder });
  const folder = await restarted(turn);
  assert.equal(folder.cwd, join(chatsFolder, 'GF-advisor'));
  assert.equal(await readFile(join(folder.cwd, 'project.txt'), 'utf8'), 'gameflow');
});

test('a crash marker without its folder does not consume the path', async (t) => {
  const h = await harness(t);
  const chatsFolder = join(h.home, 'orphan-marker-chats');
  const repoRoot = join(chatsFolder, '.repositories');
  await mkdir(repoRoot, { recursive: true });
  const target = join(chatsFolder, 'GF-advisor');
  const marker = join(
    repoRoot,
    `.creating-${createHash('sha256').update(resolve(target)).digest('hex')}`,
  );
  await writeFile(marker, '');
  const ensure = createWorktree({ repository: h.gameRepo.checkout, chatsFolder });
  const folder = await ensure({
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  });
  assert.equal(folder.cwd, target);
  await assert.rejects(readFile(marker));
});

test('a renamed agent worktree keeps its own commit and the chat starts elsewhere', async (t) => {
  const h = await harness(t);
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: join(h.home, 'renamed-chats'),
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const first = await ensure(turn);
  await writeFile(join(first.cwd, 'agent.md'), 'agent commit');
  await git(first.cwd, 'add', 'agent.md');
  await git(
    first.cwd,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'agent work',
  );
  const agentHead = (await git(first.cwd, 'rev-parse', 'HEAD')).stdout.trim();
  const gitdir = (await readFile(join(first.cwd, '.git'), 'utf8')).trim().slice('gitdir: '.length);
  const kept = `${first.cwd}-kept`;
  await rename(first.cwd, kept);
  const second = await ensure(turn);
  assert.notEqual(second.cwd, first.cwd);
  assert.equal(second.noticeKind, 'moved');
  assert.equal((await readFile(join(gitdir, 'HEAD'), 'utf8')).trim(), agentHead);
  await git(h.home, `--git-dir=${resolve(gitdir, '../..')}`, 'cat-file', '-e', agentHead);
  assert.equal((await ensure(turn)).cwd, second.cwd);
});

test('a chat folder without a Git index is not handed to the agent', async (t) => {
  const h = await harness(t);
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: join(h.home, 'no-index-chats'),
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const first = await ensure(turn);
  const index = (await git(first.cwd, 'rev-parse', '--git-path', 'index')).stdout.trim();
  await rm(resolve(first.cwd, index));
  const second = await ensure(turn);
  assert.notEqual(second.cwd, first.cwd);
  assert.equal(await readFile(join(second.cwd, 'project.txt'), 'utf8'), 'gameflow');
});

test('a non-detached symbolic-ref error never causes a merge', async (t) => {
  const h = await harness(t);
  let failSymbolic = false;
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: join(h.home, 'symbolic-chats'),
    fetchIntervalMs: 0,
    gitCommand: async (cwd, args) => {
      if (failSymbolic && args[0] === 'symbolic-ref')
        throw Object.assign(new Error('timed out'), { code: 128 });
      return (await git(cwd, ...args)).stdout.trim();
    },
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const first = await ensure(turn);
  const oldHead = (await git(first.cwd, 'rev-parse', 'HEAD')).stdout.trim();
  await writeFile(join(h.gameRepo.checkout, 'project.txt'), 'new');
  await git(h.gameRepo.checkout, 'add', 'project.txt');
  await git(
    h.gameRepo.checkout,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'new',
  );
  await git(h.gameRepo.checkout, 'push', 'origin', 'main');
  failSymbolic = true;
  assert.match((await ensure(turn)).warning, /may be behind/);
  assert.equal((await git(first.cwd, 'rev-parse', 'HEAD')).stdout.trim(), oldHead);
});

test('a clean chat folder keeps an ignored agent file when main begins tracking that path', async (t) => {
  const h = await harness(t);
  await writeFile(join(h.gameRepo.checkout, '.gitignore'), 'agent-secret.txt\n');
  await git(h.gameRepo.checkout, 'add', '.gitignore');
  await git(
    h.gameRepo.checkout,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'ignore',
  );
  await git(h.gameRepo.checkout, 'push', 'origin', 'main');
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: join(h.home, 'ignored-chats'),
    fetchIntervalMs: 0,
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const first = await ensure(turn);
  await writeFile(join(first.cwd, 'agent-secret.txt'), 'agent work');
  await writeFile(join(h.gameRepo.checkout, 'agent-secret.txt'), 'main work');
  await git(h.gameRepo.checkout, 'add', '-f', 'agent-secret.txt');
  await git(
    h.gameRepo.checkout,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'track',
  );
  await git(h.gameRepo.checkout, 'push', 'origin', 'main');
  assert.match((await ensure(turn)).warning, /may be behind/);
  assert.equal(await readFile(join(first.cwd, 'agent-secret.txt'), 'utf8'), 'agent work');
});

test('an interrupted clone remains untrusted; the next attempt uses a completed clone', async (t) => {
  const h = await harness(t);
  const chats = join(h.home, 'clone-chats');
  let interrupt = true;
  let cloneTimeout = 0;
  const gitCommand = async (cwd, args, timeout) => {
    if (args[0] === 'clone') {
      cloneTimeout = timeout;
      if (interrupt) {
        interrupt = false;
        await git(cwd, ...args);
        throw new Error('interrupted after the origin was written');
      }
    }
    return (await git(cwd, ...args)).stdout.trim();
  };
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: chats,
    gitCommand,
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  await assert.rejects(ensure(turn), /couldn't get|could not be cloned/i);
  assert.ok(cloneTimeout >= 300_000);
  const folder = await ensure(turn);
  assert.equal(
    (await git(folder.cwd, 'remote', 'get-url', 'origin')).stdout.trim(),
    h.gameRepo.bare,
  );
  assert.equal(await readFile(join(folder.cwd, 'project.txt'), 'utf8'), 'gameflow');
});

test('an interrupted worktree checkout is left alone and never handed to an agent', async (t) => {
  const h = await harness(t);
  const chats = join(h.home, 'checkout-chats');
  let interrupt = true;
  let checkoutTimeout = 0;
  const gitCommand = async (cwd, args, timeout) => {
    if (args[0] === 'worktree' && args[1] === 'add') {
      checkoutTimeout = timeout;
      if (interrupt) {
        interrupt = false;
        await git(cwd, 'worktree', 'add', '--no-checkout', '--detach', args.at(-2), args.at(-1));
        throw new Error('interrupted before checkout completed');
      }
    }
    return (await git(cwd, ...args)).stdout.trim();
  };
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: chats,
    gitCommand,
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  await assert.rejects(ensure(turn), /could not be opened/i);
  assert.ok(checkoutTimeout >= 180_000);
  const partial = join(chats, 'GF-advisor');
  await assert.rejects(readFile(join(partial, 'project.txt')));
  const folder = await ensure(turn);
  assert.notEqual(folder.cwd, partial);
  assert.equal(await readFile(join(folder.cwd, 'project.txt'), 'utf8'), 'gameflow');
});

test('lease renewal and a first-clone notice begin before the agent starts', async (t) => {
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  const h = await harness(t, {
    leaseRenewMs: 10,
    worktree: async (_turn, { onCloneStart } = {}) => {
      assert.ok(onCloneStart);
      await onCloneStart('Gameflow');
      await gate;
      return { cwd: process.cwd() };
    },
  });
  h.turn('gameflow');
  const running = h.runner.runOnce();
  await new Promise((done) => setTimeout(done, 80));
  assert.ok(h.renewals > 0);
  assert.match(h.output.join(''), /Getting Gameflow's code for the first time/i);
  release();
  await running;
});

test('projects sharing a repository fetch their own main branch', async (t) => {
  const h = await harness(t);
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: join(h.home, 'branch-chats'),
  });
  const turn = {
    project_key: 'DKT',
    project_name: 'Docket',
    scope: 'advisor',
    repository: h.docketRepo.bare,
    main_branch: 'main',
  };
  await ensure(turn);
  await git(h.docketRepo.checkout, 'checkout', '-b', 'release');
  await writeFile(join(h.docketRepo.checkout, 'project.txt'), 'release');
  await git(h.docketRepo.checkout, 'add', 'project.txt');
  await git(
    h.docketRepo.checkout,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'release',
  );
  await git(h.docketRepo.checkout, 'push', 'origin', 'release');
  const folder = await ensure({
    ...turn,
    project_key: 'D2',
    scope: 'epic',
    item_id: 'D2-1',
    main_branch: 'release',
  });
  assert.equal(await readFile(join(folder.cwd, 'project.txt'), 'utf8'), 'release');
});

test('a failed fetch is retried after the cache interval, not on every turn', async (t) => {
  const h = await harness(t);
  let clock = 0;
  let fetches = 0;
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder: join(h.home, 'throttle-chats'),
    now: () => clock,
    gitCommand: async (cwd, args) => {
      if (args[0] === 'fetch') fetches++;
      return (await git(cwd, ...args)).stdout.trim();
    },
  });
  const turn = {
    project_key: 'DKT',
    project_name: 'Docket',
    scope: 'advisor',
    repository: h.docketRepo.bare,
    main_branch: 'main',
  };
  await ensure(turn);
  await rename(h.docketRepo.bare, `${h.docketRepo.bare}.away`);
  clock = 120_001;
  assert.match((await ensure(turn)).warning, /may be behind/);
  assert.match((await ensure(turn)).warning, /may be behind/);
  assert.equal(fetches, 2);
});

test('linked parents use real Git roots while a linked chat folder itself is refused', async (t) => {
  const h = await harness(t);
  const linked = join(h.home, 'linked-home');
  await symlink(h.home, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const linkedCheckout = join(h.home, 'linked-checkout');
  await symlink(
    h.gameRepo.checkout,
    linkedCheckout,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const chatsFolder = join(linked, 'linked-chats');
  const ensure = createWorktree({ repository: linkedCheckout, chatsFolder });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const first = await ensure(turn);
  assert.equal(await readFile(join(first.cwd, 'project.txt'), 'utf8'), 'gameflow');
  assert.equal((await ensure(turn)).cwd, first.cwd);
  const linkedChat = join(chatsFolder, 'GF-2');
  await symlink(first.cwd, linkedChat, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(ensure({ ...turn, scope: 'epic', item_id: 'GF-2' }), /unsafe|symlink/i);
});

test('an interrupted checkout before .git exists uses a new folder on the next turn', async (t) => {
  const h = await harness(t);
  const chatsFolder = join(h.home, 'early-interruption-chats');
  let interrupt = true;
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder,
    gitCommand: async (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add' && interrupt) {
        interrupt = false;
        await mkdir(args.at(-2));
        throw new Error('interrupted before .git');
      }
      return (await git(cwd, ...args)).stdout.trim();
    },
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  await assert.rejects(ensure(turn), /could not be opened/i);
  const partial = join(chatsFolder, 'GF-advisor');
  const second = await ensure(turn);
  assert.notEqual(second.cwd, partial);
  assert.equal(await readFile(join(second.cwd, 'project.txt'), 'utf8'), 'gameflow');
});

test('a cached no-fetch turn verifies origin in at most six Git processes', async (t) => {
  const h = await harness(t);
  const calls = [];
  const ensure = createWorktree({
    repository: h.gameRepo.checkout,
    chatsFolder: join(h.home, 'counted-chats'),
    gitCommand: async (cwd, args) => {
      calls.push(args);
      return (await git(cwd, ...args)).stdout.trim();
    },
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  await ensure(turn);
  calls.length = 0;
  await ensure(turn);
  assert.ok(
    calls.some((args) => args[0] === 'remote' && args[1] === 'get-url' && args[2] === 'origin'),
  );
  assert.ok(calls.length <= 6, `cached turn used ${calls.length} Git processes`);
  t.diagnostic(`cached no-fetch turn used ${calls.length} Git processes`);
});

test('a first fetch failure can retry as soon as access is restored', async (t) => {
  const h = await harness(t);
  const ensure = createWorktree({
    repository: h.gameRepo.checkout,
    chatsFolder: join(h.home, 'retry-first-chats'),
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  await rename(h.gameRepo.bare, `${h.gameRepo.bare}.away`);
  await assert.rejects(ensure(turn), /couldn't get Gameflow's code/i);
  await rename(`${h.gameRepo.bare}.away`, h.gameRepo.bare);
  const folder = await ensure(turn);
  assert.equal(await readFile(join(folder.cwd, 'project.txt'), 'utf8'), 'gameflow');
});

test('a background post-merge child cannot hold the chat past the Git limit', async (t) => {
  const h = await harness(t);
  const chatsFolder = join(h.home, 'hook-chats');
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const first = await createWorktree({ repository: h.docketRepo.checkout, chatsFolder })(turn);
  await writeFile(join(h.gameRepo.checkout, 'project.txt'), 'new main');
  await git(h.gameRepo.checkout, 'add', 'project.txt');
  await git(
    h.gameRepo.checkout,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'new main',
  );
  await git(h.gameRepo.checkout, 'push', 'origin', 'main');
  const common = (await git(first.cwd, 'rev-parse', '--git-common-dir')).stdout.trim();
  const hook = join(resolve(first.cwd, common), 'hooks', 'post-merge');
  await writeFile(hook, '#!/bin/sh\nsleep 4 &\n');
  await chmod(hook, 0o755);
  const ensure = createWorktree({
    repository: h.docketRepo.checkout,
    chatsFolder,
    gitTimeoutMs: 300,
    mergeTimeoutMs: 300,
    setupTimeoutMs: 5_000,
  });
  const started = performance.now();
  const folder = await ensure(turn);
  const elapsed = performance.now() - started;
  assert.equal(folder.cwd, first.cwd);
  assert.match(folder.warning, /may be behind/);
  const actualHead = (await git(first.cwd, 'rev-parse', '--short=12', 'HEAD')).stdout.trim();
  assert.ok(folder.warning.includes(actualHead));
  assert.ok(elapsed < 3_000, `Git hook held the turn for ${elapsed.toFixed(0)} ms`);
});

test('a moved or deleted old folder is named once and starts a fresh seeded session', async (t) => {
  const h = await harness(t);
  h.turn('gameflow');
  await h.runner.runOnce();
  await h.restart();
  await rm(join(h.home, 'chats', 'GF-advisor'), { recursive: true });
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  const second = (await h.agentEvents()).filter((event) => event.event === 'prompt').at(-1);
  assert.match(second.cwd, /GF-advisor-/);
  assert.equal((await h.agentEvents()).filter((event) => event.event === 'resume').length, 0);
  assert.equal(h.seeds.length, 2);
  assert.match(h.output.join(''), /GF-advisor.*moved or deleted.*GF-advisor-.*chats folder/i);
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.equal((h.output.join('').match(/moved or deleted/gi) || []).length, 1);
  assert.equal(
    (await h.agentEvents()).filter((event) => event.event === 'prompt').at(-1).cwd,
    second.cwd,
  );
});

test('a recreated chat folder at the same path starts from seed instead of resuming', async (t) => {
  const h = await harness(t);
  h.turn('gameflow');
  await h.runner.runOnce();
  const folder = join(h.home, 'chats', 'GF-advisor');
  const common = (await git(folder, 'rev-parse', '--git-common-dir')).stdout.trim();
  await h.restart();
  await git(resolve(folder, common, '..'), 'worktree', 'remove', folder);
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.equal((await h.agentEvents()).filter((event) => event.event === 'resume').length, 0);
  assert.equal(h.seeds.length, 2);
  assert.equal(
    (await h.agentEvents()).filter((event) => event.event === 'prompt').at(-1).cwd,
    folder,
  );
});

test('setup cap stops lease renewal and refuses to start an agent', async (t) => {
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  const h = await harness(t, {
    leaseRenewMs: 10,
    setupTimeoutMs: 40,
    worktree: async () => {
      await gate;
      return { cwd: process.cwd() };
    },
  });
  h.turn('gameflow');
  const running = h.runner.runOnce();
  await new Promise((done) => setTimeout(done, 100));
  const count = h.renewals;
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(h.renewals, count);
  release();
  await running;
  assert.equal((await h.agentEvents()).length, 0);
  assert.equal(h.finishes.at(-1).outcome, 'failed');
  assert.match(h.output.join(''), /setup took too long/i);
});

test('startup removes only day-old generated clone folders', async (t) => {
  const h = await harness(t);
  const chatsFolder = join(h.home, 'stale-clone-chats');
  const repoRoot = join(chatsFolder, '.repositories');
  await mkdir(repoRoot, { recursive: true });
  const uuid = '12345678-1234-1234-1234-123456789abc';
  const old = join(repoRoot, `.clone-123456789abc-${uuid}`);
  const young = join(repoRoot, `.clone-123456789abd-${uuid}`);
  const unrelated = join(repoRoot, '.clone-not-generated');
  for (const path of [old, young, unrelated]) {
    await mkdir(path);
    await writeFile(join(path, 'keep.txt'), 'file');
  }
  const aged = new Date(Date.now() - 2 * 86_400_000);
  await utimes(old, aged, aged);
  await utimes(unrelated, aged, aged);
  const ensure = createWorktree({ repository: h.gameRepo.checkout, chatsFolder });
  await ensure({
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  });
  await assert.rejects(readFile(join(old, 'keep.txt')));
  assert.equal(await readFile(join(young, 'keep.txt'), 'utf8'), 'file');
  assert.equal(await readFile(join(unrelated, 'keep.txt'), 'utf8'), 'file');
});

test('existing-folder fetch and merge have room for a large update', async (t) => {
  const h = await harness(t);
  const calls = [];
  const ensure = createWorktree({
    repository: h.gameRepo.checkout,
    chatsFolder: join(h.home, 'large-update-chats'),
    fetchIntervalMs: 0,
    gitCommand: async (cwd, args, timeout) => {
      calls.push({ args, timeout });
      return (await git(cwd, ...args)).stdout.trim();
    },
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  await ensure(turn);
  await writeFile(join(h.gameRepo.checkout, 'project.txt'), 'advanced');
  await git(h.gameRepo.checkout, 'add', 'project.txt');
  await git(
    h.gameRepo.checkout,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'advanced',
  );
  await git(h.gameRepo.checkout, 'push', 'origin', 'main');
  calls.length = 0;
  await ensure(turn);
  assert.equal(calls.find((call) => call.args[0] === 'fetch')?.timeout, 60_000);
  assert.equal(calls.find((call) => call.args[0] === 'merge')?.timeout, 120_000);
});

test('failed ahead check tells the agent its commit may be behind', async (t) => {
  const h = await harness(t);
  let failAhead = false;
  const ensure = createWorktree({
    repository: h.gameRepo.checkout,
    chatsFolder: join(h.home, 'ahead-error-chats'),
    fetchIntervalMs: 0,
    gitCommand: async (cwd, args) => {
      if (failAhead && args[0] === 'rev-list') throw new Error('rev-list failed');
      return (await git(cwd, ...args)).stdout.trim();
    },
  });
  const turn = {
    project_key: 'GF',
    project_name: 'Gameflow',
    scope: 'advisor',
    repository: h.gameRepo.bare,
    main_branch: 'main',
  };
  const first = await ensure(turn);
  await git(first.cwd, 'switch', '-c', 'agent-branch');
  await writeFile(join(h.gameRepo.checkout, 'project.txt'), 'advanced');
  await git(h.gameRepo.checkout, 'add', 'project.txt');
  await git(
    h.gameRepo.checkout,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'advanced',
  );
  await git(h.gameRepo.checkout, 'push', 'origin', 'main');
  failAhead = true;
  assert.match((await ensure(turn)).warning, /commit [0-9a-f]{12}.*may be behind/);
});
