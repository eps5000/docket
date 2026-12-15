import { expect, it } from 'vitest';
import { safeMentionFile } from '../../src/domain/chat-mentions.js';

it('never suggests tracked names that can hold credentials', () => {
  for (const path of [
    '.env',
    '.env.local',
    'apps/web/.env.production',
    'private/server.pem',
    'tls.key',
    'certs/client.pfx',
    'certs/client.p12',
  ])
    expect(safeMentionFile(path), path).toBe(false);
  for (const path of ['README.md', 'docs/.environment.md', 'src/key.ts'])
    expect(safeMentionFile(path), path).toBe(true);
});

it('rejects absolute, parent-traversing and ambiguous paths', () => {
  for (const path of [
    '../secret.txt',
    'docs/../../secret.txt',
    '/etc/passwd',
    'C:/secret.txt',
    'docs\\file.ts',
    'docs//file.ts',
  ])
    expect(safeMentionFile(path), path).toBe(false);
});
