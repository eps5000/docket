import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createRunner } from '../lib/runner.mjs';
import { validateConfig } from '../lib/config.mjs';
import { startAgent, plainUpdate } from '../lib/acp-client.mjs';

const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');
async function harness(
  t,
  mode = 'ok',
  gate = null,
  access = 'full',
  permissions = [],
  secondAccess = access,
  fallbackOptions = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'docket-chats-test-'));
  const events = join(root, 'agent-events.jsonl');
  const posts = [];
  const heartbeatReports = [];
  const turns = [
    {
      id: 'ct_1',
      chat_id: 'chat_1',
      project_key: 'DKT',
      scope: 'advisor',
      access,
      agent: fallbackOptions.primary || 'fixture',
      model: 'test',
      trigger: { text: 'private owner message' },
    },
    {
      id: 'ct_2',
      chat_id: 'chat_1',
      project_key: 'DKT',
      scope: 'advisor',
      access: secondAccess,
      agent: fallbackOptions.primary || 'fixture',
      model: 'test',
      trigger: { text: 'second message' },
      agent_session_id: 'fake-session',
      session_agent: fallbackOptions.primary || 'fixture',
    },
  ];
  const claimedAccess = new Map();
  let omitClaimAccess = false;
  let failOutputOnce = false;
  let failClaimOnce = false;
  const claimKeys = [];
  let rejectOutputOnce = false;
  const outputSeen = new Map();
  const outputSequence = new Map();
  let waiting = null;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers['x-docket-host-capability'], 'fake-host-capability');
    const path = req.url;
    let text = '';
    if (req.method === 'POST') for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : null;
    const reply = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (path === '/agent/chats/turns/wait') {
      const turn =
        waiting && clock.now() >= Date.parse(waiting.reset_at)
          ? waiting.turn
          : waiting
            ? null
            : turns.shift() || null;
      if (turn && waiting) waiting = null;
      if (turn) claimedAccess.set(turn.id, turn.access);
      return reply(200, { turn });
    }
    if (path.endsWith('/claim')) {
      assert.ok(body.idempotency_key);
      claimKeys.push(body.idempotency_key);
      if (failClaimOnce) {
        failClaimOnce = false;
        return reply(503, { code: 'unavailable' });
      }
      const turnId = /\/turns\/(ct_[^/]+)\/claim$/.exec(path)?.[1];
      const access = omitClaimAccess ? undefined : claimedAccess.get(turnId);
      omitClaimAccess = false;
      return reply(200, {
        ...body,
        access,
        output_sequence: outputSequence.get(turnId) || 0,
        lease_token: 'a'.repeat(64),
        lease_until: Date.now() + 60_000,
      });
    }
    if (/\/attachments\/ca_[^/]+\/content$/.test(path)) {
      assert.equal(req.headers['x-docket-turn-lease'], 'a'.repeat(64));
      const id = /\/attachments\/(ca_[^/]+)\/content$/.exec(path)?.[1];
      const bytes = fallbackOptions.files?.[id];
      if (!bytes) return reply(404, { code: 'not_found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(bytes);
      return;
    }
    if (/\/attachments\/ca_[^/]+\/text$/.test(path)) {
      assert.equal(req.headers['x-docket-turn-lease'], 'a'.repeat(64));
      const id = /\/attachments\/(ca_[^/]+)\/text$/.exec(path)?.[1];
      return reply(
        200,
        fallbackOptions.pdfText?.[id] ?? { text: null, reason: 'the PDF has no readable text' },
      );
    }
    if (path.endsWith('/output')) {
      assert.equal(req.headers['x-docket-turn-lease'], 'a'.repeat(64));
      if (rejectOutputOnce) {
        rejectOutputOnce = false;
        return reply(400, { code: 'rejected' });
      }
      const key = `${path}:${body.sequence}`;
      if (!outputSeen.has(key)) {
        posts.push({ path, body, at: clock.now() });
        outputSeen.set(key, body);
        outputSequence.set(/\/turns\/(ct_[^/]+)\/output$/.exec(path)?.[1], body.sequence);
      } else assert.deepEqual(body, outputSeen.get(key));
      if (failOutputOnce) {
        failOutputOnce = false;
        return reply(503, { code: 'unavailable' });
      }
      return reply(200, { ack: body.sequence });
    }
    if (path.endsWith('/finish')) {
      assert.equal(req.headers['x-docket-turn-lease'], 'a'.repeat(64));
      assert.ok(body.idempotency_key);
      posts.push({ path, body, at: clock.now() });
      if (body.outcome === 'usage_limit') {
        waiting = {
          turn: {
            ...fallbackOptions.waitingTurn,
            id: 'ct_1',
            chat_id: 'chat_1',
            project_key: 'DKT',
            scope: 'advisor',
            access,
            agent: fallbackOptions.primary || 'fixture',
            trigger: { text: 'private owner message' },
          },
          reset_at: body.reset_at,
        };
      }
      return reply(200, { state: body.outcome === 'usage_limit' ? 'waiting' : body.outcome });
    }
    if (path.endsWith('/session')) {
      assert.equal(req.headers['x-docket-turn-lease'], 'a'.repeat(64));
      posts.push({ path, body, at: clock.now() });
      return reply(200, { registered: true });
    }
    if (path.endsWith('/seed')) {
      posts.push({ seed: path });
      if (fallbackOptions.seed) return reply(200, fallbackOptions.seed);
      return reply(404, { code: 'not_found' });
    }
    if (path === '/agent/chats/projects/DKT/settings')
      return reply(200, {
        settings: {
          agent: fallbackOptions.primary || 'fixture',
          fallback: fallbackOptions.fallback || [],
          on_usage_limit: fallbackOptions.onUsageLimit || 'next',
          custom_agents: fallbackOptions.settingsCustomAgents || [],
        },
      });
    if (path === '/agent/chats/runner-heartbeat') {
      heartbeatReports.push(body);
      return reply(200, { ok: true, project_agents: fallbackOptions.projectAgents || [] });
    }
    return reply(404, { code: 'not_found' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const clock = {
    time: 0,
    now() {
      return this.time;
    },
    async sleep(ms) {
      this.time += ms;
    },
  };
  const runner = createRunner({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    hostCapability: 'fake-host-capability',
    chatsFolder: root,
    home: root,
    repository: resolve('.'),
    agents: fallbackOptions.agentModes
      ? Object.entries(fallbackOptions.agentModes).map(([name, choice]) => ({
          name,
          command: process.execPath,
          args: [fixture],
          env: {
            FAKE_AGENT_EVENTS: events,
            FAKE_AGENT_NAME: name,
            FAKE_ACP_MODE: choice.mode,
            ...(choice.agentInfoName && { FAKE_ACP_AGENT_INFO_NAME: choice.agentInfoName }),
            ...(choice.promptCapabilities?.image && { FAKE_ACP_IMAGE: '1' }),
            ...(choice.promptCapabilities?.embeddedContext && {
              FAKE_ACP_EMBEDDED_CONTEXT: '1',
            }),
            ...(choice.fixture && {
              FAKE_ACP_LIMIT_FIXTURE: resolve(
                `tools/docket-chats/tests/fixtures/limits/${choice.fixture}.json`,
              ),
            }),
            ...(choice.once && { FAKE_ACP_LIMIT_ONCE_FILE: join(root, `${name}-limited`) }),
          },
        }))
      : [
          {
            name: fallbackOptions.runnerAgentName || 'fixture',
            ...(fallbackOptions.sign_in && { sign_in: fallbackOptions.sign_in }),
            command: process.execPath,
            args: [fixture],
            env: {
              FAKE_AGENT_EVENTS: events,
              FAKE_ACP_MODE: mode,
              ...(fallbackOptions.agentInfoName && {
                FAKE_ACP_AGENT_INFO_NAME: fallbackOptions.agentInfoName,
              }),
              ...(fallbackOptions.promptCapabilities?.image && { FAKE_ACP_IMAGE: '1' }),
              ...(fallbackOptions.promptCapabilities?.embeddedContext && {
                FAKE_ACP_EMBEDDED_CONTEXT: '1',
              }),
              ...(gate && { FAKE_ACP_GATE: gate }),
              ...(permissions.length && {
                FAKE_ACP_PERMISSIONS: JSON.stringify(
                  permissions.map((kind) => ({ kind, path: join(root, 'file.txt') })),
                ),
              }),
            },
          },
        ],
    bridge: {
      async open() {
        return {
          sessionId: 'mcp-fixture',
          mcpServer: { name: 'docket', command: process.execPath, args: ['fake-bridge'], env: [] },
          async heartbeat() {},
          async close() {},
        };
      },
    },
    worktree: async () => root,
    clock,
    log: (message) => posts.push({ log: message }),
  });
  t.after(async () => {
    await runner.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    runner,
    posts,
    heartbeatReports,
    claimKeys,
    events,
    clock,
    turns,
    failNextOutput() {
      failOutputOnce = true;
    },
    failNextClaim() {
      failClaimOnce = true;
    },
    omitNextClaimAccess() {
      omitClaimAccess = true;
    },
    rejectNextOutput() {
      rejectOutputOnce = true;
    },
  };
}

test('runner applies full and read ACP permission policies and read-only mode', async (t) => {
  for (const access of ['full', 'read']) {
    await t.test(access, async (sub) => {
      const h = await harness(sub, 'ok', null, access, ['read', 'edit', 'execute']);
      await h.runner.runOnce();
      const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
      const grants = events
        .filter((event) => event.event === 'permission')
        .map(({ kind, outcome }) => [kind, outcome.optionId]);
      assert.deepEqual(
        grants,
        access === 'full'
          ? [
              ['read', 'allow'],
              ['edit', 'allow'],
              ['execute', 'allow'],
            ]
          : [
              ['read', 'allow'],
              ['edit', 'reject'],
              ['execute', 'reject'],
            ],
      );
      assert.equal(
        events.some((event) => event.event === 'mode' && event.modeId === 'read-only'),
        access === 'read',
      );
    });
  }
});

test('runner sends supported picture and text attachments as ACP image and resource blocks', async (t) => {
  const picture = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const notes = Buffer.from('Owner notes', 'utf8');
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    files: { ca_picture: picture, ca_notes: notes },
    promptCapabilities: { image: true, embeddedContext: true },
  });
  h.turns[0].owner_messages = [
    {
      id: 'cm_owner',
      body: 'Please review',
      attachments: [
        {
          id: 'ca_picture',
          name: 'picture.png',
          mime: 'image/png',
          kind: 'image',
          available: true,
        },
        { id: 'ca_notes', name: 'notes.txt', mime: 'text/plain', kind: 'text', available: true },
      ],
    },
  ];
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.event === 'prompt').prompt;
  assert.equal(prompt[1].type, 'image');
  assert.equal(prompt[1].data, picture.toString('base64'));
  assert.equal(prompt[2].type, 'resource');
  assert.equal(prompt[2].resource.text, 'Owner notes');
});

test('runner names files an ACP agent cannot read in its prompt and the chat', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    files: { ca_pdf: Buffer.from('%PDF-1.7') },
  });
  h.turns[0].owner_messages = [
    {
      id: 'cm_owner',
      body: 'Review the PDF',
      attachments: [
        { id: 'ca_pdf', name: 'review.pdf', mime: 'application/pdf', kind: 'pdf', available: true },
      ],
    },
  ];
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.event === 'prompt').prompt;
  assert.equal(prompt.length, 1);
  assert.match(prompt[0].text, /review\.pdf was not passed/);
  assert.ok(
    h.posts.some(
      (post) => post.body?.kind === 'line' && /review\.pdf was not passed/.test(post.body.text),
    ),
  );
});

