#!/usr/bin/env node
// Rebuild the single vendored ACP v1 entrypoint without changing the workspace lockfile.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'docket-acp-'));
try {
  execFileSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    [
      'install',
      '--prefix',
      temporary,
      '--no-save',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '@agentclientprotocol/sdk@2.15.0',
      'esbuild@0.25.12',
    ],
    { stdio: 'inherit', shell: process.platform === 'win32' },
  );
  const require = createRequire(join(temporary, 'package.json'));
  const { build, stop } = require('esbuild');
  const entry = join(temporary, 'entry.mjs');
  await writeFile(
    entry,
    "export { client, agent, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk';\n",
  );
  await build({
    entryPoints: [entry],
    outfile: join(here, 'acp-sdk.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    minify: true,
    legalComments: 'none',
  });
  stop();
  // The generated minified line needs two formatting passes to reach Prettier's fixed point.
  for (let pass = 0; pass < 2; pass++) {
    execFileSync(
      process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
      ['exec', 'prettier', '--write', join(here, 'acp-sdk.mjs')],
      { stdio: 'inherit', shell: process.platform === 'win32' },
    );
  }
  const sdk = join(temporary, 'node_modules', '@agentclientprotocol', 'sdk');
  await writeFile(join(here, 'LICENSE'), await readFile(join(sdk, 'LICENSE')));
} finally {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await rm(temporary, { recursive: true, force: true });
      break;
    } catch (error) {
      if (attempt === 9) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}
