import { STARTED_FLAG } from './container';
import { stopDisposable } from './container-register';

/** Stop the container only if the global setup started it. The data volume is kept. */
export default async function globalTeardown(): Promise<void> {
  if (process.env[STARTED_FLAG] === '1') await stopDisposable();
}
