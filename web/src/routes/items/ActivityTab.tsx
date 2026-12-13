import type { ItemDetailResponse } from '@docket/shared';
import type { ItemKind } from './ItemPage';
import { HistorySection } from './activity/HistorySection';
import { LeadAndRunsSection } from './activity/LeadAndRunsSection';
import { AgentBar } from './AgentBar';

/**
 * Activity (UI_SPEC §6.3): Lead and runs (with "Where the work lives" under
 * each run) and History with the note box, including on Epics so the owner
 * can hand an active producer to another agent.
 */
export function ActivityTab({ kind, data }: { kind: ItemKind; data: ItemDetailResponse }) {
  return (
    <div className="stack1">
      {kind === 'epic' && <AgentBar data={data} />}
      <LeadAndRunsSection data={data} />
      <HistorySection key={data.item.id} kind={kind} data={data} />
    </div>
  );
}
