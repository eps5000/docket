/**
 * DKT-108: a fake host updater for the Update UI's e2e spec. It does what the
 * real one (`tools/docket-deploy serve`, DKT-106) does over Docket's HTTP
 * API: reports its presence and the newer releases it found, polls
 * `GET /api/updater/next` for the owner's request, and reports each stage and
 * the outcome to `POST /api/updater/report` (BUILD_SPEC §5.50). It changes
 * nothing on the host. Every version and backup name here is made up.
 */
import type { APIRequestContext } from '@playwright/test';
import { expect } from '@playwright/test';

type Rec = Record<string, unknown>;

export const FAKE_UPDATER = { version: '0.1.0', host: 'windows' } as const;

/** A release far above any build's version, so it is always newer than the running one. */
export const FAKE_RELEASE = {
  version: '99.0.0',
  notes_url: 'https://github.com/example/docket/releases/tag/v99.0.0',
} as const;

export class FakeUpdater {
  private seq = new Map<string, number>();

  constructor(private readonly request: APIRequestContext) {}

  /** One report; every report records presence. */
  async report(body: Rec = {}): Promise<Rec> {
    const res = await this.request.post('/api/updater/report', {
      data: { updater: FAKE_UPDATER, ...body },
    });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as Rec;
  }

  /** Presence plus a release check that found `releases`. */
  async found(releases: Rec[] = [FAKE_RELEASE]): Promise<void> {
    await this.report({ available: releases, check: { at: new Date().toISOString(), ok: true } });
  }

  /** The owner's pending request, as the updater's poll sees it. */
  async next(): Promise<{ id: string; version: string; when: 'quiet' | 'now' }> {
    const res = await this.request.get('/api/updater/next');
    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as {
      request: { id: string; version: string; when: 'quiet' | 'now' } | null;
    };
    expect(body.request, 'a pending request').not.toBeNull();
    return body.request!;
  }

  /** A stage report for the attempt (`attempt_id` is the request ID). */
  async stage(
    req: { id: string; version: string; when?: 'quiet' | 'now' },
    stage: string,
    state: 'running' | 'passed' | 'failed' | 'skipped' | 'held',
    extra: Rec = {},
  ): Promise<Rec> {
    const seq = (this.seq.get(req.id) ?? 0) + 1;
    this.seq.set(req.id, seq);
    return this.report({
      attempt_id: req.id,
      version: req.version,
      ...(req.when ? { when: req.when } : {}),
      seq,
      stage,
      state,
      ...extra,
    });
  }
}
