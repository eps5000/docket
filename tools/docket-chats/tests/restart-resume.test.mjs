import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRunner } from '../lib/runner.mjs';

const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');

test('idle close and restart resume without replay; no-resume agent starts from seed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-restart-resume-'));
  const eventsPath = join(root, 'events.jsonl');
  const outputs = [];
  const finishes = [];
  const turns = [
    {
      id: 'ct_first',
      chat_id: 'chat_1',
      project_key: 'DKT',
      scope: 'advisor',
      agent: 'fixture',
      access: 'full',
      trigger: [{ type: 'owner_message', message_id: 'cm_first' }],
      owner_messages: [{ id: 'cm_first', body: 'FIRST OWNER WORDS' }],
    },
    {
      id: 'ct_idle',
      chat_id: 'chat_1',
      project_key: 'DKT',
      scope: 'advisor',
      agent: 'fixture',
      access: 'full',
      trigger: [{ type: 'owner_message', message_id: 'cm_idle' }],
      owner_messages: [{ id: 'cm_idle', body: 'NEW OWNER WORDS AFTER IDLE' }],
      agent_session_id: 'fake-session',
      session_agent: 'fixture',
    },
    {
      id: 'ct_resume',
      chat_id: 'chat_1',
      project_key: 'DKT',
      scope: 'advisor',
      agent: 'fixture',
      access: 'full',
      trigger: [{ type: 'owner_message', message_id: 'cm_resume' }],
      owner_messages: [{ id: 'cm_resume', body: 'NEW OWNER WORDS AFTER RESTART' }],
      agent_session_id: 'fake-session',
      session_agent: 'fixture',
    },
    {
      id: 'ct_fresh',
      chat_id: 'chat_1',
      project_key: 'DKT',
      scope: 'advisor',
      agent: 'fixture',
      access: 'full',
      trigger: [
        { type: 'owner_message', message_id: 'cm_fresh' },
        { type: 'wake', events: [{ summary: 'A ticket finished' }] },
      ],
      owner_messages: [{ id: 'cm_fresh', body: 'FRESH SESSION OWNER WORDS' }],
      agent_session_id: 'fake-session',
      session_agent: 'fixture',
    },
  ];
  let seed = null;
  const clock = {
    time: 0,
    now() {
      return this.time;
    },
    async sleep(ms) {
      this.time += ms;
    },
  };
  const docket = {
    async wait() {
      return { turn: turns.shift() || null };
    },
    async claim(id) {
      const turn = allTurns.find((candidate) => candidate.id === id);
      return { ...turn, output_sequence: 0 };
    },
    async settings() {
      return { settings: { fallback: [], custom_agents: [] } };
    },
    async seed() {
      return seed;
    },
    async session() {
      return { registered: true };
    },
    async output(id, body) {
      outputs.push({ id, ...body });
      return { ack: body.sequence };
    },
    async finish(id, body) {
      finishes.push({ id, ...body });
    },
  };
  const allTurns = [...turns];
  const makeRunner = (noResume = false) =>
    createRunner({
      home: root,
      agents: [
        {
          name: 'fixture',
          command: process.execPath,
          args: [fixture],
          env: {
            FAKE_AGENT_EVENTS: eventsPath,
            FAKE_ACP_REPLAY_ON_LOAD: '1',
            FAKE_ACP_LATE_REPLAY_ON_LOAD: '1',
            ...(noResume && {
              FAKE_ACP_NO_RESUME: '1',
              FAKE_ACP_CONTINUOUS_LOAD_REPLAY: '1',
            }),
            FAKE_ACP_COST_FILE: join(root, 'cumulative-cost'),
          },
        },
      ],
      docket,
      clock,
      worktree: async () => root,
      bridge: {
        async open() {
          return {
            sessionId: 'mcp-fixture',
            mcpServer: {
              name: 'docket',
              command: process.execPath,
              args: ['fake-bridge'],
              env: [],
            },
            async close() {},
          };
        },
      },
    });
  t.after(() => rm(root, { recursive: true, force: true }));

  let runner = makeRunner();
  assert.equal(await runner.runOnce(), true);
  clock.time += 900_001;
  await runner.closeIdle();
  assert.equal(runner.activeAgents(), 0);
  assert.equal(await runner.runOnce(), true);
  await runner.close();

  runner = makeRunner();
  assert.equal(await runner.runOnce(), true);
  await runner.close();

  seed = {
    brief_md: 'Stored earlier context',
    messages: [
      { id: 'cm_old', body: 'EARLIER MESSAGE' },
      { id: 'cm_fresh', body: 'FRESH SESSION OWNER WORDS' },
    ],
  };
  runner = makeRunner(true);
  assert.equal(await runner.runOnce(), true);
  await runner.close();

  const events = (await readFile(eventsPath, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter((event) => event.event === 'load').length, 0);
  assert.equal(events.filter((event) => event.event === 'resume').length, 2);
  assert.equal(events.filter((event) => event.event === 'new').length, 2);
  const prompts = events
    .filter((event) => event.event === 'prompt')
    .map((event) => event.prompt[0].text);
  assert.equal(prompts.length, 4);
  assert.match(prompts[0], /FIRST OWNER WORDS/);
  assert.match(prompts[1], /NEW OWNER WORDS AFTER IDLE/);
  assert.match(prompts[2], /NEW OWNER WORDS AFTER RESTART/);
  assert.match(prompts[3], /Stored earlier context/);
  assert.match(prompts[3], /FRESH SESSION OWNER WORDS/);
  assert.equal(prompts[3].split('FRESH SESSION OWNER WORDS').length - 1, 1);
  assert.match(prompts[3], /A ticket finished/);
  for (const id of ['ct_idle', 'ct_resume'])
    assert.deepEqual(
      outputs
        .filter((item) => item.id === id)
        .map((item) => item.text)
        .filter((text) => text.includes('REPLAYED')),
      [],
    );
  for (const id of ['ct_idle', 'ct_resume'])
    assert.match(
      outputs
        .filter((item) => item.id === id)
        .map((item) => item.text)
        .join(''),
      /Hello [\s\S]*world/,
    );
  for (const id of ['ct_idle', 'ct_resume'])
    assert.ok(Math.abs(finishes.find((item) => item.id === id).cost_usd - 0.02) < 1e-9);
});
