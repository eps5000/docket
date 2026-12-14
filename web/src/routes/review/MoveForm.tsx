import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiClient } from '../../app/queryClient';
import { CommandPalette, StatusChip, type PaletteGroup } from '../../components/kit';
import type { Draft } from './decision';

/** The two questions for an owner move, shared by current and earlier rounds. */
export function MoveForm({
  draft,
  onChange,
  project,
  sourceId,
  prefix,
}: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  project: string;
  sourceId: string;
  prefix: string;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const timeout = setTimeout(() => setTerm(query.trim()), 150);
    return () => clearTimeout(timeout);
  }, [query]);
  const existing = draft.destinationMode === 'existing';
  const destinationId = draft.destinationId.trim().toUpperCase();
  const lookup = useQuery({
    queryKey: ['review-move-destination', destinationId],
    queryFn: () => apiClient['items.get']({ params: { id: destinationId } }),
    enabled: existing && /^[A-Z]{2,5}-\d+$/.test(destinationId),
    retry: false,
  });
  const target = lookup.data?.item;
  const allowed = !!target && target.project === project && target.id !== sourceId;
  const choices = allowed ? target.checklist.human_review : [];
  const search = useQuery({
    queryKey: ['review-move-search', project, term],
    queryFn: () => apiClient['search.get']({ query: { q: term, project } }),
    enabled: pickerOpen && term.length > 0,
    retry: false,
  });
  const results = (search.data?.items ?? []).filter(
    (item) =>
      item.id !== sourceId &&
      item.type !== 'Release' &&
      !item.archived &&
      item.status !== 'canceled' &&
      (item.status !== 'done' || (item.review_item_count ?? 0) > 0),
  );
  const groups: PaletteGroup[] = [
    {
      label: `Tickets and epics in ${project}`,
      options: results.map((item) => ({
        key: item.id,
        label: (
          <>
            <span className="mono">{item.id}</span> · {item.title}
          </>
        ),
        meta: <StatusChip status={item.status} />,
        onSelect: () => onChange({ destinationId: item.id, coveredByHrId: '' }),
      })),
    },
  ];
  const destinationError =
    lookup.isError ||
    (target && !allowed) ||
    (allowed && target.status === 'done' && !draft.coveredByHrId);
  return (
    <div className="verdict-more" data-move-form="">
      <label className="f" htmlFor={`${prefix}-reason`}>
        Why move this? <b className="bad-text">(required)</b>
      </label>
      <textarea
        id={`${prefix}-reason`}
        className="input"
        maxLength={500}
        value={draft.moveReason}
        onChange={(event) => onChange({ moveReason: event.target.value })}
        placeholder="Why is this review done in later work?"
      />
      <fieldset style={{ border: 0, padding: 0, margin: '8px 0 0' }}>
        <legend className="f">
          Where will this be done? <b className="bad-text">(required)</b>
        </legend>
        <label className="row">
          <input
            type="radio"
            name={`${prefix}-destination`}
            checked={!existing}
            onChange={() =>
              onChange({ destinationMode: 'create', destinationId: '', coveredByHrId: '' })
            }
          />
          Create a ticket in {project}
        </label>
        <label className="row">
          <input
            type="radio"
            name={`${prefix}-destination`}
            checked={existing}
            onChange={() => onChange({ destinationMode: 'existing', coveredByHrId: '' })}
          />
          Existing ticket or epic in {project}
        </label>
      </fieldset>
      {existing && (
        <>
          <div className="f">Ticket or epic</div>
          <button
            type="button"
            className="btn"
            aria-describedby={destinationError ? `${prefix}-item-error` : undefined}
            onClick={() => {
              setQuery('');
              setPickerOpen(true);
            }}
          >
            {target
              ? `${target.id} · ${target.title}`
              : draft.destinationId || 'Search by number or title'}
          </button>
          {pickerOpen && (
            <CommandPalette
              query={query}
              onQueryChange={setQuery}
              groups={groups}
              onClose={() => setPickerOpen(false)}
              label={`Choose later work in ${project}`}
              placeholder="Search by number or title…"
              status={
                search.isError
                  ? 'Search failed. Try again.'
                  : search.isPending && term
                    ? 'Searching…'
                    : !results.length
                      ? 'No matches.'
                      : undefined
              }
            />
          )}
          {lookup.isPending && destinationId && (
            <div className="src">Looking up the destination…</div>
          )}
          {lookup.isError && (
            <div className="field-err" id={`${prefix}-item-error`} role="alert">
              Choose an existing ticket or epic in {project}.
            </div>
          )}
          {target && !allowed && (
            <div className="field-err" id={`${prefix}-item-error`} role="alert">
              Choose another ticket or epic in {project}.
            </div>
          )}
          {allowed && (
            <div className="src">
              {target.id} · {target.title}
            </div>
          )}
          {choices.length > 0 && (
            <>
              <label className="f" htmlFor={`${prefix}-covered`}>
                It is already covered by… (optional)
              </label>
              <select
                id={`${prefix}-covered`}
                className="input"
                value={draft.coveredByHrId}
                onChange={(event) => onChange({ coveredByHrId: event.target.value })}
              >
                <option value="">Add this review item there</option>
                {choices.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.text}
                  </option>
                ))}
              </select>
            </>
          )}
          {allowed && target.status === 'done' && !draft.coveredByHrId && (
            <div className="field-err" id={`${prefix}-item-error`} role="alert">
              A Done destination needs an existing review item that covers this work.
            </div>
          )}
        </>
      )}
      <div className="src" style={{ marginTop: 6 }}>
        Not verified here. The named destination keeps this work.
      </div>
    </div>
  );
}

export function moveReady(draft: Draft): boolean {
  return (
    !!draft.moveReason.trim() &&
    (draft.destinationMode === 'create' || !!draft.destinationId.trim())
  );
}
