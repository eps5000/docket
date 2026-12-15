import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { ForYouRow, QuestionGroup } from '@docket/shared';
import { Button, Card, CardHeader, EmptyState, Icon } from '../../components/kit';
import { paths } from '../../lib/paths';
import { QuestionAnswer, RecommendedLine } from '../shared/QuestionAnswer';
import { PlanningDocumentLinks } from '../shared/PlanningDocumentLinks';
import { HelpLink } from '../../help/HelpLink';
import { apiClient } from '../../app/queryClient';
import { useSteer } from '../shared/steer';
import { QuestionEntryCard, isSeveral } from './QuestionEntry';

/** Each question has its own row (DKT-659: an item can have several); a packet is one per item. */
const rowKey = (r: ForYouRow) =>
  r.kind === 'question' ? `question:${r.question_id}` : `${r.kind}:${r.item_id}`;
const planningForm = (r: ForYouRow) =>
  r.kind === 'question' &&
  (r.form?.form?.kind === 'approve_planning_set' || r.form?.form?.kind === 'confirm_outcomes');
const olderQuestion = (r: ForYouRow) => r.kind === 'question' && (r.older ?? !r.run_id);

/**
 * For you now · N (UI_SPEC §6.1): packet rows (*Open packet*, and "out of
 * date" when code changed after the packet) and question rows (*Answer*
 * opens an inline reply: the question, a textarea, *Send answer*, *Cancel*
 * and "codex reads it on its next query"). Rows have an amber
 * tint, clicking one opens the item, and rows that arrive while the page is
 * open get a 1 s highlight (UI_SPEC §7; none under reduced motion).
 */
export function ForYouNow({
  rows,
  entries,
}: {
  rows: readonly ForYouRow[];
  /**
   * DKT-659 (several questions on): the questions of one entry are one block,
   * where its first question is. Without, each question is a row, as before.
   */
  entries?: readonly QuestionGroup[];
}) {
  // One open packet per item, and each question once, is the read contract.
  // Keep a single visible action if a refresh briefly repeats a row.
  const visibleRows = rows.filter(
    (row, index) => rows.findIndex((candidate) => rowKey(candidate) === rowKey(row)) === index,
  );
  const current = visibleRows
    .filter((row) => !olderQuestion(row))
    .sort((a, b) => Number(planningForm(b)) - Number(planningForm(a)));
  const older = visibleRows.filter(olderQuestion);
  const blocks = entryBlocks(current, entries);
  // Rows present on the first render are not new; later arrivals are (until the next change).
  const keys = [...visibleRows.map(rowKey), ...blocks.flatMap((b) => (b.entry ? [b.key] : []))];
  const joined = keys.join('|');
  const [track, setTrack] = useState(() => ({
    joined,
    seen: new Set(keys),
    fresh: new Set<string>(),
  }));
  if (track.joined !== joined) {
    setTrack({
      joined,
      seen: new Set([...track.seen, ...keys]),
      fresh: new Set(keys.filter((k) => !track.seen.has(k))),
    });
  }
  const fresh = track.fresh;
  return (
    <Card data-card="for-you">
      <CardHeader
        title={`For you now · ${current.length}`}
        extra={<HelpLink anchor="needs-you.for-you" />}
      />
      {current.length === 0 && older.length === 0 ? (
        <EmptyState text="Nothing to verify. Agents will hand off when work is built." />
      ) : current.length > 0 ? (
        <div data-testid="for-you-current">
          {blocks.map((b) =>
            b.entry ? (
              <QuestionEntryCard
                key={b.key}
                group={b.entry}
                rows={b.rows}
                fresh={fresh.has(b.key)}
              />
            ) : (
              <ForYouRowView key={b.key} row={b.rows[0]!} fresh={fresh.has(b.key)} />
            ),
          )}
        </div>
      ) : null}
      {older.length > 0 && (
        <details>
          <summary>Older questions · {older.length}</summary>
          {older.map((r) => (
            <ForYouRowView key={rowKey(r)} row={r} fresh={false} older />
          ))}
        </details>
      )}
    </Card>
  );
}

