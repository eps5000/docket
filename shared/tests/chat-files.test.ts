import { expect, it } from 'vitest';
import { isSensitiveChatFileName } from '../src/chat-files.js';
// The installed runner has no shared package; check its portable predicate against the source.
// @ts-expect-error the standalone host module has no TypeScript declaration
import { safeMentionFile as hostSafeMentionFile } from '../../tools/docket-chats/lib/mention-files.mjs';

it('keeps the standalone host and shared browser/server name refusals in parity', () => {
  const names = [
    'env',
    'envrc',
    'npmrc',
    'pypirc',
    'netrc',
    'git-credentials',
    'pem',
    'key',
    'pfx',
    'p12',
    'kdbx',
    'jks',
    'keystore',
    'credentials',
    'passwords',
    'secrets',
    'tokens',
    'service-account',
    'private-key',
    'id_rsa',
    'id_ed25519',
    'keyboard',
    'README',
  ];
  for (const name of names)
    for (const file of [name, `.${name}`, `${name}.txt`, `my-${name}.txt`, `${name}x.txt`])
      expect(hostSafeMentionFile(`docs/${file}`), file).toBe(!isSensitiveChatFileName(file));
});
