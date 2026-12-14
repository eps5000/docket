import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRunner } from '../lib/runner.mjs';
import { repositoryIdentity } from '../lib/worktree.mjs';

const exec = promisify(execFile);
const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');
const git = (cwd, ...args) => exec('git', args, { cwd, windowsHide: true });

test('repository identity accepts HTTPS and SSH spelling but rejects credentials and path escapes', () => {
  const expected = 'github.com/owner/project';
  for (const value of [
    'OWNER/Project',
    'https://GitHub.Com/Owner/Project.git',
    'git@GITHUB.com:Owner/Project.git',
    'ssh://git@github.com/Owner/Project',
  ])
    assert.equal(repositoryIdentity(value), expected);
  for (const value of [
    'https://person:secret@github.com/owner/project.git',
    'https://person@github.com/owner/project',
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

async function harness(t) {
  const home = await mkdtemp(join(tmpdir(), 'dkt-615-'));
  const docketRepo = await repository(home, 'docket');
  const gameRepo = await repository(home, 'gameflow');
  const events = join(home, 'events.jsonl');
  const turns = [];
  const output = [];
  const finishes = [];
  const seeds = [];
  const docket = {
    async wait() {
      return { turn: turns[0] || null };
    },
    async claim() {
      return turns.shift();
    },
    async settings() {
      return { settings: { fallback: [], on_usage_limit: 'next', custom_agents: [] } };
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
      env: { FAKE_AGENT_EVENTS: events, FAKE_AGENT_NAME: name },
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
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.ok((await h.agentEvents()).some((e) => e.event === 'resume'));
  await h.restart();
  h.turn('gameflow', 'advisor', 'advisor', {
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  h.turn('gameflow', 'advisor', 'advisor', {
    agent: 'backup',
    agent_session_id: 'fake-session',
    session_agent: 'fixture',
  });
  await h.runner.runOnce();
  assert.ok((await h.agentEvents()).some((e) => e.agent === 'backup' && e.event === 'new'));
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
  assert.match(h.output.join(''), /commit [0-9a-f]{12}.*may be behind/i);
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