test('runner passes a PDF resource only when the ACP agent supports it', async (t) => {
  const pdf = Buffer.from('%PDF-1.7');
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    files: { ca_pdf: pdf },
    promptCapabilities: { image: true, embeddedContext: true },
  });
  h.turns[0].owner_messages = [
    {
      id: 'cm_owner',
      body: 'Review this',
      attachments: [
        { id: 'ca_pdf', name: 'review.pdf', mime: 'application/pdf', kind: 'pdf', available: true },
      ],
    },
  ];
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.event === 'prompt').prompt;
  assert.equal(prompt[1].type, 'resource');
  assert.equal(prompt[1].resource.blob, pdf.toString('base64'));
});

test('runner passes a PDF text rendition to Codex and says so once in the chat', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    primary: 'Codex',
    runnerAgentName: 'Codex',
    agentInfoName: 'codex-acp',
    pdfText: { ca_pdf: { text: 'The private word is marigold.', reason: null } },
    promptCapabilities: { image: true, embeddedContext: true },
  });
  h.turns[0].owner_messages = [
    {
      id: 'cm_owner',
      body: 'Review this',
      attachments: [
        { id: 'ca_pdf', name: 'review.pdf', mime: 'application/pdf', kind: 'pdf', available: true },
      ],
    },
  ];
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.event === 'prompt').prompt;
  assert.equal(prompt[1].type, 'resource');
  assert.equal(prompt[1].resource.mimeType, 'text/plain');
  assert.match(prompt[1].resource.uri, /review\.pdf/);
  assert.equal(prompt[1].resource.text, 'The private word is marigold.');
  assert.doesNotMatch(JSON.stringify(prompt), /cannot read PDF attachments/);
  assert.equal(
    h.posts.filter((post) => post.body?.text === 'review.pdf was passed to Codex as text.\n')
      .length,
    1,
  );
});

