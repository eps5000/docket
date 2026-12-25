import { NOTICE_PAGE as pageWords } from '@docket/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  NOTICE_ACTION_WORDS as words,
  NOTICE_KIND_WORDS,
  overviewNoticeWords,
  overviewHealthWords,
  type NoticeRecord,
  type NoticeHealth,
} from '@docket/shared';
import { Button, Callout, Chip, ErrorState, Icon } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';

// The query can outlive the component that started it. Associate the time
// with the cached error without replacing ApiError or retaining old failures.
const failureStarts = new WeakMap<Error, number>();

async function readPage(query: { scope: string; limit: number; cursor?: string }) {
  const started = Date.now();
  try {
    const page = await apiClient['notices.list']({ query });
    return { page, started };
  } catch (error) {
    if (error instanceof Error) failureStarts.set(error, started);
    throw error;
  }
}

export function useOverviewNotices(scope: string, enabled: boolean) {
  const query = { scope, limit: 5 };
  const result = useQuery({
    queryKey: [...queryKeys.notices(query), 'overview'],
    enabled,
    refetchInterval: 60000,
    queryFn: async () => {
      const { page: first, started } = await readPage(query);
      const active = (n: NoticeRecord) => !n.ended_at && !n.acknowledged_at;
      const notices = first.notices.filter(active);
      let page = first;
      // Spells are newest first and cannot overlap. Only gaps can
      // precede the newest spell, and Health tells us about an open gap.
      let sawSpell = first.notices.some((n) => n.kind !== 'missing');
      while (
        page.next_cursor &&
        (!sawSpell ||
          (first.health?.state === 'miss' && !notices.some((n) => n.kind === 'missing')))
      ) {
        page = (await readPage({ ...query, cursor: page.next_cursor })).page;
        sawSpell ||= page.notices.some((n) => n.kind !== 'missing');
        notices.push(...page.notices.filter(active));
      }
      return { notices, health: first.health, started };
    },
  });
  const health = result.isError ? undefined : result.data?.health;
  const started = result.isError
    ? (failureStarts.get(result.error) ?? result.errorUpdatedAt)
    : result.data?.started;
  return {
    notices: result.data?.notices ?? [],
    health,
    started,
    now: result.dataUpdatedAt,
  };
}

export function UsageHealth({
  health,
  now,
  started,
}: {
  health?: NoticeHealth;
  now: number;
  started: number;
}) {
  const text = overviewHealthWords(health, now, started);
  if (health?.state !== 'off')
    return (
      <>
        {text} · <Link to={paths.notices()}>{pageWords.title}</Link>
      </>
    );
  const split = text.indexOf('. ') + 2;
  return (
    <>
      {text.slice(0, split)}
      <Link to={paths.settings()}>{text.slice(split)}</Link>
    </>
  );
}
type Answer = { notice: NoticeRecord; action: 'acknowledge' | 'undo' | boolean };
export function answer({ notice, action }: Answer) {
  const params = { id: notice.id };
  const body = { expected_version: notice.version, idempotency_key: crypto.randomUUID() };
  return typeof action === 'boolean'
    ? apiClient['notices.useful']({ params, body: { ...body, useful: action } })
    : apiClient[action === 'undo' ? 'notices.undo' : 'notices.acknowledge']({ params, body });
}

export function canAcknowledge(n: NoticeRecord) {
  return (
    n.kind !== 'missing' && n.state !== 'agent' && !(n.state === 'look' && n.numbers?.pending === 1)
  );
}
export function NoticeLines({ notices, scope }: { notices: NoticeRecord[]; scope: string }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [undo, setUndo] = useState<NoticeRecord>();
  const [details, setDetails] = useState<string>();
  const mutation = useMutation({
    mutationFn: answer,
    onSuccess: ({ notice }, { action }) => {
      if (action === 'acknowledge') setUndo(notice);
      if (action === 'undo') setUndo(undefined);
    },
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.family('notices') }),
  });
  function send(notice: NoticeRecord, action: Answer['action']) {
    if (mutation.isPending) return;
    if (typeof action !== 'boolean')
      document.getElementById('overview-heading')?.focus({ preventScroll: true });
    mutation.mutate({ notice, action });
  }
  const main =
    notices.find((n) => n.kind === 'unexpected') ?? notices.find((n) => n.kind === 'expected');
  const gap = notices.find((n) => n.kind === 'missing');
  return (
    <div aria-live="polite">
      {[main, gap].map((n) => {
        if (!n) return null;
        const { title, detail } = overviewNoticeWords(n, scope);
        const [before, after] = n.bug_id ? detail.split(n.bug_id) : [detail];
        const kind = NOTICE_KIND_WORDS[n.kind];
        const expanded = details === n.id;
        return (
          <section key={n.id} data-notice={n.state} aria-label={kind + ' · ' + title}>
            <Callout className="ov-notice" tone={n.kind === 'expected' ? 'info' : 'warn'}>
              <Icon
                name={
                  n.kind === 'missing' ? 'question' : n.kind === 'unexpected' ? 'warning' : 'clock'
                }
              />
              <p>
                <Chip
                  kind={n.kind === 'missing' ? 'neutral' : n.kind === 'expected' ? 'info' : 'warn'}
                >
                  {kind}
                </Chip>{' '}
                <strong>{title}</strong> {before}
                {n.bug_id && after !== undefined && (
                  <>
                    <Link to={paths.item(n.bug_id)}>{n.bug_id}</Link>
                    {after}
                  </>
                )}
              </p>
              <div className="row">
                <Link to={paths.notices(n.id)}>{pageWords.title}</Link>
                {n.kind === 'missing' ? (
                  <Button size="sm" onClick={() => navigate(paths.settings())}>
                    {words.fix}
                  </Button>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-expanded={expanded}
                      onClick={() => setDetails(expanded ? undefined : n.id)}
                    >
                      {words.details}
                    </Button>
                    {canAcknowledge(n) && (
                      <Button
                        size="sm"
                        aria-disabled={mutation.isPending}
                        onClick={() => send(n, 'acknowledge')}
                      >
                        {words.acknowledge}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </Callout>
            {expanded && (
              <div className="row" role="group" aria-label={words.usefulPrompt}>
                {words.usefulPrompt}
                {[true, false].map((value) => (
                  <Button
                    key={String(value)}
                    size="sm"
                    aria-pressed={n.useful === value}
                    aria-disabled={mutation.isPending}
                    onClick={() => send(n, value)}
                  >
                    {value ? words.useful : words.notUseful}
                  </Button>
                ))}
              </div>
            )}
          </section>
        );
      })}
      {undo && (
        <div className="row" role="status">
          {words.acknowledged}
          <Button size="sm" aria-disabled={mutation.isPending} onClick={() => send(undo, 'undo')}>
            {words.undo}
          </Button>
        </div>
      )}
      {mutation.isError && <ErrorState error={mutation.error} />}
    </div>
  );
}
