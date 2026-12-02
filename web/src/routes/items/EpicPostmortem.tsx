import { Link } from 'react-router';
import {
  midflightReasonWords,
  type EpicPostmortem as Postmortem,
  type ItemDetailResponse,
  type PostmortemLesson,
} from '@docket/shared';
import { Chip, Section, type ChipKind } from '../../components/kit';
import { paths } from '../../lib/paths';

/**
 * The epic postmortem (DKT-60 FR-403–FR-405; UI_SPEC §6.3 Postmortem): on an
 * epic's Release tab once it started. The mid-flight counts and planning
 * misses from the record, the signals Docket counted, up to 5 lessons each
 * with its cause step, tags, evidence, route and proposal state (a lesson
 * whose evidence names an earlier epic's lessons is marked recurring), and
 * each planning miss's answer. Not written yet, it says the Release waits.
 * Always words, never colour alone.
 */
export function EpicPostmortem({ data }: { data: ItemDetailResponse }) {
  const pm = data.epic_postmortem;
  if (pm === undefined) return null;
  const releaseStatus = data.epic_release?.on === 'epic' ? data.item.status : data.release?.status;
  const releaseOpen = releaseStatus === 'progress' || releaseStatus === 'review';
  return (
    <Section sectionKey="postmortem" title="Postmortem" summary={summaryText(pm, releaseOpen)}>
      {pm ? (
        <PostmortemBody pm={pm} project={data.item.project} />
      ) : (
        <p className="src" data-postmortem="unset" style={{ margin: 0 }}>
          The producer writes this during the Release run. The Release waits for it.
        </p>
      )}
    </Section>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summaryText(pm: Postmortem | null, releaseOpen: boolean): string {
  if (!pm) return `Not written yet${releaseOpen ? ' · holding the Release' : ''}`;
  if (pm.lessons.length === 0 && pm.answers.length === 0 && !pm.unanswered?.length)
    return 'Nothing to report';
  const answered = (pm.planning_misses?.length ?? 0) - (pm.unanswered?.length ?? 0);
  return [
    plural(pm.lessons.length, 'lesson'),
    `${plural(answered, 'planning miss', 'planning misses')} answered`,
    ...(pm.unanswered?.length ? [`${pm.unanswered.length} not answered`] : []),
  ].join(' · ');
}

function ItemLink({ id }: { id: string }) {
  return (
    <Link to={paths.item(id)} className="mono">
      {id}
    </Link>
  );
}

function PostmortemBody({ pm, project }: { pm: Postmortem; project: string }) {
  const counts = Object.entries(pm.midflight).filter(([, n]) => n > 0);
  const signals = Object.entries(pm.signals);
  const misses = pm.planning_misses ?? [];
  const unanswered = new Set(pm.unanswered ?? []);
  const answerOf = new Map(pm.answers.map((a) => [a.item, a]));
  const named = new Map<string, number>();
  pm.lessons.forEach((l, i) => l.evidence.forEach((k) => named.has(k) || named.set(k, i + 1)));
  return (
    <div className="pm" data-postmortem="set">
      <div className="src" data-pm-midflight="">
        <b>Mid-flight:</b>{' '}
        {counts.length
          ? counts
              .map(
                ([r, n]) => `${n} ${r === 'none' ? 'without a reason' : midflightReasonWords(r)}`,
              )
              .join(' · ')
          : 'nothing added after it started'}
      </div>
      <div className="src" data-pm-signals="">
        <b>Signals:</b> {plural(pm.coverage_gaps, 'coverage-gap bug')}
        {signals.map(([k, n]) => ` · ${signalWords(k)} ${n}`).join('')}
      </div>
      <h4 className="pm-h">Lessons</h4>
      {pm.lessons.length ? (
        <ol className="pm-lessons">
          {pm.lessons.map((l) => (
            <LessonRow key={l.id} lesson={l} project={project} />
          ))}
        </ol>
      ) : (
        <p className="src" style={{ margin: 0 }}>
          No lessons.
        </p>
      )}
      {misses.length > 0 && (
        <>
          <h4 className="pm-h">Planning-miss answers</h4>
          <ul className="pm-answers">
            {misses.map((m) => {
              const a = answerOf.get(m.item);
              const lesson = a?.lesson ?? named.get(m.item);
              return (
                <li key={m.item} data-pm-answer={unanswered.has(m.item) ? 'none' : 'answered'}>
                  <ItemLink id={m.item} /> <span className="src">{m.note}</span>
                  <div className={unanswered.has(m.item) ? 'src pm-warn' : 'src'}>
                    {unanswered.has(m.item)
                      ? 'Not answered yet'
                      : a?.reason
                        ? a.reason
                        : `Covered by lesson ${lesson}`}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/** `refusals.lead_held` → "refused claims (lead held)"; `parked_hours` → "parked hours". */
function signalWords(key: string): string {
  const [head, rest] = key.split('.');
  if (head === 'refusals') return `refused claims (${(rest ?? '').replace(/_/g, ' ')})`;
  return key.replace(/_/g, ' ');
}

const TARGET_WORDS: Record<string, string> = {
  workflow: 'Workflow notes',
  agents_block: 'the AGENTS block',
};
const targetWords = (t: string) =>
  TARGET_WORDS[t] ?? (t.startsWith('skill:') ? `the ${t.slice(6)} skill` : t);

const STATE_TONE: Record<string, ChipKind> = { approved: 'ok', declined: 'bad', pending: 'warn' };
const stateWords = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function LessonRow({ lesson: l, project }: { lesson: PostmortemLesson; project: string }) {
  return (
    <li data-lesson={l.route} data-recurring={l.recurring ? 'yes' : undefined}>
      <span>{l.text}</span>
      <div className="pm-meta">
        <Chip title="Where the problem started">{l.cause_step.replace(/_/g, ' ')}</Chip>
        {l.tags.map((t) => (
          <Chip key={t} kind="info">
            {t}
          </Chip>
        ))}
        {l.evidence.length > 0 && (
          <span className="src">
            Evidence:{' '}
            {l.evidence.map((k, i) => (
              <span key={k}>
                {i > 0 && ', '}
                <ItemLink id={k} />
              </span>
            ))}
          </span>
        )}
      </div>
      <div className="src">
        {l.route === 'note' ? (
          'Kept as a note'
        ) : l.proposal_target === 'ticket' && l.proposal_id ? (
          <>
            Proposed to {project}: amendment ticket <ItemLink id={l.proposal_id} />{' '}
            {l.proposal_state && <Chip>{l.proposal_state}</Chip>}
          </>
        ) : (
          <>
            Proposed to {project}: {targetWords(l.proposal_target ?? 'a file')}{' '}
            <Link
              to={paths.agentFiles({
                project,
                ...(l.proposal_target ? { file: l.proposal_target } : {}),
              })}
            >
              <Chip kind={STATE_TONE[l.proposal_state ?? ''] ?? 'neutral'}>
                {l.proposal_state ? stateWords(l.proposal_state) : 'Not found'}
              </Chip>
            </Link>
          </>
        )}
        {l.recurring && (
          <span data-pm-recurring="">
            {' · '}Recurring · also in{' '}
            {(l.recurring_in ?? []).map((k, i) => (
              <span key={k}>
                {i > 0 && ', '}
                <ItemLink id={k} />
              </span>
            ))}
          </span>
        )}
      </div>
    </li>
  );
}
