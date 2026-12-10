import {
  workResponse,
  WORK_CHECKS,
  WORK_QUICK,
  WORK_TYPES,
  type WorkResponse,
} from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { NOW } from '../us1-helpers.js';
import { TestClock } from '../helpers.js';
import { createTestServer, type TestServer } from './harness.js';

let server: TestServer;

beforeEach(() => {
  server = createTestServer({ clock: new TestClock(new Date(NOW)) });
  loadSampleSeed(server.runtime.db, {
    now: server.clock.now(),
    docsDir: server.runtime.config.paths.docs,
  });
});

afterEach(async () => {
  await server.cleanup();
});

async function work(query = ''): Promise<WorkResponse> {
  const response = await server.request(`/api/work${query ? `?${query}` : ''}`);
  expect(response.status, query).toBe(200);
  return workResponse.parse(await response.json());
}

const ids = (view: WorkResponse) => view.items.map((item) => item.id);

function expectedMatches(
  ticketView: WorkResponse,
  epicView: WorkResponse,
  includeDoneEpics = false,
) {
  const openEpics = new Set(
    epicView.epics
      .filter((epic) => includeDoneEpics || epic.status !== 'done')
      .map((epic) => epic.id),
  );
  const counts = new Map<string, number>();
  const loose: string[] = [];
  for (const item of ticketView.items) {
    if (!item.epic) loose.push(item.id);
    else if (openEpics.has(item.epic)) counts.set(item.epic, (counts.get(item.epic) ?? 0) + 1);
  }
  return { counts, loose };
}

describe('DKT-378 Work epic filter target', () => {
  it('keeps the old response for omitted and explicit items targets; the default epic target keeps every ticket and epic', async () => {
    const before = await work();
    expect(await work('filter_target=items')).toEqual(before);

    const targeted = await work('filter_target=epics');
    expect(ids(targeted)).toEqual(ids(before));
    expect(targeted.epics).toEqual(before.epics);
    expect(targeted.epics.every((epic) => !('matched' in epic))).toBe(true);
    expect(targeted.filter_counts.quick.active).toBe(
      before.epics.filter((epic) => epic.status !== 'done').length,
    );
    expect(targeted).not.toHaveProperty('loose_matched');
  });

  it('matches each quick key, narrowing check and type on tickets while the board keeps its full scope', async () => {
    const wholeBoard = await work();
    const cases = [
      ...WORK_QUICK.filter((key) => key !== 'active').map((key) => `quick=${key}`),
      ...WORK_CHECKS.map((key) => `quick=active&has=${key}`),
      ...WORK_TYPES.map((type) => `quick=active&type=${type}`),
      'quick=blocked&has=for_you',
    ];
    for (const query of cases) {
      const ticketView = await work(query);
      const targeted = await work(`filter_target=epics&${query}`);
      const board = query.includes('has=archived') ? await work('has=archived') : wholeBoard;
      expect(ids(targeted), query).toEqual(ids(board));

      const { counts, loose } = expectedMatches(ticketView, wholeBoard);
      expect(
        targeted.epics.map((epic) => [
          epic.id,
          (epic as typeof epic & { matched?: number }).matched,
        ]),
        query,
      ).toEqual(
        wholeBoard.epics
          .filter((epic) => counts.has(epic.id))
          .map((epic) => [epic.id, counts.get(epic.id)]),
      );
      if (loose.length) {
        expect(targeted, query).toMatchObject({
          loose_matched: { count: loose.length, ids: loose.slice(0, 3) },
        });
      } else expect(targeted, query).not.toHaveProperty('loose_matched');
      const expectedCount = counts.size + Number(loose.length > 0);
      if (query.startsWith('quick=') && !query.includes('&')) {
        const key = query.slice('quick='.length) as (typeof WORK_QUICK)[number];
        expect(targeted.filter_counts.quick[key], query).toBe(expectedCount);
      }
      if (query.includes('has=')) {
        const key = query.split('has=')[1]! as (typeof WORK_CHECKS)[number];
        expect(targeted.filter_counts.has[key], query).toBe(expectedCount);
      }
      if (query.includes('type=')) {
        const type = query.split('type=')[1]! as (typeof WORK_TYPES)[number];
        expect(targeted.filter_counts.types?.[type], query).toBe(expectedCount);
      }
    }
  });

  it('facets every quick, check and type count with the selected check still applied', async () => {
    const wholeBoard = await work();
    const targeted = await work('filter_target=epics&quick=active&has=for_you');
    const count = async (query: string) => {
      const { counts, loose } = expectedMatches(await work(query), wholeBoard);
      return counts.size + Number(loose.length > 0);
    };
    for (const quick of WORK_QUICK) {
      expect(targeted.filter_counts.quick[quick], quick).toBe(
        await count(`quick=${quick}&has=for_you`),
      );
    }
    for (const key of WORK_CHECKS) {
      const checks = key === 'for_you' ? 'for_you' : `for_you,${key}`;
      expect(targeted.filter_counts.has[key], key).toBe(await count(`quick=active&has=${checks}`));
    }
    for (const type of WORK_TYPES) {
      expect(targeted.filter_counts.types?.[type], type).toBe(
        await count(`quick=active&has=for_you&type=${type}`),
      );
    }
  });

  it('keeps project, label and epic scope for tickets and includes canceled only when asked', async () => {
    for (const scope of ['scope=RCP&label=ui-refresh', 'scope=RCP&epic=RCP-2']) {
      const targeted = await work(`filter_target=epics&quick=blocked&${scope}`);
      expect(ids(targeted), scope).toEqual(ids(await work(scope)));
    }
    server.runtime.db.sqlite
      .prepare("UPDATE items SET status = 'canceled' WHERE id = 'RCP-27'")
      .run();
    const withoutCanceled = await work('filter_target=epics&quick=blocked');
    expect(ids(withoutCanceled)).not.toContain('RCP-27');
    const withCanceled = await work('filter_target=epics&quick=blocked&show=canceled');
    expect(ids(withCanceled)).toContain('RCP-27');
    expect(ids(withCanceled)).toEqual(ids(await work('show=done,canceled')));
  });

  it('allows done tickets to match and returns their epic regardless of its status', async () => {
    const ticketView = await work('has=deferred_review&show=done');
    const doneTicket = ticketView.items.find((item) => item.status === 'done' && item.epic);
    expect(doneTicket).toBeDefined();
    server.runtime.db.sqlite
      .prepare("UPDATE items SET status = 'done' WHERE id = ?")
      .run(doneTicket!.epic);

    const targeted = await work('filter_target=epics&has=deferred_review&show=done');
    expect(ids(targeted)).toEqual(ids(await work('show=done')));
    expect(targeted.epics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: doneTicket!.epic, status: 'done', matched: 1 }),
      ]),
    );
  });
});
