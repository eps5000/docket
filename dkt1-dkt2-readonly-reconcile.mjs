const base = 'http://127.0.0.1:7420';
const ids = ['DKT-1', 'DKT-2', 'DKT-10', 'DKT-34', 'DKT-35', 'DKT-40'];
const details = {};
for (const id of ids) {
  const response = await fetch(`${base}/api/items/${id}`);
  if (!response.ok) throw new Error(`${id} HTTP ${response.status}`);
  const body = await response.json();
  const item = body.item;
  details[id] = {
    id, status: item.status, version: item.version, type: item.type, title: item.title,
    outcome_md: item.outcome_md, acceptance: item.acceptance, open_question: item.open_question,
    lead: item.lead, runs: item.runs?.filter(run => run.is_lead).map(run => ({ run_id: run.run_id, client: run.client,
      label: run.label, run_state: run.run_state, lease_expires_at: run.lease_expires_at,
      parked: run.parked, orchestrator: run.orchestrator, summary: run.summary })),
    checklist: item.checklist, children: body.children?.map(child => ({ id: child.id, title: child.title, status: child.status, type: child.type })),
    links: body.links, open_packet: body.open_packet, from_review: body.from_review,
    decisions: body.decisions, problems: body.problems,
    activity: body.activity?.slice(-12).map(event => ({ at: event.at, type: event.type, summary: event.summary, cursor: event.cursor })),
  };
}
const workResponse = await fetch(`${base}/api/work`);
if (!workResponse.ok) throw new Error(`work HTTP ${workResponse.status}`);
const work = await workResponse.json();
const epic = work.epics?.find(value => value.id === 'DKT-1');
console.log(JSON.stringify({ at: new Date().toISOString(), details, epic: epic && { id: epic.id, status: epic.status, children: epic.children, child_counts: epic.child_counts } }));
