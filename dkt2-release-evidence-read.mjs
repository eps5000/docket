const base = 'http://127.0.0.1:7420';
const ids = ['DKT-2', 'DKT-9', 'DKT-10', 'DKT-16', 'DKT-19', 'DKT-34', 'DKT-35', 'DKT-39', 'DKT-40', 'DKT-41'];
for (const id of ids) {
  const response = await fetch(`${base}/api/items/${id}`);
  if (!response.ok) throw new Error(`${id} HTTP ${response.status}`);
  const body = await response.json();
  const i = body.item;
  const latest = body.activity?.slice(0, 15).map(x => ({ at: x.at, type: x.type, summary: x.summary, cursor: x.cursor }));
  console.log(JSON.stringify({ id, status: i.status, version: i.version, lead: i.lead,
    checklist: i.checklist && { work: i.checklist.work?.map(x => ({ id: x.id, state: x.state, text: x.text })), checks: i.checklist.checks?.map(x => ({ id: x.id, state: x.state, text: x.text, evidence: x.evidence })), human_review: i.checklist.human_review },
    acceptance: i.acceptance, known_gaps: i.known_gaps, notes: i.notes?.slice(-5), decisions: body.decisions,
    links: body.links, problems: body.problems?.map(x => ({ kind: x.kind, id: x.id, reason: x.reason })), activity: latest }));
}
