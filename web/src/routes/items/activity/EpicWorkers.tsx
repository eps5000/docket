/**
 * DKT-453 (UI_SPEC §6.3.2): the epic's Workers line in its Activity tab, under the agent panel:
 * its workers in DKT-452's words, its cost this week and Hold for new starts. Never in the header.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { apiClient } from '../../../app/queryClient';
import { queryKeys } from '../../../lib/api';
import { runOwnerMutation, showErrorToast } from '../../../lib/undo';
import {
  groupSummary,
  isOpen,
  money,
  shownRows,
  viewOf,
  type ShownRow,
} from '../../agents/workersModel';
import { useProjectWorkers } from '../WorkerPanel';

type Hold = { held: boolean; version: number };

export function EpicWorkers({ epicId, project }: { epicId: string; project: string }) {
  const query = useProjectWorkers(project);
  const client = useQueryClient();
  const id = useId();
  // The choice shows at once, and until a hold newer than the one it changed is read.
  const [choice, setChoice] = useState<Hold | null>(null);
  const [saving, setSaving] = useState(false);
  const data = query.data;
  const group = data?.groups.find((g) => g.epic_id === epicId);
  if (!data || !group) return null;
  const rows = shownRows(group);
  // A project that Orca starts shows the line only while the epic has workers of Docket's.
  if (!data.docket_projects?.includes(project) && !rows.length) return null;
  const producer = group.rows.find((row) => row.role === 'producer' && !row.dispatch_id);
  // A ticket waiting to start counts as one of its workers, waiting to start (queued), with
  // those starting again: the parts add up to the head.
  const waits = viewOf(data)
    .waiting.filter((wait) => wait.epic === epicId)
    .map(() => ({ state: 'queued' }) as ShownRow);
  const counted = [...rows.filter(isOpen), ...waits, ...rows.filter((row) => !isOpen(row))];
  const summary = groupSummary({
    group,
    producer,
    rows: counted,
    open: counted.filter(isOpen).length,
  });
  const held = choice?.version === group.hold_version ? choice.held : group.held;
  const change = async (next: boolean) => {
    if (saving) return;
    setChoice({ held: next, version: group.hold_version });
    setSaving(true);
    try {
      await runOwnerMutation(
        () =>
          apiClient['workers.holdEpic']({
            params: { id: epicId },
            body: {
              held: next,
              expected_version: group.hold_version,
              idempotency_key: crypto.randomUUID(),
            },
          }),
        { success: next ? `Held new starts for ${epicId}` : `New starts allowed for ${epicId}` },
      );
    } catch (error) {
      setChoice(null);
      showErrorToast(error);
    }
    await client.invalidateQueries({ queryKey: queryKeys.workers() });
    setSaving(false);
  };
  return (
    <div className="card ew" role="group" aria-labelledby={id} data-epic-workers>
      <h4 id={id}>Workers</h4>
      <div>{summary}</div>
      <div className="src">
        Worker cost this week {money(group.week_cost_usd)} ·{' '}
        <Link to="/agents#workers">Open Workers</Link>
      </div>
      <label className="wk-hold">
        <input type="checkbox" checked={held} onChange={(e) => void change(e.target.checked)} />
        Hold new starts for this epic
      </label>
      <div className="src">Running workers finish; nothing new starts here.</div>
    </div>
  );
}