test('runner recognizes a renamed Codex adapter by its ACP identity', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    primary: 'My writing agent',
    runnerAgentName: 'My writing agent',
    agentInfoName: 'codex-acp',
    pdfText: { ca_pdf: { text: 'Renamed agent can read this.', reason: null } },
    promptCapabilities: { image: true, embeddedContext: true },
  });
  h.turns[0].owner_messages = [
    {
      id: 'cm_owner',
      body: 'Review this',
      attachments: [
        { id: 'ca_pdf', name: 'review.pdf', mime: 'application/pdf', kind: 'pdf', available: true },
      ],
    },
  ];
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.event === 'prompt').prompt;
  assert.equal(prompt[1].resource.text, 'Renamed agent can read this.');
  assert.ok(
    h.posts.some(
      (post) =>
        post.body?.kind === 'line' &&
        /review\.pdf was passed to My writing agent as text/.test(post.body.text),
    ),
  );
});

test('runner names a scanned PDF to Codex with its extraction reason', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    primary: 'Codex',
    runnerAgentName: 'Codex',
    agentInfoName: 'codex-acp',
    pdfText: { ca_pdf: { text: null, reason: 'the PDF has no readable text' } },
    promptCapabilities: { image: true, embeddedContext: true },
  });
  h.turns[0].owner_messages = [
    {
      id: 'cm_owner',
      body: 'Read this scan',
      attachments: [
        { id: 'ca_pdf', name: 'scan.pdf', mime: 'application/pdf', kind: 'pdf', available: true },
      ],
    },
  ];
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.event === 'prompt').prompt;
  assert.equal(prompt.length, 1);
  assert.match(prompt[0].text, /scan\.pdf was not passed to Codex: the PDF has no readable text/);
  assert.ok(
    h.posts.some((post) =>
      /scan\.pdf was not passed to Codex: the PDF has no readable text/.test(post.body?.text ?? ''),
    ),
  );
});

