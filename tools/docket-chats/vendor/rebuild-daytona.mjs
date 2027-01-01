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
    "export { SnapshotsApi } from '@daytona/api-client/src/api/snapshots-api.js'; export { ObjectStorageApi } from '@daytona/api-client/src/api/object-storage-api.js'; export { Image } from './node_modules/@daytona/sdk/dist/esm/v0/Image.js'; export { SnapshotService } from './node_modules/@daytona/sdk/dist/esm/v0/Snapshot.js'; export { SandboxApi } from '@daytona/api-client/src/api/sandbox-api.js'; export { errorClassFromStatusCode, DaytonaAuthenticationError, DaytonaForbiddenError, DaytonaConflictError, DaytonaBadRequestError } from './node_modules/@daytona/sdk/dist/esm/v0/errors/DaytonaError.js';\n",
  );
  const { metafile } = await build({
    // Make the SDK's optional Node loaders static so installed runners need no node_modules.
    plugins: [
      {
        name: 'snapshot-runtime',
        setup(builder) {
          // Both clients read only the version for their User-Agent. Their package
          // entry points are build metadata, not files the runner must install.
          builder.onLoad(
            {
              filter:
                /[\\/](@aws-sdk[\\/]nested-clients|@daytona[\\/]api-client)[\\/]package\.json$/,
            },
            async ({ path }) => {
              const { version } = JSON.parse(await readFile(path, 'utf8'));
              return { loader: 'json', contents: JSON.stringify({ version }) };
            },
          );
          builder.onResolve({ filter: /otel[.]decorator[.]js$/ }, () => ({
            path: 'instrumentation',
            namespace: 'noop',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'noop' }, () => ({
            contents: 'export const WithInstrumentation = () => () => undefined;',
          }));
          builder.onLoad({ filter: /[\\/]utils[\\/]Import\.js$/ }, ({ path }) => ({
            resolveDir: dirname(path),
            contents: `
            export function dynamicRequire(id) {
              switch(id) {
                case 'fs': return require('fs');
                case 'expand-tilde': return require('expand-tilde');
                case 'tinyglobby': return require('tinyglobby');
                case 'stream': return require('stream');
                case 'tar': return require('tar');
                default: throw Error('Unsupported SDK module');
              }
            }
            export async function dynamicImport(id) {
              return id === 'ObjectStorage' ? import('../ObjectStorage.js') : dynamicRequire(id);
            }
          `,
          }));
        },
      },
    ],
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
    // Keep embedded whitespace in generated strings escaped for git diff --check.
    supported: { 'template-literal': false },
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
