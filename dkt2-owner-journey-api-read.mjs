const base = 'http://127.0.0.1:7420';
const workResponse = await fetch(`${base}/api/work`);
if (!workResponse.ok) throw new Error(`work HTTP ${workResponse.status}`);
const work = await workResponse.json();
const needsResponse = await fetch(`${base}/api/needs-you`);
const needs = needsResponse.ok ? await needsResponse.json() : null;
const epic = work.epics?.find(value => value.id === 'DKT-1');
const items = Object.fromEntries((work.items ?? []).filter(value => ['DKT-2', 'DKT-10', 'DKT-34', 'DKT-35', 'DKT-40', 'DKT-41'].includes(value.id)).map(value => [value.id, { status: value.status, lead: value.lead, activity: value.activity, github: value.github }]));
console.log(JSON.stringify({ at: new Date().toISOString(), work: { epic: epic && { id: epic.id, status: epic.status, children: epic.children, activity: epic.activity, github: epic.github }, items, filter_counts: work.filter_counts }, needs_you: { http: needsResponse.status, keys: needs && Object.keys(needs), counts: needs?.counts, total: needs?.total } }));
