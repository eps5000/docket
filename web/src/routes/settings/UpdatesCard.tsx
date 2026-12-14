import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { compareSemver, SEMVER_RE } from '@docket/shared';
import type { UpdaterStatusResponse } from '@docket/shared';
import { Button, Card, Chip, Skeleton, type ChipKind } from '../../components/kit';
import { QueryState } from '../../app/QueryState';
import { formatAgo, formatStamp, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { attemptRunning, OUTCOME_CHIP, setUpdateDialog, useUpdater } from './updateModel';
import './updates.css';

/** How to install or start the updater (`tools/docket-deploy`, the same way as docket-sync). */
export const UPDATER_STEPS = [
  {
    text: 'From a Docket checkout on this computer, install the updater. On Windows it runs as a Scheduled Task for your user, like docket-sync.',
    code: 'powershell -NoProfile -ExecutionPolicy Bypass -File .\\tools\\docket-deploy\\manage.ps1 -Action Install',
  },
  {
    text: 'On Linux, install it as a systemd service instead, as a user in the docker group.',
    code: 'sh tools/docket-deploy/linux/install.sh',
  },
  {
    text: 'Check it. It reports here within a minute.',
    code: 'powershell -NoProfile -ExecutionPolicy Bypass -File .\\tools\\docket-deploy\\manage.ps1 -Action Verify',
  },
] as const;

/** Updating the updater itself: there is no self-update, so pull and install again. */
export const UPDATER_UPGRADE =
  'git pull; powershell -NoProfile -ExecutionPolicy Bypass -File .\\tools\\docket-deploy\\manage.ps1 -Action Install';

const HOST_TEXT = { windows: 'Windows', linux: 'Linux', other: 'this computer' } as const;

type UpdaterState = 'connected' | 'not_connected' | 'not_installed';

const UPDATER_STATUS: Record<UpdaterState, { kind: ChipKind; label: string }> = {
  connected: { kind: 'ok', label: '✓ Connected' },
  not_connected: { kind: 'warn', label: 'Not connected' },
  not_installed: { kind: 'neutral', label: 'Not installed' },
};

export function updaterState(d: UpdaterStatusResponse): UpdaterState {
  if (!d.updater) return 'not_installed';
  return d.updater.connected ? 'connected' : 'not_connected';
}

/**
 * Why *Update…* is disabled, as visible text (UI_SPEC §6.7f), or null when it
 * can run. `upgrade` marks a release that needs a newer updater.
 */
export function updateBlocker(d: UpdaterStatusResponse): { text: string; upgrade?: true } | null {
  if (d.request?.state === 'pending') {
    return { text: `An update to ${d.request.version} is waiting for the updater to start.` };
  }
  if (attemptRunning(d.attempt)) return { text: `The update to ${d.attempt.version} is running.` };
  if (!d.newest) return { text: 'Nothing newer is available.' };
  if (!d.updater?.connected) {
    return {
      text: d.updater
        ? 'The updater on this computer isn’t connected, so Docket can’t update. Start it with the steps below.'
        : 'No updater is installed, so Docket can’t update. Install it with the steps below.',
    };
  }
  const min = d.newest.min_updater;
  if (
    min &&
    SEMVER_RE.test(min) &&
    SEMVER_RE.test(d.updater.version) &&
    compareSemver(min, d.updater.version) > 0
  ) {
    return {
      text: `Docket ${d.newest.version} needs updater ${min} or later; this computer has ${d.updater.version}. Update the updater first.`,
      upgrade: true,
    };
  }
  return null;
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </>
  );
}

