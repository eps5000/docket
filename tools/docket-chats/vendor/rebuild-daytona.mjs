#!/usr/bin/env node
// Rebuild the single vendored Daytona sandbox entrypoint without changing the workspace lockfile.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'docket-daytona-'));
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
      '@daytona/sdk@2.12.0',
      'esbuild@0.25.12',
    ],
    { stdio: 'inherit', shell: process.platform === 'win32' },
  );
  const require = createRequire(join(temporary, 'package.json'));
  const { build, stop } = require('esbuild');
  const entry = join(temporary, 'entry.mjs');
  await writeFile(
    entry,
    "export { SandboxApi } from '@daytona/api-client/src/api/sandbox-api.js'; export { errorClassFromStatusCode, DaytonaAuthenticationError, DaytonaForbiddenError, DaytonaConflictError, DaytonaBadRequestError } from './node_modules/@daytona/sdk/dist/esm/v0/errors/DaytonaError.js';\n",
  );
  const { metafile } = await build({
    metafile: true,
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
    entryPoints: [entry],
    outfile: join(here, 'daytona-sdk.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    minify: true,
    legalComments: 'eof',
  });
  stop();
  if (Object.keys(metafile.inputs).some((path) => /opentelemetry|otel[.]/i.test(path)))
    throw new Error('Unexpected telemetry dependency');
  // The generated minified line needs two formatting passes to reach Prettier's fixed point.
  for (let pass = 0; pass < 2; pass++) {
    execFileSync(
      process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
      ['exec', 'prettier', '--write', join(here, 'daytona-sdk.mjs')],
      { stdio: 'inherit', shell: process.platform === 'win32' },
    );
  }
  const sdk = join(temporary, 'node_modules', '@daytona', 'sdk', 'dist', 'esm', 'v0');
  await writeFile(
    join(here, 'DAYTONA-LICENSE'),
    (
      await Promise.all(
        ['NOTICE', 'LICENSE'].map(async (name) =>
          (await readFile(join(sdk, name), 'utf8')).trimEnd(),
        ),
      )
    ).join('\n\n') + '\n',
  );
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
