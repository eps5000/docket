import { TREND_RULE } from '@docket/shared';
import { apiClient } from '../../app/queryClient';

export type Gf538Measures = {
  build_elapsed_hours: number;
  build_excluding_outage_hours: number;
  outage_hours: number;
  planned_tickets: number;
  midflight_tickets: number;
  total_tickets: number;
  midflight_share: number;
  review_findings: {
    high: number;
    medium: number;
    low: number;
    exact_head_reviews: number;
    delta_reviews: number;
  };
  cost_lower_usd: number;
  cost_upper_usd: number;
  usage_share_reason: string;
  cost_reason: string;
};

export type Gf538Baseline =
  | { state: 'loading' }
  | { state: 'unavailable'; reason: string }
  | { state: 'available'; measures: Gf538Measures; version_no: number; sha256: string };

export function gf538InScope(project: string | null, start: string, end: string) {
  return (
    project === 'GF' &&
    Date.parse(start) < Date.parse(TREND_RULE.baseline_end) &&
    Date.parse(end) > Date.parse(TREND_RULE.baseline_start)
  );
}

/** Parse the recorded measures table by row label, so edits or missing rows fail visibly. */
export function parseGf538Postmortem(markdown: string): Gf538Measures | null {
  const rows = new Map<string, { value: string; notes: string }>();
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length === 4) rows.set(cells[0]!, { value: cells[2]!, notes: cells[3]! });
  }
  const build = [...rows].find(([label]) => label.startsWith('Build hours'))?.[1];
  const quality = rows.get('Quality');
  const throughput = rows.get('Throughput and scope creep');
  const usage = rows.get('Weekly usage share');
  if (!build || !quality || !throughput || !usage) return null;
  const elapsed = build.value.match(/= ([\d.]+) h elapsed/);
  const excluding = build.value.match(/; ([\d.]+) h excluding/);
  const outage = build.value.match(/, ([\d.]+) h, an external wait\)/);
  const reviews = quality.value.match(/(\d+) exact-head reviews \(\+(\d+) delta\)/);
  const findings = quality.value.match(/(\d+) High, (\d+) Medium, (\d+) Low/);
  const tickets = throughput.value.match(
    /(\d+) build tickets, (\d+) of them mid-flight \((\d+)%\)/,
  );
  const planned = throughput.notes.match(/The planned (\d+) tickets/);
  const cost = usage.notes.match(/between \$(\d+) and \$(\d+)/);
  const usageReason = usage.value.match(/\*\*unknown\*\*: ([^.]+)\./);
  const overlapReason = usage.notes.match(
    /(Whether the epic figure includes its children isn't verified)/,
  );
  if (
    !elapsed ||
    !excluding ||
    !outage ||
    !reviews ||
    !findings ||
    !tickets ||
    !planned ||
    !cost ||
    !usageReason ||
    !overlapReason
  )
    return null;
  const total = Number(tickets[1]);
  const midflight = Number(tickets[2]);
  const plannedCount = Number(planned[1]);
  const share = Number(tickets[3]);
  if (plannedCount + midflight !== total || Math.round((midflight / total) * 100) !== share)
    return null;
  return {
    build_elapsed_hours: Number(elapsed[1]),
    build_excluding_outage_hours: Number(excluding[1]),
    outage_hours: Number(outage[1]),
    planned_tickets: plannedCount,
    midflight_tickets: midflight,
    total_tickets: total,
    midflight_share: share / 100,
    review_findings: {
      high: Number(findings[1]),
      medium: Number(findings[2]),
      low: Number(findings[3]),
      exact_head_reviews: Number(reviews[1]),
      delta_reviews: Number(reviews[2]),
    },
    cost_lower_usd: Number(cost[1]),
    cost_upper_usd: Number(cost[2]),
    usage_share_reason: usageReason[1]!.trim(),
    cost_reason: overlapReason[1]!,
  };
}

export async function fetchGf538Postmortem(client = apiClient): Promise<Gf538Baseline> {
  try {
    const item = await client['items.get']({ params: { id: 'GF-538' } });
    const document = item.item.documents.find((doc) => doc.name === 'postmortem-draft.md');
    if (!document) return { state: 'unavailable', reason: 'postmortem not recorded' };
    const response = await client['documents.content']({
      params: { versionId: document.latest.document_version_id },
    });
    const markdown = await response.text();
    const measures = parseGf538Postmortem(markdown);
    return measures
      ? {
          state: 'available',
          measures,
          version_no: document.latest.version_no,
          sha256: document.latest.sha256,
        }
      : { state: 'unavailable', reason: 'postmortem measures unparseable' };
  } catch {
    return { state: 'unavailable', reason: 'postmortem could not load' };
  }
}
