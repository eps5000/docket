import { describe, expect, it } from 'vitest';
import { usageSyncBody, usageSyncConfigResponse } from '@docket/shared';

const at = '2026-12-18T12:00:00.000Z';
const oldBody = { records: [], run: { ok: true, interval_ms: 300_000 } };
const tokens = { fresh_input: 1, cached_input: 2, cache_write: 3, output: 4 };

const extensions = {
  plan_limits: [
    {
      client: 'codex',
      account: 'account 1',
      window_minutes: 300,
      percent_used: 38,
      source: 'session_log',
      read_at: at,
      resets_at: null,
    },
  ],
  outside_totals: [
    {
      client: 'claude-code',
      session_code: 'a'.repeat(64),
      quarter_start: at,
      responses: 1,
      ...tokens,
    },
  ],
  session_check: {
    client: 'codex',
    session_id: 'safe-session-1',
    checked_at: at,
    steps: 2,
    largest_context_tokens: 100,
    tools: [{ name: 'functions.exec', count: 2 }],
    most_repeated_call_count: 1,
    largest_output_bytes: 50,
    errors: 0,
    helpers_started: 0,
  },
};

describe('DKT-587 additive usage upload', () => {
  it('accepts an old upload and the three optional numeric extensions', () => {
    expect(usageSyncBody.safeParse(oldBody).success).toBe(true);
    expect(usageSyncBody.safeParse({ ...oldBody, ...extensions }).success).toBe(true);
  });

  it('refuses content, paths, invalid counts and oversized extensions', () => {
    for (const bad of [
      { plan_limits: [{ ...extensions.plan_limits[0], percent_used: 101 }] },
      { plan_limits: [{ ...extensions.plan_limits[0], account: 'private@example.com' }] },
      { outside_totals: [{ ...extensions.outside_totals[0], workspace: '/private/work' }] },
      { outside_totals: [{ ...extensions.outside_totals[0], fresh_input: -1 }] },
      {
        outside_totals: [
          { ...extensions.outside_totals[0], quarter_start: '2026-12-18T12:01:00.000Z' },
        ],
      },
      { session_check: { ...extensions.session_check, message: 'private conversation' } },
      {
        session_check: {
          ...extensions.session_check,
          tools: Array.from({ length: 41 }, () => ({ name: 'tool', count: 1 })),
        },
      },
      { plan_limits: Array.from({ length: 101 }, () => extensions.plan_limits[0]) },
      { outside_totals: Array.from({ length: 501 }, () => extensions.outside_totals[0]) },
    ]) {
      expect(usageSyncBody.safeParse({ ...oldBody, ...extensions, ...bad }).success).toBe(false);
    }
  });

  it('lets a new server request one session check while preserving old replies', () => {
    const config = {
      name: 'usage',
      settings: { enabled: true, workspaces: [], orca_worktrees: false },
      status: {
        last_report_at: null,
        last_success_at: null,
        last_error: null,
        interval_ms: 300_000,
        records_total: 0,
        stale: false,
      },
    };
    expect(usageSyncConfigResponse.safeParse(config).success).toBe(true);
    expect(
      usageSyncConfigResponse.safeParse({
        ...config,
        settings: {
          ...config.settings,
          session_check: { client: 'codex', session_id: 'safe-session-1' },
        },
      }).success,
    ).toBe(true);
    expect(
      usageSyncConfigResponse.safeParse({
        ...config,
        settings: {
          ...config.settings,
          session_check: { client: 'codex', session_id: '/private/path' },
        },
      }).success,
    ).toBe(false);
  });
});
