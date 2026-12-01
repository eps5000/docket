import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { CardActivity, CardActivityPart, CardGithub, GithubWorkflowRun } from '@docket/shared';
import { formatAge, formatClock, formatStamp, isoTitle } from '../../lib/format';

/** One piece of a line: "Orca 42s", "check-in 14:40", "producer next". */
function partText(part: CardActivityPart, now: Date): string {
  return [
    part.text,
    part.age ? formatAge(part.age, now) : null,
    part.clock ? formatClock(part.clock) : null,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The two lines, each as whole segments: the plain activity (or source and
 * age) first, then what follows it ("· 12m", "· check-in 14:40"). A segment
 * never breaks inside, so where a line is one row high (the map card) a
 * segment that doesn't fit drops whole, and Details still lists it.
 */
function Lines({ activity, now }: { activity: CardActivity; now: Date }) {
  const line1 = [
    activity.line1.text,
    activity.line1.age ? `· ${formatAge(activity.line1.age, now)}` : null,
  ].filter((t): t is string => t !== null);
  const line2 = activity.line2.map((part, i) => `${i > 0 ? '· ' : ''}${partText(part, now)}`);
  const segs = (texts: string[]) =>
    texts.map((text, i) => (
      <Fragment key={i}>
        {i > 0 && ' '}
        <span className="wa-seg">{text}</span>
      </Fragment>
    ));
  return (
    <>
      <span className="wa-heading" data-activity-line="1">
        {activity.live && <i className="wa-dot" aria-hidden="true" />}
        {segs(line1)}
      </span>
      {line2.length > 0 && (
        <span className="wa-action" data-activity-line="2">
          {segs(line2)}
        </span>
      )}
    </>
  );
}

/**
 * DKT-135 (UI_SPEC §5 "Activity lines"): the server's activity reading as two
 * lines below a card's identity and status. Line 1 is the action or wait (the
 * live mark only when the server saw the agent working); line 2 the source
 * and its age, then what happens next. Words carry the meaning; colour and
 * the mark only help scanning. The web formats times and never re-classifies.
 */
export function ActivityLines({
  activity,
  now = new Date(),
}: {
  activity: CardActivity;
  now?: Date;
}) {
  return (
    <span
      className={`work-activity wa-${activity.kind}`}
      data-work-activity={activity.kind}
      data-live={activity.live ? '' : undefined}
    >
      <Lines activity={activity} now={now} />
    </span>
  );
}

/**
 * A Work card or List row: the activity lines, then a linked PR's CI progress
 * when the agent isn't observed working (verified Live already says enough).
 */
export function WorkActivity({
  activity,
  github,
}: {
  activity: CardActivity | null | undefined;
  github?: CardGithub | null;
}) {
  const ci = activity?.live ? null : ciProgress(github);
  if (!activity && !ci) return null;
  const kind = activity?.kind ?? 'unknown';
  return (
    <span
      className={`work-activity wa-${kind}`}
      data-work-activity={kind}
      data-live={activity?.live ? '' : undefined}
    >
      {activity && <Lines activity={activity} now={new Date()} />}
      {ci && (
        <span className="wa-ci-progress" data-ci-progress="">
          {ci}
        </span>
      )}
    </span>
  );
}

/**
 * The evidence behind a card's activity lines (UI_SPEC §5): a labelled
 * Details button that opens by click, tap, Enter or Space and closes with
 * Escape (focus returns to it), a click outside, or the button again. Each
 * fact shows its source and exact time. It sits beside the card's own link
 * or button, never inside it.
 */
export function ActivityDetails({
  activity,
  subject,
  inline = false,
}: {
  activity: CardActivity;
  /** Whose evidence, for the accessible name: "RCP-17". */
  subject: string;
  /** On the item page the panel opens in the flow instead of over the map. */
  inline?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    }
  };
  const now = new Date();
  return (
    <div
      ref={root}
      className={`wa-details${inline ? ' inline' : ''}${open ? ' open' : ''}`}
      onKeyDown={onKeyDown}
    >
      <button
        ref={button}
        type="button"
        className="wa-details-btn"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Details: evidence for ${subject}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        Details
      </button>
      <div
        id={panelId}
        className="wa-details-panel"
        role="region"
        aria-label={`Activity evidence for ${subject}`}
        hidden={!open}
      >
        <dl>
          {activity.details.map((row, index) => (
            <div key={`${row.label}-${index}`} className="wa-detail">
              <dt>{row.label}</dt>
              <dd>
                {row.text}
                {row.at && (
                  <>
                    {' · '}
                    <time dateTime={row.at} title={isoTitle(row.at)}>
                      {formatStamp(row.at)} ({formatAge(row.at, now)})
                    </time>
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/** Fixed, owner-facing CI progress text from fresh PR facts and exact main runs. */
function ciProgress(github: CardGithub | null | undefined): string | null {
  if (!github) return null;
  if (github.stale) return 'CI out of date';
  if (github.state === 'merged') {
    const main = github.workflow_runs.find((run) => run.phase === 'main');
    if (!main) return 'Waiting for resulting-main CI evidence';
    if (main.status === 'pending') return 'Waiting for resulting-main CI';
    if (main.status === 'failed') return 'Resulting-main CI failed';
    return null;
  }
  if (github.state !== 'open') return null;
  if (github.checks_status === 'failed') return 'CI failed (PR checks)';
  if (github.checks_status === 'pending') return 'Waiting for CI (PR checks)';
  if (github.checks_status === 'passed') return 'Waiting for merge';
  return null;
}

const safeRepo = (repo: string) =>
  /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) &&
  !repo.split('/').some((part) => part === '.' || part === '..');

export function safeGithubPrUrl(repo: string, number: number): string | null {
  return safeRepo(repo) && Number.isSafeInteger(number) && number > 0
    ? `https://github.com/${repo}/pull/${number}`
    : null;
}

export function safeGithubBranchUrl(repo: string, branch: string): string | null {
  return safeRepo(repo) &&
    branch.length > 0 &&
    branch.length <= 255 &&
    !Array.from(branch).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
    ? `https://github.com/${repo}/tree/${branch.split('/').map(encodeURIComponent).join('/')}`
    : null;
}

export function safeGithubRunUrl(repo: string, runId: number, attempt: number): string | null {
  return safeRepo(repo) &&
    Number.isSafeInteger(runId) &&
    runId > 0 &&
    Number.isSafeInteger(attempt) &&
    attempt > 0
    ? `https://github.com/${repo}/actions/runs/${runId}/attempts/${attempt}`
    : null;
}

const PHASES = [
  ['pr_head', 'PR run'],
  ['combined', 'Combined'],
  ['main', 'Main'],
] as const;

/** Exact workflow links only for observed runs; all missing phases say Unknown. */
export function CiPhases({
  repo,
  runs,
  stale,
}: {
  repo: string;
  runs: readonly GithubWorkflowRun[];
  stale: boolean;
}) {
  return (
    <span className="wa-ci-phases">
      {PHASES.map(([phase, label]) => {
        const run = stale ? undefined : runs.find((entry) => entry.phase === phase);
        const url = run && safeGithubRunUrl(repo, run.run_id, run.attempt);
        return (
          <span key={phase} className="wa-ci-phase" data-ci-phase={phase}>
            {url ? (
              <a href={url} target="_blank" rel="noreferrer noopener">
                {label} · last observed {run.status} at {run.observed_at} (run {run.run_id}, attempt{' '}
                {run.attempt})<span className="sr"> (opens GitHub)</span>
              </a>
            ) : (
              <span>
                {label} · {stale ? 'Out of date' : 'Unknown'}
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}

/** Sibling of the whole-card item link, so no anchor is nested inside another. */
export function GithubCiLinks({ github }: { github: CardGithub | null | undefined }) {
  if (!github) return null;
  const pr = safeGithubPrUrl(github.repo, github.number);
  return (
    <div className="wa-ci" aria-label={`GitHub CI for ${github.item_id}`}>
      {pr ? (
        <>
          <a href={pr} target="_blank" rel="noreferrer noopener">
            {github.item_id} PR #{github.number}
            <span className="sr"> (opens GitHub)</span>
          </a>
          <a href={`${pr}/checks`} target="_blank" rel="noreferrer noopener">
            PR checks · {github.stale ? 'Out of date' : github.checks_status}
            <span className="sr"> (opens GitHub)</span>
          </a>
        </>
      ) : (
        <span>PR link unavailable</span>
      )}
      <CiPhases repo={github.repo} runs={github.workflow_runs} stale={github.stale} />
    </div>
  );
}