function UpdatesBody({ d }: { d: UpdaterStatusResponse }) {
  const state = updaterState(d);
  const status = UPDATER_STATUS[state];
  const blocker = updateBlocker(d);
  const { attempt, request, check, updater } = d;
  const docketWork = (d.finished_work ?? []).filter(
    (group) => group.kind === 'docket' || (!group.kind && group.project === 'DKT'),
  );
  const recentWork = (d.finished_work ?? []).filter(
    (group) => group.kind === 'recent' || (!group.kind && group.project !== 'DKT'),
  );
  const workGroups = (groups: typeof docketWork) =>
    groups.map((group) => (
      <div key={group.project}>
        <h5>
          {group.project} ({group.total})
        </h5>
        <ul>
          {group.items.map((item) => (
            <li key={item.id}>
              <Link to={paths.item(item.id)}>
                {item.id} {item.title}
              </Link>
            </li>
          ))}
        </ul>
        {group.total > group.items.length && (
          <p className="src">Latest {group.items.length} shown.</p>
        )}
      </div>
    ));
  return (
    <>
      <dl className="kv" data-updater={state}>
        <Row term="Running version">
          <span data-update-running="">Docket {d.running.version}</span>
        </Row>
        <Row term="Newest version">
          {d.newest ? (
            <span data-update-newest="">
              Docket {d.newest.version} ·{' '}
              <a href={d.newest.notes_url} target="_blank" rel="noreferrer">
                What’s new
              </a>
            </span>
          ) : (
            <span data-update-newest="">Docket is up to date.</span>
          )}
        </Row>
        <Row term="Updater">
          <Chip kind={status.kind}>{status.label}</Chip>
          <div className="src" data-updater-text="">
            {state === 'connected' && updater && (
              <>
                Last seen{' '}
                <span title={isoTitle(updater.last_seen_at)}>
                  {formatAgo(updater.last_seen_at)}
                </span>{' '}
                · updater {updater.version} on {HOST_TEXT[updater.host]}
              </>
            )}
            {state === 'not_connected' &&
              'The updater on this computer hasn’t reported in the last 3 minutes.'}
            {state === 'not_installed' && 'No updater has reported to this Docket yet.'}
          </div>
        </Row>
        <Row term="Last check">
          {check ? (
            <span data-update-check={check.ok ? 'ok' : 'failed'}>
              {check.ok ? '' : `Couldn’t check: ${check.error ?? 'unknown error'} · `}
              <span title={isoTitle(check.at)}>{formatAgo(check.at)}</span>
            </span>
          ) : (
            'Never'
          )}
        </Row>
        <Row term="Last attempt">
          {attempt ? (
            <span className="upd-last" data-update-last={attempt.outcome ?? 'running'}>
              Docket {attempt.version}
              {attempt.requested_at && (
                <span className="src">
                  {' '}
                  · requested{' '}
                  <span title={isoTitle(attempt.requested_at)}>
                    {formatStamp(attempt.requested_at)}
                  </span>
                </span>
              )}
              {attempt.finished_at && (
                <span className="src">
                  {' '}
                  · finished{' '}
                  <span title={isoTitle(attempt.finished_at)}>
                    {formatStamp(attempt.finished_at)}
                  </span>
                </span>
              )}{' '}
              {attempt.outcome ? (
                <Chip kind={OUTCOME_CHIP[attempt.outcome].kind}>
                  {OUTCOME_CHIP[attempt.outcome].label}
                </Chip>
              ) : attempt.stalled ? (
                <Chip kind="warn">Stalled</Chip>
              ) : (
                <Chip kind="info">Running</Chip>
              )}{' '}
              <Button size="sm" variant="ghost" onClick={() => setUpdateDialog('progress')}>
                Details
              </Button>
            </span>
          ) : (
            'None yet'
          )}
        </Row>
      </dl>
      <section aria-labelledby="upd-history-heading" data-update-history="">
        <h4 className="github-h4" id="upd-history-heading">
          Update history
        </h4>
        {d.history.length ? (
          <ol aria-label="Update history" className="upd-history">
            {d.history.map((entry) => (
              <li key={entry.id}>
                <span>
                  Docket {entry.from_version ?? 'unknown'} → {entry.version}
                  {' · '}
                  {entry.requested_by ?? 'Requester unknown'}
                  {' · '}
                  <span title={isoTitle(entry.requested_at ?? entry.started_at)}>
                    {formatStamp(entry.requested_at ?? entry.started_at)}
                  </span>
                </span>
                {entry.outcome ? (
                  <Chip kind={OUTCOME_CHIP[entry.outcome].kind}>
                    {OUTCOME_CHIP[entry.outcome].label}
                  </Chip>
                ) : entry.stalled ? (
                  <Chip kind="warn">Stalled</Chip>
                ) : (
                  <Chip kind="info">Running</Chip>
                )}
                <details>
                  <summary>Stages</summary>
                  <ol>
                    {entry.stages.map((stage) => (
                      <li key={stage.seq}>
                        {stage.stage.replaceAll('_', ' ')}: {stage.state}
                        {stage.detail ? ` · ${stage.detail}` : ''}
                      </li>
                    ))}
                  </ol>
                </details>
              </li>
            ))}
          </ol>
        ) : (
          <p className="src">No attempts yet.</p>
        )}
      </section>
      {request && (
        <div className="upd-request" data-update-request={request.state}>
          <p>
            {request.state === 'pending'
              ? `Waiting for the updater to start the update to ${request.version}.`
              : `The updater didn’t start the update to ${request.version} within 10 minutes. Nothing changed.`}
          </p>
          <Button size="sm" onClick={() => setUpdateDialog('progress')}>
            {request.state === 'pending' ? 'Show progress' : 'Details'}
          </Button>
        </div>
      )}
      <div className="upd-action">
        <Button
          variant="primary"
          disabled={!!blocker}
          aria-describedby={blocker ? 'upd-blocker' : undefined}
          onClick={() => setUpdateDialog('confirm')}
          data-update-open=""
        >
          Update…
        </Button>
        {blocker && (
          <p className="src" id="upd-blocker" data-update-blocker="">
            {blocker.text}
          </p>
        )}
        <div data-update-reminder="">
          {d.newest && (
            <p className="src">Update whenever it suits you. Nothing is waiting for it.</p>
          )}
          {(docketWork.length > 0 ||
            recentWork.length > 0 ||
            d.finished_work_docket_revision_known === false) && (
            <div data-update-finished="">
              {d.finished_work_docket_revision_known === false ? (
                <p className="src">
                  Docket can’t tell which finished work your running version already includes.
                </p>
              ) : docketWork.length > 0 ? (
                <>
                  <h4 className="github-h4">Docket work finished since this version</h4>
                  <p className="src">The newest release may not include all of it yet.</p>
                  {workGroups(docketWork)}
                </>
              ) : null}
              {recentWork.length > 0 && (
                <>
                  <h4 className="github-h4">Other projects: finished in the last 14 days</h4>
                  <p className="src">Docket cannot tell what is live in those projects.</p>
                  {workGroups(recentWork)}
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {blocker?.upgrade && (
        <div data-updater-upgrade="">
          <h4 className="github-h4">Update the updater</h4>
          <p className="src">From your Docket checkout on this computer:</p>
          <pre className="code" tabIndex={0} aria-label="The command that updates the updater">
            {UPDATER_UPGRADE}
          </pre>
        </div>
      )}
      {state !== 'connected' && (
        <div data-updater-steps="">
          <h4 className="github-h4">
            {state === 'not_installed' ? 'Install the updater' : 'Start the updater'}
          </h4>
          <ol className="github-steps">
            {UPDATER_STEPS.map((step) => (
              <li key={step.code}>
                {step.text}
                <pre className="code" tabIndex={0} aria-label={step.text}>
                  {step.code}
                </pre>
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

/**
 * Settings → Connections → Updates (DKT-100; UI_SPEC §6.7f): the running and
 * newest version, the host updater's status, the last check and attempt, and
 * *Update…*, disabled with its reason as visible text.
 */
export function UpdatesCard() {
  const query = useUpdater();
  return (
    <Card padded data-card="updates">
      <h3 id="settings-updates">Updates</h3>
      <p className="src" style={{ marginTop: 4 }}>
        The updater on this computer does the work: it backs up, proves the release on a copy, swaps
        Docket and rolls back if it isn’t healthy. Docket only records your request.
      </p>
      {/* While Docket restarts the poll fails: keep showing the last answer, not an error. */}
      <QueryState
        query={{ ...query, isError: query.isError && query.data === undefined }}
        skeleton={<Skeleton lines={4} label="Loading updates" />}
      >
        {(d) => <UpdatesBody d={d} />}
      </QueryState>
    </Card>
  );
}