type QuestionRow = Extract<ForYouRow, { kind: 'question' }>;
type Block =
  | { key: string; entry: QuestionGroup; rows: QuestionRow[] }
  | { key: string; entry: null; rows: [ForYouRow] };

/** The rows in order, with the questions of one entry of several in one block. */
function entryBlocks(rows: readonly ForYouRow[], entries?: readonly QuestionGroup[]): Block[] {
  const entryOf = new Map(
    (entries ?? []).filter(isSeveral).flatMap((g) => g.needed.map((q) => [q.id, g] as const)),
  );
  const out: Block[] = [];
  const byEntry = new Map<string, Extract<Block, { entry: QuestionGroup }>>();
  for (const row of rows) {
    const entry = row.kind === 'question' ? entryOf.get(row.question_id) : undefined;
    if (!entry || row.kind !== 'question') {
      out.push({ key: rowKey(row), entry: null, rows: [row] });
      continue;
    }
    const prior = byEntry.get(entry.item_id);
    if (prior) prior.rows.push(row);
    else {
      const block = { key: `entry:${entry.item_id}`, entry, rows: [row] };
      byEntry.set(entry.item_id, block);
      out.push(block);
    }
  }
  return out;
}

function ForYouRowView({
  row,
  fresh,
  older = false,
}: {
  row: ForYouRow;
  fresh: boolean;
  older?: boolean;
}) {
  const navigate = useNavigate();
  const [dismissing, setDismissing] = useState(false);
  const steer = useSteer(row.item_id);
  const line =
    row.kind === 'packet'
      ? `Round ${row.round} packet · ${row.to_verify} to verify · about ${row.estimate}`
      : `${row.asked_by} asks: “${row.text}”`;
  // Decision 47: a question with the new contract answers in the dialog; older ones reply inline.
  const form = row.kind === 'question' ? (row.form ?? null) : null;
  const stale = row.kind === 'packet' && row.stale;
  const full = stale ? `${line} · out of date: code changed after it was written` : line;
  return (
    <div
      className={fresh ? 'att fresh' : 'att'}
      data-row={row.kind}
      data-item={row.item_id}
      onClick={(e) => {
        // The row opens the item; its links, buttons, inline reply and answer dialog (a portal,
        // whose clicks still bubble here through React) do their own thing.
        if ((e.target as HTMLElement).closest('a, button, .reply, .ov')) return;
        navigate(paths.item(row.item_id));
      }}
    >
      <div className="ico ico-warn" aria-hidden="true">
        <Icon name={row.kind === 'packet' ? 'packet' : 'question'} />
      </div>
      <div style={{ minWidth: 0 }}>
        <div className="row" style={{ minWidth: 0 }}>
          <Link to={paths.item(row.item_id)} className="tt">
            {row.title}
          </Link>
          <span className="mono muted">
            {row.project} · {row.item_id}
          </span>
        </div>
        <div className={form ? 'why' : 'why one'} title={full}>
          {line}
          {stale && (
            <>
              {' · '}
              <b className="stale">out of date: code changed after it was written</b>
            </>
          )}
        </div>
        {row.kind === 'question' && (
          <PlanningDocumentLinks itemId={row.item_id} documents={row.documents} />
        )}
        {form && <RecommendedLine form={form} />}
        {older && row.kind === 'question' && (
          <Button
            size="sm"
            variant="ghost"
            disabled={dismissing}
            onClick={() => {
              setDismissing(true);
              void steer(
                () => apiClient['questions.dismiss']({ params: { id: row.question_id }, body: {} }),
                `Dismissed older question on ${row.item_id}.`,
              ).finally(() => setDismissing(false));
            }}
          >
            Dismiss
          </Button>
        )}
      </div>
      {row.kind === 'packet' ? (
        <Link className="btn sm primary" to={paths.review(row.item_id)}>
          Open packet
        </Link>
      ) : (
        <QuestionAnswer
          key={row.question_id}
          itemId={row.item_id}
          questionId={row.question_id}
          question={row.text}
          form={form}
          agent={row.asked_by}
          askedAt={row.asked_at}
          documents={row.documents}
          buttonLabel={`Answer ${row.asked_by} on ${row.item_id}`}
        />
      )}
    </div>
  );
}