test('runner bounds file reads and names an oversized attachment', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    files: { ca_large: Buffer.alloc(10 * 1024 * 1024 + 1) },
    promptCapabilities: { image: true, embeddedContext: true },
  });
  h.turns[0].owner_messages = [
    {
      id: 'cm_owner',
      body: 'Review this',
      attachments: [
        { id: 'ca_large', name: 'large.txt', mime: 'text/plain', kind: 'text', available: true },
      ],
    },
  ];
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.event === 'prompt').prompt;
  assert.equal(prompt.length, 1);
  assert.match(prompt[0].text, /large\.txt was not passed.*10 MB chat limit/);
});

test('runner delivers ten files from each of two owner messages in one queued turn', async (t) => {
  const files = Object.fromEntries(
    Array.from({ length: 20 }, (_, index) => [`ca_${index}`, Buffer.from('note')]),
  );
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    files,
    promptCapabilities: { embeddedContext: true },
  });
  h.turns[0].owner_messages = [0, 1].map((message) => ({
    id: `cm_owner_${message}`,
    body: 'Review the notes',
    attachments: Array.from({ length: 10 }, (_, index) => ({
      id: `ca_${message * 10 + index}`,
      name: `note-${message * 10 + index}.txt`,
      mime: 'text/plain',
      kind: 'text',
      available: true,
    })),
  }));
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.event === 'prompt').prompt;
  assert.equal(prompt.filter((part) => part.type === 'resource').length, 20);
  assert.equal(
    h.posts.some((post) => /was not passed/.test(post.body?.text || '')),
    false,
  );
});

test('epic turns tell the ACP agent the epic, phase role and bridge run claim', async (t) => {
  const h = await harness(t);
  h.turns[0].scope = 'epic';
  h.turns[0].item_id = 'DKT-307';
  h.turns[0].role = 'planner';
  h.turns[0].trigger = [{ type: 'planning_request' }];
  h.turns[1].scope = 'epic';
  h.turns[1].item_id = 'DKT-307';
  h.turns[1].role = 'producer';
  await h.runner.runOnce();
  await h.runner.runOnce();
  const prompts = (await readFile(h.events, 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((event) => event.event === 'prompt')
    .map((event) => JSON.stringify(event.prompt));
  assert.match(prompts[0], /DKT-307/);
  assert.match(prompts[0], /planner/);
  assert.match(prompts[0], /claim_lead/);
  assert.match(prompts[0], /start_run/);
  assert.match(prompts[1], /DKT-307/);
  assert.match(prompts[1], /producer/);
  assert.match(prompts[1], /claim_lead/);
});

test('missing access fails closed to read policy and ACP read-only mode', async (t) => {
  const h = await harness(t, 'ok', null, 'full', ['edit']);
  // The wait snapshot advertises full, but the authoritative claim omits access.
  h.omitNextClaimAccess();
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.find((event) => event.event === 'permission').outcome.optionId, 'reject');
  assert.ok(events.some((event) => event.event === 'mode' && event.modeId === 'read-only'));
});

test('reused ACP agent changes from full to read policy on the next turn', async (t) => {
  const h = await harness(t, 'ok', null, 'full', ['edit', 'execute'], 'read');
  await h.runner.runOnce();
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter((event) => event.event === 'initialize').length, 1);
  assert.deepEqual(
    events.filter((event) => event.event === 'permission').map((event) => event.outcome.optionId),
    ['allow', 'allow', 'reject', 'reject'],
  );
  assert.deepEqual(
    events.filter((event) => event.event === 'mode').map((event) => event.modeId),
    ['read-only'],
  );
});

test('reused ACP agent restores its normal mode when access changes from read to full', async (t) => {
  const h = await harness(t, 'ok', null, 'read', ['read'], 'full');
  await h.runner.runOnce();
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter((event) => event.event === 'resume').length, 1);
  assert.deepEqual(
    events.filter((event) => event.event === 'mode').map((event) => event.modeId),
    ['read-only', 'agent'],
  );
});

test('claimed turns use ACP new/resume, stream bounded posts, usage, and idle close', async (t) => {
  const h = await harness(t);
  await h.runner.runOnce();
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter((e) => e.event === 'initialize').length, 1);
  assert.equal(events.filter((e) => e.event === 'new').length, 1);
  assert.equal(events.filter((e) => e.event === 'resume').length, 1);
  assert.equal(events.find((e) => e.event === 'new').mcpServers[0].name, 'docket');
  assert.equal(events.find((e) => e.event === 'initialize').cwd, h.root);
  const outputs = h.posts.filter((p) => p.path?.endsWith('/output'));
  assert.ok(
    outputs.some((p) => p.body.kind === 'line' && p.body.text.includes('used tool Read file')),
  );
  assert.ok(outputs.some((p) => p.body.kind === 'text' && p.body.text.includes('Hello ')));
  assert.ok(outputs.filter((p) => p.path.includes('ct_1')).length >= 2);
  assert.ok(outputs.filter((p) => p.path.includes('ct_2')).length >= 2);
  for (let i = 1; i < outputs.length; i++)
    if (outputs[i].path === outputs[i - 1].path)
      assert.ok(outputs[i].at - outputs[i - 1].at >= 500);
  assert.equal(h.posts.filter((p) => p.path?.endsWith('/finish')).length, 2);
  assert.equal(h.posts.find((p) => p.path?.endsWith('/finish')).body.outcome, 'ok');
  assert.ok(h.posts.find((p) => p.path?.endsWith('/finish')).body.usage);
  assert.equal(h.posts.find((p) => p.path?.endsWith('/finish')).body.usage.used, undefined);
  assert.deepEqual(
    h.posts.filter((p) => p.path?.endsWith('/finish')).map((p) => p.body.usage.cost_usd),
    [0.02, 0],
  );
  h.clock.time += 900_001;
  await h.runner.closeIdle();
  assert.equal(h.runner.activeAgents(), 0);
});

