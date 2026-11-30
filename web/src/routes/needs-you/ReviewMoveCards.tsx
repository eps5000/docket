import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import type { ReviewMoveRow } from '@docket/shared';
import { Button, Card, CardHeader } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { useBootstrap } from '../../app/useBootstrap';
import { HelpLink } from '../../help/HelpLink';
import { queryKeys } from '../../lib/api';
import { formatDay, isoTitle } from '../../lib/format';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showToast } from '../../lib/undo';
import { errorText } from '../agent-files/install-common';

function useRun() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async <T extends { mutation_id: string }>(fn: () => Promise<T>, success: string) => {
    setBusy(true);
    try {
      return await runOwnerMutation(fn, { success, refetch: [queryKeys.all] });
    } catch (err) {
      showToast(errorText(err));
      return null;
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: queryKeys.all });
    }
  };
  return { busy, run };
}

const clip = (text: string, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Agents' proposals to move a human review step to an agent check (DKT-60
 * FR-107; UI_SPEC §6.1 Review moves): a card each, "Move this review step to
 * an agent check?", with the ticket, the step, "Replaced by:" and "Why:",
 * *Approve* (removes the step as you and adds the check as a pending agent
 * check, one write) and *Keep as review*. A project with two or more pending
 * moves gets one line above its cards with *Approve all*. Each action has
 * Undo; each card counts as for you.
 */
export function ReviewMoveCards({ moves }: { moves: readonly ReviewMoveRow[] }) {
  if (moves.length === 0) return null;
  const projects = [...new Set(moves.map((m) => m.project))];
  return (
    <div className="mb shared-qs" data-card="review-moves">
      {projects.map((key) => {
        const mine = moves.filter((m) => m.project === key);
        return (
          <div key={key} data-review-moves-project={key}>
            {mine.length >= 2 && <ApproveAllLine project={key} moves={mine} />}
            {mine.map((m) => (
              <MoveCard key={m.id} move={m} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function ApproveAllLine({ project, moves }: { project: string; moves: readonly ReviewMoveRow[] }) {
  const { busy, run } = useRun();
  const name = useBootstrap().data?.projects.find((p) => p.key === project)?.name ?? project;
  const lineId = useId();
  const approveAll = () =>
    run(
      () =>
        apiClient['reviewMoves.approveAll']({
          params: { key: project },
          body: { move_ids: moves.map((m) => m.id) },
        }),
      `Moved ${moves.length} review steps in ${name} to agent checks.`,
    );
  return (
    <div className="row wrap rvm-all" style={{ gap: 8, margin: '0 0 8px' }}>
      <span id={lineId} className="grow">
        {moves.length} review moves in {name}
      </span>
      <Button
        size="sm"
        variant="primary"
        disabled={busy}
        aria-describedby={lineId}
        onClick={() => void approveAll()}
      >
        Approve all
      </Button>
    </div>
  );
}

function MoveCard({ move: m }: { move: ReviewMoveRow }) {
  const { busy, run } = useRun();
  const titleId = useId();
  const decide = (decision: 'approve' | 'keep') =>
    run(
      () =>
        apiClient['reviewMoves.decide']({
          params: { moveId: m.id },
          body: { decision, expected_version: m.version },
        }),
      decision === 'approve'
        ? `Moved “${clip(m.step)}” on ${m.item_id} to an agent check.`
        : `Kept “${clip(m.step)}” on ${m.item_id} as human review.`,
    );
  return (
    <Card className="sq-card rvm-card" data-review-move-card={m.id}>
      <CardHeader
        title={<span id={titleId}>Move this review step to an agent check?</span>}
        extra={<HelpLink anchor="needs-you.for-you" />}
      />
      <div className="pad" style={{ paddingTop: 0 }}>
        <p className="row" style={{ margin: '0 0 6px', minWidth: 0 }}>
          <Link to={paths.item(m.item_id)} className="mono">
            {m.item_id}
          </Link>
          <span className="tt">{m.item_title}</span>
        </p>
        <p className="rvm-step" style={{ margin: '0 0 6px' }}>
          {m.step}
        </p>
        <p className="src" style={{ margin: '0 0 4px' }}>
          <b>Replaced by:</b> {m.check}
        </p>
        <p className="src" style={{ margin: '0 0 4px' }}>
          <b>Why:</b> {m.reason}
        </p>
        <p className="src" style={{ margin: '0 0 8px' }} title={isoTitle(m.requested_at)}>
          Asked by {m.requested_by} · {formatDay(m.requested_at)}
        </p>
        <div className="row wrap" style={{ gap: 6 }}>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            aria-describedby={titleId}
            onClick={() => void decide('approve')}
          >
            Approve
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-describedby={titleId}
            onClick={() => void decide('keep')}
          >
            Keep as review
          </Button>
        </div>
      </div>
    </Card>
  );
}
