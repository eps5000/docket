export const UPDATER_VERSION = '0.1.1';

/** Loopback client for the host updater's report route. */
export async function reportReleaseCheck(sys, cfg, result) {
  const host = sys.platform === 'win32' ? 'windows' : sys.platform === 'linux' ? 'linux' : 'other';
  const url = new URL('/api/updater/report', cfg.url);
  if (url.protocol !== 'https:' && !['127.0.0.1', '::1', 'localhost'].includes(url.hostname))
    throw new Error('remote updater URL must use HTTPS');
  const response = await sys.http(url.href, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cfg.updaterCredential ? { authorization: `Bearer ${cfg.updaterCredential}` } : {}),
    },
    body: JSON.stringify({
      updater: { version: UPDATER_VERSION, host },
      available: result.available,
      check: result.check,
    }),
  });
  if (response.status < 200 || response.status >= 300)
    throw new Error(`Docket rejected updater report (HTTP ${response.status})`);
  return response;
}