test('prompt result reports turn tokens while context occupancy does not', async (t) => {
  const h = await harness(t, 'turn-usage');
  await h.runner.runOnce();
  const usage = h.posts.find((p) => p.path?.endsWith('/finish')).body.usage;
  assert.equal(usage.input_tokens, 7);
  assert.equal(usage.output_tokens, 3);
  assert.equal(usage.used, undefined);
  assert.equal(usage.cost_usd, 0.02);
});

test('removed custom agents cannot run from the prior turn map or heartbeat', async (t) => {
  const custom = { name: 'Mine', command: process.execPath, args: [fixture] };
  const settings = {
    primary: 'Mine',
    settingsCustomAgents: [custom],
    projectAgents: [{ project_key: 'DKT', agents: [custom] }],
  };
  const h = await harness(t, 'ok', null, 'full', [], 'full', settings);
  await h.runner.runOnce();
  assert.equal(h.posts.find((p) => p.path?.endsWith('/finish')).body.outcome, 'ok');
  settings.settingsCustomAgents = [];
  settings.projectAgents = [];
  await h.runner.runOnce();
  assert.equal(h.posts.filter((p) => p.path?.endsWith('/finish')).at(-1).body.outcome, 'failed');
  await h.runner.heartbeatRunner();
  assert.equal(
    h.heartbeatReports.at(-1).agents.some((agent) => agent.name === 'Mine'),
    false,
  );
});

test('long multibyte output is posted in 32 KiB UTF-8 chunks', async (t) => {
  const h = await harness(t, 'long');
  await h.runner.runOnce();
  const outputs = h.posts.filter((p) => p.path?.endsWith('/output'));
  assert.ok(outputs.length >= 3);
  assert.ok(outputs.every((p) => Buffer.byteLength(p.body.text, 'utf8') <= 32 * 1024));
  const joined = outputs.map((p) => p.body.text).join('');
  assert.ok(joined.startsWith('🙂'.repeat(9000)));
  assert.ok(joined.endsWith('world'));
  for (let i = 1; i < outputs.length; i++) assert.ok(outputs[i].at - outputs[i - 1].at >= 500);
});

test('lost claim response is retried with the same idempotency key', async (t) => {
  const h = await harness(t);
  h.failNextClaim();
  assert.equal(await h.runner.runOnce(), true);
  assert.equal(h.claimKeys.length, 2);
  assert.equal(h.claimKeys[0], h.claimKeys[1]);
  assert.equal(h.posts.filter((p) => p.path?.endsWith('/finish')).length, 1);
});

test('startup, auth and crash errors have plain outcomes and no message logging', async (t) => {
  for (const mode of ['missing', 'auth', 'crash']) {
    await t.test(mode, async (sub) => {
      const h = await harness(sub, mode);
      if (mode === 'missing') h.runner.setAgentCommand('fixture', join(h.root, 'missing-agent'));
      await h.runner.runOnce();
      const finish = h.posts.find((p) => p.path?.endsWith('/finish'))?.body;
      assert.equal(
        finish?.outcome,
        mode === 'auth' ? 'signed_out' : mode === 'crash' ? 'interrupted' : 'failed',
      );
      assert.ok(typeof finish.reason === 'string' && !finish.reason.includes('private'));
      if (mode === 'auth')
        assert.equal(
          finish.reason,
          'fixture is signed out. Sign in with this agent using its own CLI.',
        );
      assert.ok(!h.posts.some((p) => p.log?.includes('private owner message')));
    });
  }
});

test('a signed-out preset supplies its own step and an absent step stays generic', async (t) => {
  const h = await harness(t, 'auth', null, 'full', [], 'full', {
    sign_in: 'Run fixture login in PowerShell.',
  });
  await h.runner.runOnce();
  const finish = h.posts.find((post) => post.path?.endsWith('/finish')).body;
  assert.equal(finish.reason, 'fixture is signed out. Run fixture login in PowerShell.');
  assert.ok(
    h.posts.some((post) => post.body?.kind === 'line' && post.body.text.includes('Manual switch')),
  );
});

test('ACP tool titles are one bounded line and a missing title has a plain fallback', () => {
  assert.equal(
    plainUpdate({ sessionUpdate: 'tool_call', title: 'Read\nfile', name: 'wrong' }).text,
    '\nused tool Read file\n',
  );
  assert.equal(plainUpdate({ sessionUpdate: 'tool_call', name: 'wrong' }).text, '\nused a tool\n');
  assert.ok(plainUpdate({ sessionUpdate: 'tool_call', title: 'x'.repeat(300) }).text.length <= 132);
});

