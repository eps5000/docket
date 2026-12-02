import { startKitServer } from './managed-resources.mjs';

try {
  const child = await startKitServer({
    key: process.env.DOCKET_E2E_KIT_REQUEST_KEY,
    port: Number(process.env.DOCKET_KIT_PORT ?? 5179),
  });
  const code = await new Promise((resolve) => child.once('exit', resolve));
  process.exitCode = code ?? 1;
} catch (error) {
  console.error(`E2E kit server failed: ${error?.code ?? 'startup_unknown'}`);
  process.exitCode = 1;
}
