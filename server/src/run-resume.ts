/** Private, single-run proof for reconnecting after an MCP process replacement. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const RESUME_META_KEY = 'docket/run_resume_token';

export function newRunResumeToken(): string {
  return randomBytes(32).toString('base64url');
}

export function runResumeDigest(runId: string, token: string): string {
  return createHash('sha256')
    .update('docket/run-resume/v1\0')
    .update(runId)
    .update('\0')
    .update(token)
    .digest('hex');
}

export function matchesRunResumeDigest(
  runId: string,
  token: string,
  stored: string | null,
): boolean {
  if (!stored || !/^[0-9a-f]{64}$/.test(stored)) return false;
  const actual = Buffer.from(runResumeDigest(runId, token), 'hex');
  return timingSafeEqual(actual, Buffer.from(stored, 'hex'));
}
