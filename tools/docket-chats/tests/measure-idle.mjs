import { createRunner } from '../lib/runner.mjs';
import { resolve } from 'node:path';
const runner = createRunner({
  agents: [],
  repository: resolve('.'),
  chatsFolder: resolve('.'),
  home: resolve('.'),
  bridgePath: resolve('server/src/domain/mcp-client-script.ts'),
  docket: {},
  bridge: { open() {} },
});
await new Promise((done) => setTimeout(done, 1000));
process.stdout.write(
  JSON.stringify({
    rss_bytes: process.memoryUsage().rss,
    heap_used_bytes: process.memoryUsage().heapUsed,
  }) + '\n',
);
await runner.close();
