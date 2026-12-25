import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { investigationWords } from './Investigation';
import { NOTICE_PAGE as w, type NoticeEvidence, type NoticeRecord } from '@docket/shared';
import { Link } from 'react-router';
import { paths } from '../../lib/paths';
import { NoticeChart, Table, number } from './NoticeChart';

const date = (at: number | null) =>
  at != null && Number.isFinite(at) ? new Date(at).toLocaleString() : w.unavailable;
const percent = (n: number | null | undefined) => (n == null ? w.unavailable : number(n) + '%');
function Busy({ d }: { d?: NoticeEvidence }) {
  return (
    <>
      <h3>{w.changed}</h3>
      {d?.current || d?.typical ? (
        <Table
          title={w.changed}
          columns={[w.metric, w.window, w.typical]}
          rows={[
            ...[w.tickets, w.people, w.per, w.context].map((label, i) => [
              label,
              number(d.current?.[i]),
              number(d.typical?.[i]),
            ]),
            [w.finished, w.unavailable, w.comparison],
          ]}
        />
      ) : (
        <p>{w.unavailable}</p>
      )}
      <h3>{w.most}</h3>
      {d?.leaders?.length ? (
        <Table
          title={w.most}
          columns={[w.label, w.tokens, w.share]}
          rows={d.leaders.map(([name, tokens, share]) => [
            /^[A-Z0-9]+-\d+$/.test(name) ? (
              <Link to={paths.item(name)}>{name}</Link>
            ) : name === 'outside' ? (
              w.outside
            ) : name === 'other' ? (
              w.other
            ) : (
              name.slice(0, 1).toUpperCase() + name.slice(1)
            ),
            number(tokens),
            percent(share),
          ])}
        />
      ) : (
        <p>{d?.leaders ? w.none : w.unavailable}</p>
      )}
      <h3>{w.limits}</h3>
      {d?.limits?.length ? (
        d.limits.map((l) => {
          const label =
            (l.provider === 'codex' ? w.codex : w.claude) +
            ' ' +
            l.account +
            ' · ' +
            (l.minutes === 10080 ? w.weekly : l.minutes + w.minutes);
          const title = l.provider === 'codex' && l.minutes === 10080 ? w.limit : label;
          return (
            <div key={label}>
              <NoticeChart title={title} unit={w.used} points={l.series} marks={d.marks} />
              <Table
                title={label}
                columns={[w.limitName, w.now, w.window, w.busy, w.pace, w.reset]}
                rows={[
                  [
                    label,
                    percent(l.series.find(([at]) => at === d.at)?.[1]),
                    number(l.rise),
                    number(l.busy),
                    date(l.full),
                    date(l.reset),
                  ],
                ]}
              />
            </div>
          );
        })
      ) : (
        <p>{d?.limits ? w.none : w.unavailable}</p>
      )}
    </>
  );
}

function Session({ n, d }: { n: NoticeRecord; d?: NoticeEvidence }) {
  const s = d?.session;
  const context = s?.steps && s.tokens != null ? s.tokens / s.steps : null;
  return (
    <>
      {s ? (
        <Table
          title={w.session}
          columns={[w.metric, w.session, w.usual]}
          rows={[
            [
              w.sessionTokens,
              number(s.tokens),
              s.p99 == null ? w.unavailable : w.prior + number(s.p99) + w.percentile,
            ],
            [w.steps, number(s.steps), number(d?.typical?.[2])],
            [w.context, number(context), number(d?.typical?.[3])],
            [w.shortened, w.unavailable, w.comparison],
          ]}
        />
      ) : (
        <p>
          {w.session} · {w.unavailable}
        </p>
      )}
      <h3>{w.checked}</h3>
      {s?.checks ? (
        <Table
          title={w.checked}
          columns={[w.metric, w.found, w.wrong]}
          rows={w.checks.map((label, i) => {
            const pair = s.checks?.[i];
            return [
              label,
              pair ? number(pair[0]) + (i === 2 ? w.bytes : '') : w.unavailable,
              pair ? (pair[1] ? w.yes : w.no) : w.unknown,
            ];
          })}
        />
      ) : (
        <p>{w.unavailable}</p>
      )}
      <h3>{w.done}</h3>
      {n.bug_id?.trim() ? <Link to={paths.item(n.bug_id)}>{n.bug_id}</Link> : w.unavailable}
      <h3>{w.earlier}</h3>
      <NoticeChart
        title={w.usage}
        points={d?.earlier}
        baseline={w.busy}
        unit={w.tokens}
        marks={d?.marks}
      />
    </>
  );
}

// The agent's note and usage uploads need not change the notice version.
// Observe the page's existing history query while the detail is open.
function InvestigationRefresh({ id }: { id: string }) {
  useQuery({
    queryKey: [...queryKeys.notice(id), 'history'],
    queryFn: () => apiClient['notices.read']({ params: { id }, query: { detail: 'history' } }),
    refetchOnMount: false,
    refetchInterval: 60000,
  });
  return null;
}

export function NoticeDetail({ n }: { n: NoticeRecord & { detail?: NoticeEvidence } }) {
  const d = n.detail;
  const missing = n.kind === 'missing';
  const one = !!d?.session || n.numbers?.share !== undefined || n.state === 'outside';
  const why = missing ? '' : investigationWords(n, 'all').detail;
  return (
    <div className="notice-detail">
      {n.investigation && <InvestigationRefresh id={n.id} />}
      {one ? (
        <NoticeChart
          title={n.role === 'coordinator' ? w.coordinator : w.context}
          points={d?.session?.series}
          baseline={w.typicalLine}
          unit={w.tokens}
          marks={d?.marks}
        />
      ) : (
        <NoticeChart
          title={w.usage}
          points={d?.usage}
          baseline={w.busy}
          unit={w.tokens}
          marks={d?.marks}
        />
      )}
      <h3>{missing || one ? w.happened : w.why}</h3>
      <p>
        {missing
          ? w.missing +
            ' · ' +
            date(Date.parse(n.started_at)) +
            w.to +
            (n.ended_at === null ? w.running : date(Date.parse(n.ended_at)))
          : why || w.unavailable}
      </p>
      {!missing && (one ? <Session n={n} d={d} /> : <Busy d={d} />)}
    </div>
  );
}
