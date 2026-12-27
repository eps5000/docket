# DKT-833 round 6 — CHANGES

**HIGH — conflicting branch claims for one local worktree can charge the wrong ticket.** Apply the stop rule in 307543 and take this to the owner. The supplied enumeration and all three previous probes pass on the pin. The new input is outside that enumeration. No production data was queried or changed.

Reviewed 5a07ee98d17f63acc99ad32661e063c8ef4c9c61..cb91190cdf97c2d931e3dd5ee73b157eebc5c53e, against original main a9848e612f239e468b09c703a4f6fca79035fee2. Remote eps5000/dkt-833-round4 matched the pin before and after. All four commits have the requested author and committer.

| Check | Verdict | Evidence |
|---|---|---|
| Ownership partition | PASS for coherent rows | usage-outside.mjs:36–105, 150–170 |
| Covered SSH without authority | PASS | Four round-5 counterexamples now anonymous and complete |
| Complete hostless pages | PASS | Absent and empty scope, exact and descendant cwds |
| Fixture and docs changes | PASS for the intended cases | Positive assertions unchanged, DKT-833 cited |
| Supplied enumeration | PASS within its axes | 6,912 ordered POST checks, zero omissions from the stated cross product |
| Extended enumeration | CHANGES | 2,340 additional cases, 12 differences across three classes below |

## 1. HIGH — contradictory local branch claims

Run conflict.test.ts as described below. A registered seed and a dedicated folder c:/elsewhere/fr-123 are in the same repository. Two rows have **the same local host, execution host, instance ID, worktree ID, path and repository**. One says refs/heads/owner/fr-999-other and the other refs/heads/owner/fr-123-fix. The page is untruncated, totalCount equals its length, and only a paired runtime is omitted.

| Actual POST and server attribution | Main | Round 5 | Round 6 |
|---|---|---|---|
| Only FR-999 branch at FR-123 path | anonymous, partial | anonymous, complete | anonymous, complete |
| Both branch claims, either order | anonymous, partial | FR-123, complete | FR-123, complete |

The test feeds the captured record directly to the server's attribute function with both tickets live and no overlapping run. Each conflicting order produced one record assigned to FR-123, zero outside rows and complete coverage. If FR-999 is the current checkout and the matching row is stale, the usage is misattributed. The payload has no evidence deciding which claim is current. This is a constructed malformed reply, not evidence that the owner's CLI emitted one. Two branches cannot both be current for one instance, but both claims can occur in JSON.

BUILD_SPEC:1029 requires matching folder and branch. In tools/docket-sync/sources/usage-outside.mjs:91–104 each row is classified independently. Lines 129–146 drop only the mismatching candidate. The matching duplicate survives and lines 169–170 register it. Lines 216–224 grant the proof. server/src/domain/usage.ts:225–233 and 1106–1107 rely on that proof. The matching duplicate alone changes the result. No remote row is needed to seed or grant placement.

With the paired omission this is worse than main and already present in round 5. Without omissions even main accepts the conflict, so the underlying per-row branch handling predates the PR. This is distinct from the fixed SSH case. A safe result for the contradiction would discard the conflicting evidence, keep the response anonymous and leave coverage incomplete. The producer reserved the decision for the owner.

## 2. MEDIUM — losing page integrity re-enables exact placement on a hostless page

In axes.mjs a valid hostless page for c:/registered and an exact cwd produces zero records, one outside row and complete coverage. Changing only truncated to true or totalCount from 1 to 2 produces a **placed** c:/registered record, zero outside rows and incomplete coverage. Both absent scope and {} exhibit the reversal. The previous revisions also posted this exact registration on these incomplete pages.

At usage-outside.mjs:72–89 the early return loses the legacy flag. Lines 153–167 put direct registrations back and line 221 allows an exact match. This conflicts with the producer's unconditional hostless anonymity rule. DKT-590:28 also preserves exact matches for incomplete pages, so this intersection needs explicit precedence. I did not count this as a second proven wrong-ticket assignment. The scoped exact-truncated control correctly retained the registration.

## 3. MEDIUM — malformed excluded rows can certify coverage

The hostless page with id "not-a-worktree" and nonempty path is accepted. More decisively, a JSON path containing a NUL is accepted for hostless, declared SSH and paired rows. Each POST reports complete coverage and one outside row with no ambiguity. The local control blocks completion. Main and round 5 blocked the malformed hostless ID and the hostless and SSH NUL cases. The paired NUL case also passed in round 5. A well-formed SSH POSIX path correctly stays anonymous and complete on the pin.

Lines 91–105 validate nonempty strings only. Lines 112–126 perform stronger checks only on local evidence. This leaves objectively invalid paths outside the malformed-row gate in 307543/307571. A host-neutral validity check must still allow legitimate remote POSIX paths. No wrong placement was observed in these five cases.

## Enumeration audit

server/tests/integration/dkt833-hosts.test.ts:27–53 lists six owner cases, six execution values, three path relations, two repository IDs, four omission sets, four page states and two orders. The product is 6 × 6 × 3 × 2 × 4 × 4 × 2 = 6,912. No combination in that product is dropped as impossible. The “other” execution can be an unknown string, SSH or a non-string. Both orders are checked. The table and direct outcome expression at lines 87–100 are independent of production classification and path helpers. Only collect and deliver exercise the system. The model was committed in 8041247f before the structural change and is unchanged at head. Authorship intent cannot be proved from history. It already passed at 8041247f on the intermediate SSH fix, while the separate legacy tests failed there.

