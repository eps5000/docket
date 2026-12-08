import { createGh } from './tools/docket-sync/lib/gh.mjs';
import { collectWith } from './tools/docket-sync/lib/github.mjs';

const result = await collectWith(createGh(), {
  state: { repos: { 'eps5000/docket': { since: '2026-11-28T10:52:57.000Z' } } },
  log: () => {},
  signal: undefined,
  settings: { enabled: true, repos: [{ repo: 'eps5000/docket', projects: ['DKT'] }] },
});
const prs = [249, 258].map((number) => {
  const pr = result.records.find((record) => record.key === `eps5000/docket#${number}`);
  return { number, found: Boolean(pr), workflow_runs: pr?.workflow_runs ?? null };
});
console.log(JSON.stringify({
  prs,
  repo_ok: result.records.find((record) => record.key === 'repo:eps5000/docket')?.ok ?? null,
  next_ci_offset: result.state.next_ci_offset ?? null,
}));
