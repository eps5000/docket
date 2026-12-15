import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publishMentionFiles, trackedMentionFiles } from '../lib/mention-files.mjs';

const hash = 'a'.repeat(40);
const gitOutput =
  [
    `100644 ${hash} 0\tREADME.md`,
    `100755 ${hash} 0\tsrc/main.sh`,
    `120000 ${hash} 0\tlink-to-outside`,
    `160000 ${hash} 0\tother-repo`,
  ].join('\0') + '\0';

test('only Git index regular files enter the mention catalog', async () => {
  const git = async (_cwd, args) => {
    assert.deepEqual(args, ['ls-files', '--cached', '--stage', '-z', '--full-name']);
    return gitOutput;
  };
  assert.deepEqual(await trackedMentionFiles('/chat/code', git), ['README.md', 'src/main.sh']);
  const calls = [];
  await publishMentionFiles(
    { mentionFiles: async (_turn, body) => calls.push(body) },
    'ct_1',
    '/chat/code',
    git,
  );
  assert.deepEqual(
    calls.map((call) => call.paths),
    [['README.md', 'src/main.sh']],
  );
  assert.equal(calls[0].complete, true);
});