The equal-path case tests seed authority with a fixed unrelated local child. It does **not** put the log cwd at the registration. Every modeled row has a null branch, a valid UUID and matching embedded path. One row is always local. No scenario supplies two claims about the same local instance. Lines 141–151 correctly check actual records, anonymous totals, coverage and the ambiguity event.

axes.mjs adds independent variation of the two owners, identity shape, branch agreement, exact cwd, order, repo, two scopes for hostless rows, a third level of nesting, malformed excluded rows and repeated conflicting worktree evidence. Its first 2,304 combinations and next 18 legacy/deep controls all passed. The remaining 18 cases gave six controls and twelve counterexamples (three branch conflicts including the no-omission control, four hostless partials and five invalid excluded rows). Each call serializes the input through JSON and checks a real delivery, including conservation of the one response and its output. No model imported a production admission function.

## Fixture and legacy audit

- server/tests/unit/b63-usage-collector.test.ts:213–253 cites DKT-833 and adds hostId and local scope. The original six positive folders, mismatch and foreign controls, Claude and Codex records, workspace and numeric assertions remain intact.
- server/tests/unit/dkt590-reader.test.ts:1541–1547 and 1654–1660 cite DKT-833 and only add local evidence. The valid embedded variant still places, while missing, empty and conflicting embedded roots retain their negative assertions.
- server/tests/integration/dkt833-coverage.test.ts:421 names DKT-833 ruling 307571 on the flipped empty-inventory expectation. Lines 796–818 check the SSH POSTs. Lines 820 onward check both legacy scopes with zero records, one outside row, completion and no ambiguity. BUILD_SPEC:1031 and DKT-590:26–28 remove the prior hostless authority.

## Full comparison of the previous probes

A means anonymous (zero records, one outside row). P is c:/orchard, N is c:/orchard/fr-123 and E is c:/elsewhere/fr-123 (one placed record and zero outside rows). ✓ means complete and unambiguous. × means partial and ambiguous. The scripts are unchanged from a54eaf30.

| nested.mjs | Main | Round 5 | Round 6 |
|---|---|---|---|
| Full | P × | N ✓ | N ✓ |
| Truncated | P × | A × | A × |
| Missing child, count mismatch | P × | A × | A × |
| Local child, paired execution | N ✓ | A × | A × |
| Numeric execution host | P × | A × | A × |
| CLI exits 2 | P × | A × | A × |

| hosts.mjs | Main | Round 5 | Round 6 |
|---|---|---|---|
| Local control | A × | E ✓ | E ✓ |
| No child | A × | A ✓ | A ✓ |
| Paired both | A × | A ✓ | A ✓ |
| Paired host only | A × | A ✓ | A ✓ |
| Paired seed | A × | A ✓ | A ✓ |
| Mixed paired and local | A × | E ✓ | E ✓ |
| Undeclared SSH | A × | A × | A × |
| Contradictory SSH | A × | A × | A × |
| SSH child | A × | E ✓ | A ✓ |
| SSH seed | A × | E ✓ | A ✓ |
| SSH only | A × | E ✓ | A ✓ |
| Separate repositories | A × | E ✓ | A ✓ |

| page.mjs | Main | Round 5 | Round 6 |
|---|---|---|---|
| 200 of 619, truncated | × | × | × |
| 619 of 619 | × | ✓ | ✓ |
| 5,000 | × | ✓ | ✓ |
| 5,001 | × | × | × |

For the base page probe only, I also collected results with a non-stopping assertion because the original stopped at the 619-row case. No prior probe regressed.

## Reproduction and verification

Use Node 22.23.5 and export TMPDIR=/workspaces/tmp. At each revision, place the evidence folder in review6. I used git archive for comparison checkouts with linked node_modules and generated compatibility for Vitest. The tests operate on temporary fixtures and intercept POSTs locally.

- Run node review6/nested.mjs, node review6/hosts.mjs, node review6/page.mjs and node review6/axes.mjs. The first three pass at head. The fourth exits 1 with 12 differences. The diagnostic columns are workspace, outside row count, coverage complete and ambiguity. The older revisions are controls, not expected to pass the new rules.
- Copy review6/conflict.test.ts into server/tests/integration in a disposable checkout, run node shared/scripts/generate-compatibility.mjs and then pnpm --dir server exec vitest run tests/integration/conflict.test.ts. Main passes. Round 5 and round 6 fail for both conflicting orders. The test calls actual collector, delivery and server attribution code, with a synthetic ticket map. It does not write a server database.
- At 50c2de27 the four “covered SSH cannot place” tests failed. At 8041247f both “legacy scope” tests failed while all six matrix tests passed. These are test-only commits. I used the RED revisions solely to verify regression tests. At the pin all 366 focused tests passed with pnpm --filter @docket/server test dkt833 dkt820 dkt590 docket-sync orca-presence runner dkt587-usage-reader b63-usage-collector.
- pnpm install --frozen-lockfile, pnpm --filter @docket/shared build, pnpm lint, pnpm typecheck, pnpm format:check and git diff --check passed. node --test --test-concurrency=2 on the tracked tools test.mjs files passed 1,036 with eight skips on the first run. Playwright belongs to the coordinator. No DKT-836 issue raised.
- Full pnpm test passed with 1,286 shared, 1,627 web and 10,409 server tests, with 13 server skips. No reruns.