test('Docket output outage reconnects without stopping ACP or double finishing', async (t) => {
  const h = await harness(t);
  h.failNextOutput();
  await h.runner.runOnce();
  assert.equal(h.posts.filter((p) => p.path?.endsWith('/finish')).length, 1);
  assert.match(
    h.posts
      .filter((p) => p.path?.endsWith('/output'))
      .map((p) => p.body.text)
      .join(''),
    /Hello [\s\S]*world/,
  );
});

test('rejected output settles the claimed turn with a plain failed outcome', async (t) => {
  const h = await harness(t);
  h.rejectNextOutput();
  await h.runner.runOnce();
  const finishes = h.posts.filter((post) => post.path?.endsWith('/finish'));
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].body.outcome, 'failed');
  assert.ok(!finishes[0].body.reason.includes('private owner message'));
});

test('different chats run concurrently without a global turn cap', async (t) => {
  const gate = join(tmpdir(), `docket-chats-gate-${randomUUID()}`);
  const h = await harness(t, 'ok', gate);
  t.after(() => rm(gate, { force: true }));
  h.turns[1].chat_id = 'chat_2';
  assert.equal(await h.runner.dispatchOnce(), true);
  assert.equal(await h.runner.dispatchOnce(), true);
  let prompts = 0;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      prompts = (await readFile(h.events, 'utf8'))
        .split('\n')
        .filter((line) => line.includes('"event":"prompt"')).length;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (prompts === 2) break;
    await new Promise((done) => setTimeout(done, 10));
  }
  await writeFile(gate, 'continue');
  assert.equal(prompts, 2);
});

test('hosted run heartbeat, missing seed fallback, and key-free state', async (t) => {
  const h = await harness(t);
  const beats = [];
  h.runner.setHostedRun('chat_1', 'run_fixture', async () => beats.push(h.clock.now()));
  await h.runner.runOnce();
  h.clock.time += 600_000;
  await h.runner.heartbeatHostedRuns();
  assert.deepEqual(beats, [h.clock.now()]);
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.match(JSON.stringify(events.find((e) => e.event === 'prompt').prompt), /advisor/i);
  assert.ok(h.posts.some((post) => post.seed === '/agent/chats/chat_1/seed'));
  const state = JSON.stringify(h.runner.state());
  assert.ok(!/api.?key|token|fake-host-capability/i.test(state));
  assert.ok(
    !/api.?key|token|fake-host-capability/i.test(
      await readFile(join(h.root, 'state.json'), 'utf8'),
    ),
  );
  assert.throws(
    () =>
      validateConfig({
        agents: [{ env: { OPENAI_API_KEY: 'fake' } }],
        repository: '.',
        chatsFolder: '.',
        bridgePath: '.',
        home: '.',
      }),
    /credentials/,
  );
  assert.throws(
    () =>
      validateConfig({
        agents: [{ name: 'fixture', command: 'agent', args: ['--api-key=fixture-secret'] }],
        repository: '.',
        chatsFolder: '.',
        bridgePath: '.',
        home: '.',
      }),
    /credentials/,
  );
});

test('a cleared advisor session receives the memory-only fact in its fresh prompt', async (t) => {
  const fact = 'The blue launch marker belongs to RCP-1';
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    seed: {
      role_skill_key: null,
      brief_md: 'Docket advisor',
      memory_md: `- ${fact} (owner note, 2026-12-01)`,
      memory_marks: [],
      messages: [],
      digest_text: 'No current work',
    },
  });
  h.turns[0].agent_session_id = null;
  h.turns[1].agent_session_id = null;
  await h.runner.runOnce();
  await h.runner.runOnce();
  const prompts = (await readFile(h.events, 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((event) => event.event === 'prompt');
  assert.equal(prompts.length, 2);
  assert.match(JSON.stringify(prompts[1].prompt), /The blue launch marker belongs to RCP-1/);
});

test('agent command arguments reject credential flags with separate or inline values', () => {
  for (const args of [
    ['-api-key', 'fixture-secret'],
    ['-API-KEY=fixture-secret'],
    ['--api-key', 'fixture-secret'],
    ['--API-Key=fixture-secret'],
    ['-token', 'fixture-secret'],
    ['-password=fixture-secret'],
    ['--token', 'fixture-secret'],
    ['--client-secret', 'fixture-secret'],
    ['--password=fixture-secret'],
    ['--api-key-file', 'fixture-path'],
  ]) {
    assert.throws(
      () =>
        validateConfig({
          agents: [{ name: 'fixture', command: 'agent', args }],
          repository: '.',
          chatsFolder: '.',
          bridgePath: '.',
          home: '.',
        }),
      /credentials/,
    );
  }
  assert.doesNotThrow(() =>
    validateConfig({
      agents: [{ name: 'fixture', command: 'agent', args: ['--max-output-tokens=1000'] }],
      repository: '.',
      chatsFolder: '.',
      bridgePath: '.',
      home: '.',
    }),
  );
});

test('worker mode validates its fields and refuses credential flags', () => {
  const config = {
    agents: [{ name: 'fixture', command: 'agent', args: ['--model', 'test'] }],
    repository: '.',
    chatsFolder: '.',
    bridgePath: '.',
    home: '.',
    workerMode: true,
    workersFolder: '.',
    workerBranchOwner: 'fixture',
  };
  assert.doesNotThrow(() => validateConfig(config));
  assert.throws(() => validateConfig({ ...config, workersFolder: '' }), /Worker mode/);
  for (const flag of ['-api-key=fixture-secret', '--api-key=fixture-secret']) {
    assert.throws(() => validateConfig({ ...config, workerBranchOwner: flag }), /credentials/);
  }
});

