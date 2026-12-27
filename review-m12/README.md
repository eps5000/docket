# DKT-833 M1/M2 delta — CHANGES

Reviewed cb91190cdf97c2d931e3dd5ee73b157eebc5c53e..7b08b05d0df402381fdc3e839affa5f34b0935da. Original comparison base a9848e612f239e468b09c703a4f6fca79035fee2. The checkout stayed at 7b08b05d. Remote eps5000/dkt-833-round4 matched 1ce0edbde962dc4de671af8a32865c1af48b979d before and after. I checked that its parent is the review pin and did not inspect or execute its changes.

| Check | Verdict |
|---|---|
| M1, hostless partials | PASS. Four original failures and all 32 extra partial cases now match the ruling. |
| M2, original malformed IDs and NUL paths | PASS. All five original failures are now ambiguous and incomplete. |
| M2, contradictory composite ID | MEDIUM. Six new cases still certify malformed excluded rows. |
| 307835, distinct IDs | PASS. Local child placed, complete. |
| 307835, same ID | FAIL at the requested pin. It places the local child. This is unchanged from cb91190c and belongs to duplicate handling, separate from the M1/M2 delta. |

## MEDIUM — inconsistent embedded POSIX or UNC paths still certify coverage

In extra.mjs the row has path /srv/project but id aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa::/srv/other, null branch, one returned row, totalCount 1 and truncated false. The paths name different directories without any normalization ambiguity. I tested a hostless page, covered SSH and an unequivocally paired row. All three produced zero records, one outside total, coverage_complete true and no ambiguity event. Three equivalent UNC mismatches gave the same result. The matching and normalized controls passed. The analogous c:/project versus c:/other row correctly blocked coverage.

At tools/docket-sync/sources/usage-outside.mjs:80–86 drive paths are checked against the embedded path. Otherwise the predicate requires only that both paths parse on a common platform. It does not compare the canonical results. At lines 112–118 excluded rows bypass any later comparison. This is a single contradictory composite identifier, independent of duplicate resolution. It is a residual validation gap relative to the stated repository-plus-path ID contract and the malformed-row rule. It existed on cb91190c. Main blocked all six shapes, although the generic host rules there also blocked valid controls. I observed false completion without a wrong placement. Require a common platform on which the two canonical forms agree, without requiring a local Windows reading for valid remote rows.

## Split case under 307835

Both cases in hosts.mjs hold the drive path constant and change only the paired repository UUID. The paired and local rows each carry consistent execution identities. With distinct IDs the local seed and child justify one record. With identical IDs the ruling requires zero records, one anonymous total and complete coverage. The pin posts one record and zero outside totals in both. Lines 112–118 discard the paired row without retaining its ID for the local comparison. This is an attribution risk if this parent ships alone. The same outcome on cb91190c shows that M1/M2 did not introduce it. I make no claim about the held tip. The three prior same-instance branch cases were run as observations only.

## Complete comparisons

matrix.csv contains all 2,340 ordered comparisons with workspace, outside count, completeness and ambiguity on each revision. Four hostless exact records became anonymous and five invalid excluded rows ceased certifying coverage. The other 2,331 outcomes are unchanged from cb91190c. The 2,337 in-scope assertions pass at 7b08b05d. There was no new placement in the delta. The first 2,304 scenario arrays encode seed owner, child owner, path, cwd, repository, branch and reversed order. The same prior oracle on main differs in 1,180 in-scope cells, mostly because main rejects paired omissions.

A means anonymous with one outside row. P, N and E mean one record and zero outside rows for c:/orchard, c:/orchard/fr-123 and c:/elsewhere/fr-123 respectively. ✓ means complete with no ambiguity and × means incomplete with ambiguity.

| Nested | a9848e61 | cb91190c | 7b08b05d |
|---|---|---|---|
| Full | P × | N ✓ | N ✓ |
| Truncated | P × | A × | A × |
| Missing child, count mismatch | P × | A × | A × |
| Local child, paired execution | N ✓ | A × | A × |
| Numeric execution host | P × | A × | A × |
| CLI exits 2 | P × | A × | A × |

| Host | a9848e61 | cb91190c | 7b08b05d |
|---|---|---|---|
| Local control | A × | E ✓ | E ✓ |
| No child | A × | A ✓ | A ✓ |
| Paired both | A × | A ✓ | A ✓ |
| Paired host only | A × | A ✓ | A ✓ |
| Paired seed | A × | A ✓ | A ✓ |
| Mixed, distinct IDs | A × | E ✓ | E ✓ |
| Mixed, same ID | A × | E ✓ | E ✓ |
| Undeclared SSH | A × | A × | A × |
| Contradictory SSH | A × | A × | A × |
| SSH child | A × | A ✓ | A ✓ |
| SSH seed | A × | A ✓ | A ✓ |
| SSH only | A × | A ✓ | A ✓ |
| Separate repositories | A × | A ✓ | A ✓ |

| Page | a9848e61 | cb91190c | 7b08b05d |
|---|---|---|---|
| 200 of 619, truncated | × | × | × |
| 619 of 619 | × | ✓ | ✓ |
| 5,000 | × | ✓ | ✓ |
| 5,001 | × | × | × |

## Verification

Node 22.23.5 with TMPDIR=/workspaces/tmp. I used git archive for the comparisons, with the same evidence scripts in each checkout. Run node review-m12/NAME.mjs for nested, page, axes, hosts and extra. SAVE_ROWS=1 enables per-case JSON in axes. On the pin, nested, page and axes pass. Hosts exits 1 for same ID only. Extra exits 1 for the six path contradictions out of 62 probes. The initial UNC fixture had incorrectly escaped separators. I corrected the fixture, verified the matching UNC control and reran all three revisions. observed.txt includes the corrected output. Fixtures use JSON and captured POSTs without contacting production.

- pnpm install --frozen-lockfile and pnpm --filter @docket/shared build passed.
- At test-only 2f18d89f, vitest run dkt833-coverage -t 'M1 |M2 ' produced 14 expected failures and four passing controls. At the review pin, pnpm --filter @docket/server test dkt833 dkt820 dkt590 docket-sync orca-presence runner dkt587-usage-reader b63-usage-collector passed all 385 tests in 15 files.
- git diff --check passed. Prettier checked the four changed files and ESLint checked the two source/test files successfully. This delta review did not rerun the entire workspace or browsers.
