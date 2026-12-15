import type { ItemDetailResponse } from '@docket/shared';
import type { ItemKind } from './ItemPage';
import { HistorySection } from './activity/HistorySection';
import { LeadAndRunsSection } from './activity/LeadAndRunsSection';
import { AgentBar } from './AgentBar';
import { EpicWorkers } from './activity/EpicWorkers';

/**
 * Activity (UI_SPEC §6.3): Lead and runs (with "Where the work lives" under
 * each run) and History with the note box, including on Epics so the owner
 * can hand an active producer to another agent. An epic's Workers line (DKT-453) stands under its
 * agent panel.
 */
export function ActivityTab({ kind, data }: { kind: ItemKind; data: ItemDetailResponse }) {
  return (
    <div className="stack1">
      {kind === 'epic' && <AgentBar data={data} />}
      {kind === 'epic' && <EpicWorkers epicId={data.item.id} project={data.item.project} />}
      <LeadAndRunsSection data={data} />
      <HistorySection key={data.item.id} kind={kind} data={data} />
    </div>
  );
}
