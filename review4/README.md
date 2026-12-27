# DKT-833 round 4 — CHANGES

Reviewed a9848e612f239e468b09c703a4f6fca79035fee2..f71d65bf11ad9e2c82faaf45020ee8dcbc1bdc64. Fetched and confirmed remote eps5000/dkt-833-round4 at the pin before review and again before publication. Only evidence files added here.

| Check | Verdict | Evidence |
|---|---|---|
| Q1 paired omissions | PASS on supplied shape | page.mjs and dkt833-coverage.test.ts:526–601 |
| Q2 nested attribution | HIGH | nested.mjs full vs truncated, countMismatch, nonzero |
| Q3 malformed row identity | HIGH | nested.mjs conflictingHost and unknownExecutionHost |
| Q4 inventory, privacy and placement | CHANGES | Protocol unchanged but incorrect placement and false completion reach it |
| Q5 RED/GREEN | PASS | 8 expected failures on RED, 290 passes on pin |
| Q6 documentation | LOW | docs/BUILD_SPEC.md:1031 contradicts docs/decisions/DKT-590.md:26 |
| Q7 other | No further findings | DKT-836 excluded |

## Placement evidence

The test runs the actual collector, deliveryKey and deliver with a synthetic Claude response at c:/orchard/fr-123/src. Only c:/orchard is registered. Its Orca row seeds a dedicated child in the same repository. Each case starts cold. Captured POSTs contained one placed record and zero outside rows in every case.

| Reply | Pin POST workspace | Pin ambiguous / complete | Base POST workspace | Base ambiguous / complete |
|---|---|---|---|---|
| Full, paired omitted | child | no / yes | parent | yes / no |
| Truncated, child absent | parent | yes / no | parent | yes / no |
| totalCount 2, one row, truncated false | parent | no / yes | parent | yes / no |
| Child local, identity.executionHostId paired, no omissions | parent | no / yes | child | no / yes |
| Child local, executionHostId 42, paired omitted | child | no / yes | parent | yes / no |
| CLI prints full reply then exits 2 | parent | yes / no | parent | yes / no |

1. **HIGH — incomplete inventory still assigns a broader workspace.** tools/docket-sync/sources/usage.mjs:100–125 requests one page with --limit 5000, a 16 MiB buffer and 15 s timeout. usage-outside.mjs:39–47 rejects literal truncation but ignores totalCount. Lines 117–124 retain explicit registrations even after rejection. Lines 158–166 authorize the first containing candidate. usage.mjs:689 blocks completion only. usage-outside.mjs:666,763 still send the parent. server/src/domain/usage.ts:215–216,225–233 would book coordinator parent overhead for project A instead of dedicated FR-123 for project FR when those mappings exist. Explicit truncation and exit failure inherited the fallback. The new paired exception now also certifies the contradictory count as complete. Validate supplied counts and keep possible nested turns anonymous when the inventory cannot establish the deepest match. Test the outgoing records and outside totals, beyond the empty extra worktree list checked at dkt833-coverage.test.ts:266.
2. **HIGH — new host filter silently removes a local child.** usage-outside.mjs:50–56 skips a row when either field looks paired, before checking contradictory local identity. The no-omissions case isolates a regression from base. An invalid numeric execution host is ignored too. Treat malformed or contradictory host evidence as ambiguous and withhold unsafe placement. Keep unequivocal paired rows excluded.
3. **LOW — conflicting normative documentation.** BUILD_SPEC still demands empty omissions. DKT-590:26 correctly describes the new paired exception and bounds but its valid-row requirement is not enforced for conflicting identities. Narrow the legacy wording too. Missing hostIds with an explicit local row.hostId causes rejection at lines 53–55, while rows lacking both can still qualify individually. README unchanged.

## Other checks

- usage-outside.mjs:12–13,20–37 requires an array including local, allowing only local, lowercase runtime: plus case-insensitive 8-4-4-4-12 hex UUID shape, or ssh: plus nonempty non-whitespace, non-pipe characters. Only paired IDs may be omitted. Selectors are ignored. No recognized local or SSH omission is accepted. Remote log ownership is an Orca contract assumption in DKT-590:26 and the supplied host evidence. The prefix alone cannot prove filesystem disjointness. The test at dkt833-coverage.test.ts:538 verifies exclusion before seeding and granting.
- dkt833-coverage.test.ts:239–266 “blocks coverage for an Orca” covers bad rows, list types, truncation and 5001. Lines 397–432 “Q1 rejects omittedHostIds”, “Q1 requires literal false” and “Q1 requires an explicit host scope” cover non-arrays and missing or wrongly typed flags. Lines 556–601 “round 4 refuses mixed omissions”, “requests the full Orca page” and “refuses malformed hostIds” cover invalid IDs, arguments and scope. nested.mjs nonzero proves ambiguity even with otherwise valid stdout.
- DKT-590 checks against acceptance and the decision record, with dkt833-coverage:30,159,309–395,434–524 and dkt833-pass:142–205. (1) Runner persists attempt before scan and reserves before reads (lib/runner.mjs:204–222, usage.mjs:373–379). (2) Generation stays opaque (usage-outside.mjs:135–138). (3) Batches retain witness, position and total (759–775). (4) Success follows save (runner.mjs:233–255). (5) Set fold still rejects incomplete, failed, stale and conflicting evidence (server/src/domain/usage-ingest/outside.ts:100–150), subject to the false completeness above. (6) Single delivery path and anonymous privacy remain structurally intact (usage-outside.mjs:578–603,663–689,697–780). No new host, runtime or count field reaches the wire. Placed records retain session and workspace, making the misplacement consequential. (7) Legacy capability gate remains at lines 760–772. DKT-820 readings and containment remain mandatory at lines 106–115,150–162. dkt820-usage-paths:71,95 and mixed-registration coverage pass unchanged in substance.
- Docket get_context and get_item supplied acceptance. get_changes returned abbreviated events 305903, 307155 and 307312 only. Used the dispatch for their detailed requirements and split, plus DKT v12 workflow from get_context DKT-1 because DKT-833 omitted workflow even at large budget. No host production replay performed. Backlog and cadence belong to DKT-836.

## Reproduction

Use TMPDIR=/workspaces/tmp, Node 22.23.5, pnpm install --frozen-lockfile and pnpm --filter @docket/shared build. Commands below ran from the repository root.

- At a7ee76b6fcf86183f68cf10e958311f7b9ffa35d, directly parented by base, only dkt833-coverage.test.ts changed. pnpm --filter @docket/server test dkt833-coverage -t 'round 4' ran the full file (pnpm consumed the filter). 51 passed and 8 failed on paired ambiguity, CLI arguments and six malformed hostIds. GREEN changes two exact list assertions to child membership checks because tree-0 through tree-200 also match ticket syntax. The initial failing ambiguity assertion remains.
- At pin, pnpm --filter @docket/server test dkt833 dkt820 dkt590 docket-sync orca-presence runner dkt587-usage-reader passed 290/290 across 13 files. node --test tools/docket-chats/tests/runner.test.mjs tools/docket-sync/tests/*.test.mjs passed 60/60. No flake reruns.
- node review4/page.mjs passed with 200/619 truncated rejected, 619/619 and 5000/5000 accepted, 5001 rejected. node review4/nested.mjs intentionally exits 1 on the five unsafe cases above. Compared the same script against git archive a9848e61 tools/docket-sync shared. An initial development run passed the diagnostic object directly and got missing_projection, corrected by using deliveryKey as the runner does.
