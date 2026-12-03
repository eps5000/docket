import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { TEXT_LIMITS, type ActivityRow, type ItemDetailResponse } from '@docket/shared';
import { Button, Chip, EmptyState, Section } from '../../../components/kit';
import { apiClient } from '../../../app/queryClient';
import { formatAge, isoTitle, plural } from '../../../lib/format';
import { paths } from '../../../lib/paths';
import { showToast } from '../../../lib/undo';
import { useSteer } from '../../shared/steer';
import type { ItemKind } from '../ItemPage';
import { HelpLink } from '../../../help/HelpLink';
import { parseImportedNote, type ImportedNote } from './importedNote';
import { blockerClaim } from '../blockerClaim';

/**
 * A "Comments from Jira sub-tasks" note (decision 33): each sub-task's
 * heading as a heading, each comment's author and date muted above its text.
 */
export function ImportedNoteView({ note }: { note: ImportedNote }) {
  return (
    <div className="jira-note" data-imported-note="">
      <div className="src">Note imported from Jira</div>
      <div className="jn-title">{note.title}</div>
      {note.blocks.map((b, i) =>
        b.kind === 'heading' ? (
          <h4 className="jn-head" key={i}>
            {b.text}
          </h4>
        ) : b.kind === 'by' ? (
          <div className="src jn-by" key={i}>
            {b.text}
          </div>
        ) : (
          <div className="jn-text" key={i}>
            {b.text}
          </div>
        ),
      )}
    </div>
  );
}

const NOTE_PREVIEW = 240;

function NoteContent({ row }: { row: ActivityRow }) {
  const text = row.summary;
  if (row.receipt) {
    const target = row.receipt.target;
    const label = text || `Receipt · ${row.receipt.kind}`;
    if (target.startsWith('/items/')) return <Link to={target}>{label}</Link>;
    if (target.startsWith('https://') || target.startsWith('http://')) {
      return <a href={target}>{label}</a>;
    }
    return <>{label}</>;
  }
  const imported = parseImportedNote(text);
  const full = imported ? (
    <ImportedNoteView note={imported} />
  ) : text.trim() ? (
    text
  ) : (
    '(Empty note)'
  );
  if (text.length <= NOTE_PREVIEW) return <>{full}</>;
  return (
    <details>
      <summary>{text.slice(0, NOTE_PREVIEW).trimEnd()}… Show full note</summary>
      <div>{full}</div>
    </details>
  );
}

/**
 * History (summary "n updates"), with the *note for the agent* box at the
 * top (UI_SPEC §6.3). Rows are the item's events, newest first, with who
 * did it. *Add note* leaves the note for whoever works on the item next;
 * it is delivered once, on the agent's next `get_item` (BUILD_SPEC §5.7),
 * and the box says how many are still unread.
 */
/**
 * Where "See the decision" goes: the item's Details, or the project Decisions
 * page when every kept decision is project-wide (decision 38: tickets don't
 * list those).
 */
function keptDecisionsHref(data: ItemDetailResponse, ids: readonly string[]): string {
  const kept = data.decisions.filter((d) => ids.includes(d.id));
  if (kept.length > 0 && kept.every((d) => d.scope.kind === 'project')) {
    return paths.projectDecisions(
      data.item.project,
      kept.length === 1 ? { decision: kept[0]!.id } : {},
    );
  }
  return paths.item(data.item.id, 'details');
}