test('runner refuses shell interpreters and their command flags', () => {
  for (const [command, args] of [
    ['powershell.exe', ['-Command', 'echo']],
    ['PwSh', ['-EncodedCommand', 'Zg==']],
    ['CMD.EXE', ['/c', 'echo']],
    ['bash', ['-lc', 'echo']],
    ['sh', ['-c', 'echo']],
    ['zsh', ['-c', 'echo']],
    ['wsl.exe', ['--exec', 'sh']],
    ['env', ['bash', '-c', 'echo']],
  ]) {
    assert.throws(
      () =>
        validateConfig({
          agents: [{ name: 'unsafe', command, args }],
          repository: '.',
          chatsFolder: '.',
          bridgePath: '.',
          home: '.',
        }),
      /shell/i,
    );
  }
});

test('recorded Claude and Codex ACP quota errors wait with a reset; unknown errors offer manual switch', async (t) => {
  for (const [fixtureName, expected] of [
    ['claude', 'usage_limit'],
    ['codex', 'usage_limit'],
    ['codex-unknown-reset', 'failed'],
    ['unknown', 'failed'],
  ]) {
    await t.test(fixtureName, async (sub) => {
      const h = await harness(sub, 'ok', null, 'full', [], 'full', {
        primary: 'A',
        agentModes: { A: { mode: 'limit', fixture: fixtureName } },
      });
      h.clock.time = Date.parse('2030-01-01T00:00:00.000Z');
      await h.runner.runOnce();
      const finish = h.posts.find((p) => p.path?.endsWith('/finish'))?.body;
      assert.equal(finish?.outcome, expected);
      if (expected === 'usage_limit') {
        assert.equal(finish.agent, 'A');
        assert.equal(
          finish.reset_at,
          fixtureName === 'claude' ? '2030-01-01T01:00:00.000Z' : '2030-01-01T02:00:00.000Z',
        );
      } else {
        assert.match(
          h.posts
            .filter((p) => p.path?.endsWith('/output'))
            .map((p) => p.body.text)
            .join(''),
          /manual switch/i,
        );
      }
      assert.ok(!h.posts.some((p) => p.log?.includes('private owner message')));
    });
  }
});

test('resolved ACP error stop reason fails and offers a manual switch', async (t) => {
  const h = await harness(t, 'stop-error');
  await h.runner.runOnce();
  assert.equal(h.posts.find((p) => p.path?.endsWith('/finish'))?.body.outcome, 'failed');
  assert.match(
    h.posts
      .filter((p) => p.path?.endsWith('/output'))
      .map((p) => p.body.text)
      .join(''),
    /manual switch/i,
  );
});

test('A limit switches to B in a fresh Docket seeded session; primary A returns after reset', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    primary: 'A',
    fallback: ['B'],
    seed: { brief_md: 'Docket seed marker', messages: [] },
    agentModes: { A: { mode: 'limit', fixture: 'claude', once: true }, B: { mode: 'ok' } },
  });
  h.clock.time = Date.parse('2030-01-01T00:00:00.000Z');
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    events.filter((e) => e.event === 'prompt').map((e) => e.agent),
    ['A', 'B'],
  );
  assert.ok(events.some((e) => e.agent === 'B' && e.event === 'new'));
  assert.match(
    JSON.stringify(events.find((e) => e.agent === 'B' && e.event === 'prompt').prompt),
    /Docket seed marker/,
  );
  assert.match(
    h.posts
      .filter((p) => p.path?.endsWith('/output'))
      .map((p) => p.body.text)
      .join(''),
    /switching.*B/i,
  );
  assert.equal(h.posts.find((p) => p.path?.endsWith('/finish')).body.outcome, 'ok');
  h.turns[0].session_agent = 'B';
  h.clock.time = Date.parse('2030-01-01T00:30:00.000Z');
  await h.runner.runOnce();
  h.turns.push({
    id: 'ct_3',
    chat_id: 'chat_1',
    project_key: 'DKT',
    scope: 'advisor',
    access: 'full',
    agent: 'A',
    trigger: { text: 'third message' },
    agent_session_id: 'fake-session',
    session_agent: 'B',
  });
  h.clock.time = Date.parse('2030-01-01T01:00:00.000Z');
  await h.runner.runOnce();
  const later = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    later.filter((e) => e.event === 'prompt').map((e) => e.agent),
    ['A', 'B', 'B', 'A'],
  );
});

