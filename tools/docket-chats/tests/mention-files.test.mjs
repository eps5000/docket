import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownerPrompt, safeOwnerMessages } from '../lib/runner.mjs';
import {
  publishMentionFiles,
  safeMentionFile,
  trackedMentionFiles,
} from '../lib/mention-files.mjs';

const hash = 'a'.repeat(40);
const gitOutput =
  [
    `100644 ${hash} 0\tREADME.md`,
    `100755 ${hash} 0\tsrc/main.sh`,
    `120000 ${hash} 0\tlink-to-outside`,
    `160000 ${hash} 0\tother-repo`,
  ].join('\0') + '\0';

test('installed host uses the same sensitive-name refusals as chat attachments', () => {
  for (const path of ['src/key.ts', 'config/passwords.txt', 'docs/tokens.json', '.env.local'])
    assert.equal(safeMentionFile(path), false, path);
  for (const path of ['README.md', 'docs/.environment.md', 'src/keyboard.ts'])
    assert.equal(safeMentionFile(path), true, path);
});

test('only Git index regular files enter the mention catalog', async () => {
  const fixture = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), 'mention-fixture-'));
  const cwd = join(fixture, 'code');
  await mkdir(join(cwd, 'src'), { recursive: true });
  await writeFile(join(cwd, 'README.md'), 'readme');
  await writeFile(join(cwd, 'src', 'main.sh'), 'script');
  const git = async (_cwd, args) => {
    assert.deepEqual(args, ['ls-files', '--cached', '--stage', '-z', '--full-name']);
    return gitOutput;
  };
  try {
    assert.deepEqual(await trackedMentionFiles(cwd, git), ['README.md', 'src/main.sh']);
    const calls = [];
    await publishMentionFiles(
      { mentionFiles: async (_turn, body) => calls.push(body) },
      'ct_1',
      cwd,
      git,
    );
    assert.deepEqual(
      calls.map((call) => call.paths),
      [['README.md', 'src/main.sh']],
    );
    assert.equal(calls[0].complete, true);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('rejects a tracked path through a junction and rechecks file refs before the prompt', async () => {
  const fixture = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), 'mention-fixture-'));
  const cwd = join(fixture, 'code');
  const outside = join(fixture, 'outside');
  await mkdir(cwd);
  await mkdir(outside);
  await writeFile(join(cwd, 'safe.md'), 'safe');
  await mkdir(join(cwd, 'swapped'));
  await writeFile(join(cwd, 'swapped', 'inside.md'), 'inside');
  await writeFile(join(cwd, '.env'), 'secret');
  await writeFile(join(outside, 'outside.md'), 'not in the checkout');
  await symlink(outside, join(cwd, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const entries = ['safe.md', 'swapped/inside.md', '.env', 'linked/outside.md'];
  const git = async () => entries.map((path) => `100644 ${hash} 0\t${path}`).join('\0') + '\0';
  try {
    assert.deepEqual(await trackedMentionFiles(cwd, git), ['safe.md', 'swapped/inside.md']);
    await rm(join(cwd, 'swapped'), { recursive: true });
    await writeFile(join(outside, 'inside.md'), 'outside after swap');
    await symlink(outside, join(cwd, 'swapped'), process.platform === 'win32' ? 'junction' : 'dir');
    const messages = [
      {
        body: 'Check @safe.md, @swapped/inside.md, @.env and @linked/outside.md with RCP-1',
        mentions: [
          { kind: 'file', id: 'safe.md' },
          { kind: 'file', id: 'swapped/inside.md' },
          { kind: 'file', id: '.env' },
          { kind: 'file', id: 'linked/outside.md' },
          { kind: 'ticket', id: 'RCP-1' },
        ],
      },
    ];
    const safe = await safeOwnerMessages(messages, cwd, git);
    assert.deepEqual(safe[0].mentions, [
      { kind: 'file', id: 'safe.md' },
      { kind: 'ticket', id: 'RCP-1' },
    ]);
    const prompt = ownerPrompt(safe);
    assert.match(prompt, /safe\.md/);
    for (const path of ['swapped/inside.md', '.env', 'linked/outside.md'])
      assert.equal(prompt.includes(path), false, `refused path ${path} must not reach the agent`);
    assert.equal(
      prompt.match(
        /\(a file reference was not passed: it is outside the project folder or not a regular file\)/g,
      )?.length,
      3,
    );
    assert.doesNotMatch(prompt, /"id":"(?:\.env|linked\/outside\.md|swapped\/inside\.md)"/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('tells the agent when a borrowed file mention is absent from this chat checkout', async () => {
  const messages = [{ body: 'Read @README.md', mentions: [{ kind: 'file', id: 'README.md' }] }];
  const safe = await safeOwnerMessages(messages, 'new-chat-checkout', async () => '');
  assert.deepEqual(safe[0].mentions, []);
  const prompt = ownerPrompt(safe);
  assert.doesNotMatch(prompt, /@README\.md|"id":"README\.md"/);
  assert.match(prompt, /a file reference was not passed/);
});
