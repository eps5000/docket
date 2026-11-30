/** Loopback client for the host updater's report route. */
export async function reportReleaseCheck(sys, cfg, result) {
  const host = sys.platform === 'win32' ? 'windows' : sys.platform === 'linux' ? 'linux' : 'other';
  const url = new URL('/api/updater/report', cfg.url);
  if (!['127.0.0.1', '::1', 'localhost'].includes(url.hostname))
    throw new Error('updater report URL must be loopback');
  const response = await sys.http(url.href, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      updater: { version: '0.1.0', host },
      available: result.available,
      check: result.check,
    }),
  });
  if (response.status < 200 || response.status >= 300)
    throw new Error(`Docket rejected updater report (HTTP ${response.status})`);
  return response;
}