export function HistorySection({ kind, data }: { kind: ItemKind; data: ItemDetailResponse }) {
  const noteId = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState<ActivityRow[]>([]);
  // Keep the first page seen when each older page was loaded. Live updates can
  // otherwise push its oldest row out of the item detail and leave a gap.
  const [firstPages, setFirstPages] = useState<ActivityRow[]>([]);
  const [more, setMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const steer = useSteer(data.item.id);
  const who = kind === 'epic' ? 'agents' : 'agent';
  const seen = new Set<string>();
  const rows = [...data.activity, ...firstPages, ...older].filter((row) => {
    if (seen.has(row.cursor)) return false;
    seen.add(row.cursor);
    return true;
  });
  const hasMore = more ?? data.activity.length === 200;
  const unread = data.notes_unread;

  const loadOlder = async () => {
    const cursor = rows.at(-1)?.cursor;
    if (!cursor || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(false);
    try {
      const page = await apiClient['items.activity']({
        params: { id: data.item.id },
        query: { cursor, limit: 100 },
      });
      setFirstPages((previous) => [...data.activity, ...previous]);
      setOlder((previous) => [...previous, ...page.activity]);
      setMore(page.next_cursor !== null);
    } catch {
      setOlderError(true);
    } finally {
      setLoadingOlder(false);
    }
  };

  const add = async () => {
    const note = text.trim();
    if (!note) {
      showToast('Write a note first.');
      ref.current?.focus();
      return;
    }
    setBusy(true);
    const res = await steer(
      () => apiClient['items.addNote']({ params: { id: data.item.id }, body: { text: note } }),
      `Note left on ${data.item.id}. The ${who} ${kind === 'epic' ? 'see it on their' : 'sees it on its'} next query.`,
    );
    setBusy(false);
    if (res) setText('');
  };

  return (
    <Section
      sectionKey="history"
      title="History"
      summary={`${plural(rows.length, 'update')}${hasMore ? ' shown' : ''}`}
      extraHead={<HelpLink anchor="item.history" />}
    >
      <div className="row notebox">
        <label className="sr" htmlFor={noteId}>
          Note for the {who}
        </label>
        <textarea
          id={noteId}
          ref={ref}
          value={text}
          maxLength={TEXT_LIMITS.note}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void add();
            }
          }}
          placeholder={`Leave a note for the ${who} working on this. ${kind === 'epic' ? 'They see it on their' : 'It sees it on its'} next query.`}
        />
        <Button size="sm" disabled={busy} onClick={() => void add()}>
          Add note
        </Button>
      </div>
      {unread > 0 && (
        <div className="src notes-unread" data-notes-unread={unread}>
          {plural(unread, 'note')} not read yet
        </div>
      )}
      {rows.length === 0 ? (
        <EmptyState text="No activity yet." />
      ) : (
        rows.map((a) => (
          <div className="act" key={a.cursor}>
            <span className="src mono" title={isoTitle(a.at)}>
              {formatAge(a.at)}
            </span>
            <div className="act-body">
              {/* Decision 48: a question an agent retracted stays visible, marked. */}
              {a.type === 'question.withdrawn' && (
                <Chip kind="neutral" className="act-chip">
                  Withdrawn
                </Chip>
              )}
              {['note.added', 'producer_note.added', 'owner_note.added'].includes(a.type) ? (
                <NoteContent row={a} />
              ) : (
                a.summary
              )}
              {a.grant_choice && (
                <div className="src" data-grant-choice="">
                  Routine choice under grant {a.grant_choice.grant_id} v
                  {a.grant_choice.grant_version} · Reason: {a.grant_choice.reason_code}
                </div>
              )}
              {['question.asked', 'note.added', 'producer_note.added', 'owner_note.added'].includes(
                a.type,
              ) &&
                blockerClaim(a.summary, data.item.id, data.item.links).map((evidence) => (
                  <div className="src" data-blocker-evidence="" key={evidence}>
                    Link check: {evidence}
                  </div>
                ))}
              {/* Decision 35: approval notes kept as owner decisions; Details lists them, or
                  (decision 38) the project Decisions page, for notes kept for the project. */}
              {a.decision_ids && a.decision_ids.length > 0 && (
                <span className="src">
                  {' · '}
                  <Link
                    to={keptDecisionsHref(data, a.decision_ids)}
                    data-decision-link={a.decision_ids.join(' ')}
                  >
                    {a.decision_ids.length === 1
                      ? 'See the decision'
                      : `See the ${a.decision_ids.length} decisions`}
                  </Link>
                </span>
              )}
              {a.actor_kind === 'agent' && !a.summary.startsWith(a.actor.split(' · ')[0]!) && (
                <span className="src"> · {a.actor}</span>
              )}
              {/* Decision 32: an owner action made by a script, not the browser. */}
              {a.actor_kind === 'owner' && a.actor !== 'owner' && (
                <span className="src" data-owner-via="script">
                  {' '}
                  · {a.actor}
                </span>
              )}
            </div>
          </div>
        ))
      )}
      {hasMore && rows.length > 0 && (
        <div className="row">
          <Button size="sm" disabled={loadingOlder} onClick={() => void loadOlder()}>
            {loadingOlder ? 'Loading…' : 'Load older activity'}
          </Button>
          {olderError && <span role="alert">Couldn’t load older activity. Try again.</span>}
        </div>
      )}
    </Section>
  );
}
