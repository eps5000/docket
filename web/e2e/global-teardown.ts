import { STARTED_FLAG } from './container';
import { stopDisposable } from './container-register';
import { releaseLocalIsolation, type LocalIsolation } from './isolation';

const managedPath = new URL('./managed-resources.mjs', import.meta.url);

/** Settle the kit receipt, then stop only the disposable container this setup started. */
export default async function globalTeardown(): Promise<void> {
  try {
    if (process.env.DOCKET_E2E_KIT_REQUEST_KEY) {
      const { releaseKitServer } = await import(/* @vite-ignore */ managedPath.href);
      await releaseKitServer(process.env.DOCKET_E2E_KIT_REQUEST_KEY);
    }
  } finally {
    try {
      if (process.env[STARTED_FLAG] === '1') await stopDisposable();
    } finally {
      if (process.env.DOCKET_E2E_ISOLATION) {
        releaseLocalIsolation(JSON.parse(process.env.DOCKET_E2E_ISOLATION) as LocalIsolation);
      }
    }
  }
}