test('a usage-limit fallback receives the owner file and Codex PDF text', async (t) => {
  const notes = Buffer.from('Notes for the fallback agent');
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    primary: 'A',
    fallback: ['B'],
    files: { ca_notes: notes },
    pdfText: { ca_pdf: { text: 'PDF text for Codex', reason: null } },
    agentModes: {
      A: { mode: 'limit', fixture: 'claude', promptCapabilities: { embeddedContext: true } },
      B: {
        mode: 'ok',
        agentInfoName: 'codex-acp',
        promptCapabilities: { embeddedContext: true },
      },
    },
  });
  h.turns[0].owner_messages = [
    {
      id: 'cm_owner',
      body: 'Read both files',
      attachments: [
        { id: 'ca_notes', name: 'notes.txt', mime: 'text/plain', kind: 'text', available: true },
        {
          id: 'ca_pdf',
          name: 'review.pdf',
          mime: 'application/pdf',
          kind: 'pdf',
          available: true,
        },
      ],
    },
  ];
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompt = events.find((event) => event.agent === 'B' && event.event === 'prompt').prompt;
  assert.equal(prompt[1].resource.text, 'Notes for the fallback agent');
  assert.equal(prompt[2].resource.text, 'PDF text for Codex');
  assert.ok(h.posts.some((post) => post.body?.text === 'review.pdf was passed to B as text.\n'));
  assert.ok(
    !h.posts.some((post) =>
      /sent only to the original agent|withheld|unavailable for this turn/.test(
        post.body?.text ?? '',
      ),
    ),
  );
});

test('no fallback and all limited wait for earliest reset, then rerun the same turn', async (t) => {
  for (const fallback of [[], ['B']]) {
    await t.test(fallback.length ? 'all limited' : 'no fallback', async (sub) => {
      const h = await harness(sub, 'ok', null, 'full', [], 'full', {
        primary: 'A',
        fallback,
        agentModes: {
          A: { mode: 'limit', fixture: 'claude', once: true },
          B: { mode: 'limit', fixture: 'codex', once: true },
        },
      });
      h.clock.time = Date.parse('2030-01-01T00:00:00.000Z');
      await h.runner.runOnce();
      const finish = h.posts.find((p) => p.path?.endsWith('/finish'))?.body;
      assert.equal(finish.outcome, 'usage_limit');
      assert.equal(finish.reset_at, '2030-01-01T01:00:00.000Z');
      assert.match(
        h.posts
          .filter((p) => p.path?.endsWith('/output'))
          .map((p) => p.body.text)
          .join(''),
        /waiting.*01:00/i,
      );
      assert.equal(await h.runner.runOnce(), false);
      h.clock.time = Date.parse(finish.reset_at);
      assert.equal(await h.runner.runOnce(), true);
      assert.deepEqual(
        h.posts.filter((p) => p.path?.endsWith('/finish')).map((p) => p.body.outcome),
        ['usage_limit', 'ok'],
      );
      const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(events.filter((e) => e.agent === 'A' && e.event === 'prompt').length, 2);
    });
  }
});

test('a third ACP agent added by command participates in ordered fallback', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    primary: 'A',
    fallback: ['B', 'C'],
    agentModes: {
      A: { mode: 'limit', fixture: 'claude' },
      B: { mode: 'limit', fixture: 'codex' },
      C: { mode: 'ok' },
    },
  });
  h.clock.time = Date.parse('2030-01-01T00:00:00.000Z');
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    events.filter((e) => e.event === 'prompt').map((e) => e.agent),
    ['A', 'B', 'C'],
  );
  assert.equal(h.posts.find((p) => p.path?.endsWith('/finish')).body.outcome, 'ok');
});

test('runner validates project agents from heartbeat and reports their project-scoped state', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    projectAgents: [
      {
        project_key: 'DKT',
        agents: [
          { name: 'Other', command: 'missing-acp-command-dkt432', args: [] },
          { name: 'Unsafe', command: 'agent', args: ['--token=private'] },
        ],
      },
    ],
  });
  await h.runner.heartbeatRunner();
  const reported = h.heartbeatReports.at(-1).agents;
  assert.equal(reported.find((agent) => agent.name === 'Other')?.project_key, 'DKT');
  assert.equal(reported.find((agent) => agent.name === 'Other')?.starts, false);
  assert.equal(
    reported.some((agent) => agent.name === 'Unsafe'),
    false,
  );
});

test('wait policy holds a limited turn even when a fallback agent is configured', async (t) => {
  const h = await harness(t, 'ok', null, 'full', [], 'full', {
    primary: 'A',
    fallback: ['B'],
    onUsageLimit: 'wait',
    agentModes: { A: { mode: 'limit', fixture: 'claude' }, B: { mode: 'ok' } },
  });
  h.clock.time = Date.parse('2030-01-01T00:00:00.000Z');
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    events.filter((event) => event.event === 'prompt').map((event) => event.agent),
    ['A'],
  );
  assert.equal(h.posts.find((post) => post.path?.endsWith('/finish')).body.outcome, 'usage_limit');
});

test('signal-exited ACP child is dead and close resolves after its exit event', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-signal-agent-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const eventsFile = join(home, 'events.jsonl');
  const agent = await startAgent(
    {
      command: process.execPath,
      args: [fixture],
      env: {
        FAKE_AGENT_EVENTS: eventsFile,
      },
    },
    home,
    () => {},
  );
  const pid = JSON.parse((await readFile(eventsFile, 'utf8')).split('\n')[0]).pid;
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 100 && agent.alive(); i++) await new Promise((done) => setTimeout(done, 10));
  assert.equal(agent.alive(), false);
  const closed = await Promise.race([
    agent.close().then(() => true),
    new Promise((done) => setTimeout(() => done(false), 500)),
  ]);
  assert.equal(closed, true);
});
