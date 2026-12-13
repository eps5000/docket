import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRunner } from '../lib/runner.mjs';

const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');

test('restart ignores session/load replay and sends the current owner words on every path', async (t) => {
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
      agent_session_id: null,
      session_agent: 'fixture',
    },
  ];
  let seed = null;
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
  const makeRunner = () =>
    createRunner({
      home: root,
      agents: [
        {
          name: 'fixture',
          command: process.execPath,
          args: [fixture],
          env: { FAKE_AGENT_EVENTS: eventsPath, FAKE_ACP_REPLAY_ON_LOAD: '1' },
        },
      ],
      docket,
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
  await runner.close();

  runner = makeRunner();
  assert.equal(await runner.runOnce(), true);
  await runner.close();

  seed = { brief_md: 'Stored earlier context', messages: [{ body: 'EARLIER MESSAGE' }] };
  runner = makeRunner();
  assert.equal(await runner.runOnce(), true);
  await runner.close();

  const prompts = (await readFile(eventsPath, 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((event) => event.event === 'prompt')
    .map((event) => event.prompt[0].text);
  assert.equal(prompts.length, 3);
  assert.match(prompts[0], /FIRST OWNER WORDS/);
  assert.match(prompts[1], /NEW OWNER WORDS AFTER RESTART/);
  assert.match(prompts[2], /Stored earlier context/);
  assert.match(prompts[2], /FRESH SESSION OWNER WORDS/);
  assert.match(prompts[2], /A ticket finished/);
  assert.ok(
    outputs
      .filter((item) => item.id === 'ct_resume')
      .every((item) => !item.text.includes('PREVIOUS REPLY REPLAYED')),
  );
  assert.equal(finishes.find((item) => item.id === 'ct_resume').cost_usd, 0.02);
});
