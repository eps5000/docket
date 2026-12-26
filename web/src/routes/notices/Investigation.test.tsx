// @vitest-environment jsdom
import { queryKeys } from '../../lib/api';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import { render, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, it, expect } from 'vitest';
import type { NoticeRecord } from '@docket/shared';
import { NoticeDetail } from './NoticeDetail';

afterEach(cleanup);
const base: NoticeRecord = {
  id: 'sample',
  check: 'usage',
  kind: 'unexpected',
  state: 'look',
  role: 'planner',
  subject: 'usage',
  reason: 'not_clear',
  version: 1,
  started_at: '',
  last_seen_at: '',
  observed_at: '',
  ended_at: null,
  acknowledged_at: null,
  acknowledged_by: null,
  useful: null,
  bug_id: 'RCP-3',
  numbers: { share: 22, ticket: 17 },
  investigation_state: 'running',
};
type Reading = NonNullable<NoticeRecord['investigation']>;
function show(
  status: Reading['status'],
  answer: Reading['answer'] = null,
  used: number | null = null,
  record = base,
) {
  const n = { ...record, investigation: { status, answer, used, limit: 1000000 } };
  const client = new QueryClient();
  client.setQueryData([...queryKeys.notice(n.id), 'history'], { notice: n });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <NoticeDetail n={n} />
      </QueryClientProvider>
    </MemoryRouter>,
  ).container.textContent;
}
it('matches the running and unclear prototype sentences', () => {
  expect(show('running', null, 200000)).toContain(
    'RCP-17 used 22% of everything in the last 3 hours. Its log doesn’t show why, so one agent is looking into it. It has used 0.2M of its 1M tokens.',
  );
  expect(show('done', 'not_clear')).toContain(
    'RCP-17 used 22% of everything in the last 3 hours. Docket and one agent looked and couldn’t tell why. What they found is on RCP-3 for you to triage.',
  );
});
it.each([
  ['pending', 'waiting to start'],
  ['lost', 'lost contact'],
  ['never_started', 'never started'],
  ['stopped', 'was stopped'],
  ['failed', 'investigation failed'],
  ['done', 'No answer was recorded'],
  ['unavailable', 'Investigation status unavailable'],
] as const)('keeps %s explicit with the triage link', (status, word) => {
  const text = show(status);
  expect(text).toContain(word);
  expect(text).toContain('RCP-3');
});
it('distinguishes unavailable, zero, overshoot and missing attribution', () => {
  expect(show('running')).toContain('Token use unavailable');
  expect(show('running', null, 0)).toContain('0M of its 1M');
  expect(show('done', 'more_steps', 1200000)).toContain('1.2M');
  expect(show('running', null, 200000, { ...base, numbers: { share: 22 } })).toContain(
    'The planner used 22%',
  );
  expect(show('running', null, 200000, { ...base, numbers: undefined, role: null })).not.toContain(
    'RCP-17',
  );
});
it('keeps answers independent of state and separates missing from empty', () => {
  expect(show('running', 'more_steps')).toContain('More steps');
  expect(show('done', 'empty')).toContain('No usable answer');
  expect(show('done', 'unavailable')).toContain('Cause unavailable');
  expect(show('lost', 'more_steps')).toContain('More steps');
  expect(
    render(
      <MemoryRouter>
        <NoticeDetail n={base} />
      </MemoryRouter>,
    ).container.textContent,
  ).toContain('Investigation status unavailable');
});
it('leaves non-bug markup byte unchanged without a query client', async () => {
  const { ItemInvestigation } = await import('./Investigation');
  for (const type of ['Epic', 'Implementation', 'Release']) {
    const plain = render(<div>Sample</div>);
    const guarded = render(
      <div>
        Sample
        <ItemInvestigation item={{ type, id: 'RCP-7' }} />
      </div>,
    );
    expect(guarded.container.innerHTML).toBe(plain.container.innerHTML);
  }
});
