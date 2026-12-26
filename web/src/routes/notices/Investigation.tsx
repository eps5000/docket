import { useQuery } from '@tanstack/react-query';
import { INVESTIGATION_WORDS as w, overviewNoticeWords, type NoticeRecord } from '@docket/shared';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { Callout } from '../../components/kit';

type Reading = NonNullable<NoticeRecord['investigation']>;
function conclusion(answer: Reading['answer'], done: boolean) {
  if (answer === null) return done ? w.noAnswer : '';
  if (answer === 'not_clear' || answer === 'empty' || answer === 'unavailable')
    return w.answers[answer];
  return w.found + w.answers[answer] + '.';
}

function cost({ used, limit, status }: Reading) {
  const max = limit / 1e6 + 'M';
  if (used === null) return w.noReading + max + w.tokens;
  return (status === 'running' ? w.used : w.last) + used / 1e6 + 'M' + w.of + max + w.tokens;
}

export function investigationWords(n: NoticeRecord, scope: string, bug = false) {
  const prior = overviewNoticeWords(n, scope);
  if (
    n.investigation_state === 'not_needed' ||
    (!n.investigation_state && !n.bug_id && !n.investigation)
  )
    return prior;
  const a = n.investigation;
  const id = n.bug_id;
  const triage = !bug && id ? w.triage + id + w.forTriage : '';
  if (!a) {
    const detail = n.investigation_state ? '' : prior.detail;
    return {
      title: prior.title,
      detail:
        [detail, w.status.unavailable].filter(Boolean).join(' ') +
        (id && detail.includes(id) ? '' : triage),
    };
  }
  const { status, answer, used, limit } = a;
  const share = n.numbers?.share;
  const ticket = n.numbers?.ticket;
  const project = id?.split('-')[0];
  const hasSubject = (ticket !== undefined && project) || n.role;
  const running = status === 'running';
  const unclear = status === 'done' && answer === 'not_clear';
  if (!bug && hasSubject && share !== undefined && id && (running || unclear)) {
    const text = overviewNoticeWords(
      {
        ...n,
        state: running ? 'agent' : 'unclear',
        numbers: { ...n.numbers, agent_used: used ?? undefined, agent_limit: limit },
      },
      project ?? 'all',
    );
    if (unclear) return { ...text, detail: text.detail + ' ' + cost(a) };
    if (used !== null)
      return {
        ...text,
        detail: [text.detail, conclusion(answer, false)].filter(Boolean).join(' '),
      };
  }
  const detail =
    [w.status[status], conclusion(answer, status === 'done'), cost(a)].filter(Boolean).join(' ') +
    triage;
  return { title: share !== undefined ? w.standout : prior.title, detail };
}

export function ItemInvestigation({ item }: { item: { type: string; id: string } }) {
  return item.type === 'Bug' ? <BugInvestigation id={item.id} /> : null;
}

function BugInvestigation({ id }: { id: string }) {
  const query = { scope: 'all', bug_id: id, limit: 1 };
  const result = useQuery({
    queryKey: queryKeys.notices(query),
    queryFn: () => apiClient['notices.list']({ query }),
    refetchInterval: (q) => (q.state.data?.notices[0]?.investigation ? 60000 : false),
  });
  const n = result.data?.notices[0];
  if (!n || n.bug_id !== id || n.investigation_state === 'not_needed') return null;
  return (
    <Callout tone="info">
      <p>{investigationWords(n, 'all', true).detail}</p>
    </Callout>
  );
}
