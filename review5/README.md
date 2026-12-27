# DKT-833 round 5 — CHANGES

Reviewed f71d65bf11ad9e2c82faaf45020ee8dcbc1bdc64..5a07ee98d17f63acc99ad32661e063c8ef4c9c61 against main a9848e612f239e468b09c703a4f6fca79035fee2. Remote eps5000/dkt-833-round4 matched the pin before and after. Only evidence files are on this branch.

| Requirement | Verdict | Evidence |
|---|---|---|
| A, supplied total above row count | PASS | Separate RED/GREEN and outbound assertions |
| B, contradictory paired execution host | PASS | Base passes, round 4 fails, head passes both the no-parent and strict anonymous checks |
| All six previous cases | PASS | No worse placement than base |
| Unequivocally paired rows | PASS | No seed or child authority, complete coverage with either form |
| New host shapes | HIGH | A covered SSH repository can authorize a local turn on a different machine |
| Documentation alignment | PASS for requested changes | BUILD_SPEC:1031 and DKT-590:26–28 now agree on partial pages and paired omission |

## HIGH — SSH rows can place a local log

Run `TMPDIR=/workspaces/tmp node review5/hosts.mjs`. The **separate repositories** case needs no shared repository ID across hosts. There is one registered local workspace at c:/registered (repo B). An SSH machine has its own c:/registered (repo A) and a dedicated c:/elsewhere/fr-123 in repo A. A local Claude response has cwd c:/elsewhere/fr-123/src. The local machine has no such registered worktree. All rows have matching hostId and identity.executionHostId, exact embedded paths, null branches and distinct IDs. The page covers local and ssh:orchard, omits one paired runtime with its selector and returns all three rows.

| Code | POST workspace | Records | Outside rows | Coverage |
|---|---|---:|---:|---|
| a9848e61 | none | 0 | 1 | incomplete |
| f71d65bf | c:/elsewhere/fr-123 | 1 | 0 | complete |
| 5a07ee98 | c:/elsewhere/fr-123 | 1 | 0 | complete |

This is a newly identified round-4 regression relative to main, still present in round 5. The paired omission made base reject the inventory. It is a synthetic supported input shape, not an assertion about the owner's current fleet. The installed `orca worktree list --help` distinguishes the execution host owning each row from the runtime covering both local and SSH targets. The same drive spelling on two machines proves no relationship. BUILD_SPEC:1029 limits attribution to registered local worktrees.

In tools/docket-sync/sources/usage-outside.mjs:39–55 an SSH host can be covered. Lines 75–88 check consistency and exclude only paired hosts. Lines 110–114 match the SSH seed by path alone and use its repo ID to authorize the SSH child. Lines 149–155 and 197–208 then mint a local proof. The POST carries the local session and the SSH-derived workspace. server/src/domain/usage.ts:225–233 can book it to FR-123 when that ticket exists. The no-child control stays anonymous. SSH child alone, SSH seed alone and both SSH rows also failed. Undeclared SSH and contradictory SSH claims were correctly ambiguous and anonymous.

Keep host coverage distinct from placement authority. Validate host evidence first, then prevent SSH rows from seeding or granting local placement without independent proof of locality. Retain the requirement to reject omitted SSH hosts. Test the separate-repositories POST with zero records and one outside response. No backlog or cadence change is needed.

## Six-case comparison

Unchanged probes from 77a29752066f98c0af0e8c85ba55be807a2b3fbf. Each cell gives workspace / outside rows / coverage. Parent means c:/orchard and child means c:/orchard/fr-123. Every incomplete cell also logged ambiguity. Each placed cell sent one record.

| Case | a9848e61 | f71d65bf | 5a07ee98 |
|---|---|---|---|
| Full page, paired omitted | parent / 0 / incomplete | child / 0 / complete | child / 0 / complete |
| Truncated | parent / 0 / incomplete | parent / 0 / incomplete | none / 1 / incomplete |
| totalCount 2, one row | parent / 0 / incomplete | parent / 0 / complete | none / 1 / incomplete |
| Local child with paired execution host | child / 0 / complete | parent / 0 / complete | none / 1 / incomplete |
| Numeric execution host | parent / 0 / incomplete | child / 0 / complete | none / 1 / incomplete |
| CLI prints valid reply then exits 2 | parent / 0 / incomplete | parent / 0 / incomplete | none / 1 / incomplete |

The head rejects incomplete pages at usage-outside.mjs:60–69, validates identity before exclusion at 75–88 and restricts parent matching at 197–208. It retires old ambiguous generations at 167–174. In hosts.mjs both paired identity variants and a paired seed stayed anonymous and complete. A real local child alongside the paired child was still placed. page.mjs passed all four boundaries at head.

## Independent regression proof

Docket get_item confirmed distinct checks ending PRJX and PRJY. Both RED commits changed only dkt833-coverage.test.ts. Ran archived sources with dependencies linked, generated compatibility, then from server ran `./node_modules/.bin/vitest run dkt833-coverage -t 'missing child'` for A or `-t 'B never substitutes the parent'` for B, combining filters with | where both apply. Copied the d9b581b1 test file onto the base and f71d65bf archives without changing their source. Initial archives lacked compatibility.generated.ts and loaded zero tests. Running node shared/scripts/generate-compatibility.mjs in each archive fixed setup.

| Source | A | B |
|---|---|---|
| a9848e61 | — | PASS, posts child |
| f71d65bf | FAIL, posts parent | FAIL, posts parent |
| 2d9848b07 | FAIL, posts parent | — |
| d9b581b11 | — | FAIL, posts parent |
| a14ba2664 | PASS | — |
| 5a07ee98d | PASS | PASS, anonymous |

B deliberately allows either the original child or anonymity. The separate contradictory-child case enforces the stricter head result. server/tests/integration/dkt833-coverage.test.ts:700–739 captures delivery and checks records, outside totals, coverage and privacy. Lines 741–755 test both unequivocal paired variants.

## Additional verification

Node 22.23.5, TMPDIR=/workspaces/tmp. pnpm install --frozen-lockfile and pnpm --filter @docket/shared build passed. pnpm --filter @docket/server test dkt833 dkt820 dkt590 docket-sync orca-presence runner dkt587-usage-reader passed 312/312. git diff --check and Prettier on all four changed files passed. The four commits have the requested noreply identity.

Full pnpm test passed (shared 1,286, web 1,627, server 10,393 with 13 skips). pnpm lint, pnpm typecheck and pnpm format:check passed at pin. node --test tools/docket-chats/tests/*.test.mjs tools/docket-sync/tests/*.test.mjs plus node --test on the remaining nine tracked tools test.mjs files passed 1,036 with 8 skips. No flake reruns. I did not independently rerun the four unnamed browser checks. The read-only dispatch bars Docket changes and the local Playwright stack would require registering temporary resources.

To repeat the matrix, copy review5 into a checkout of each revision and run node review5/nested.mjs, node review5/page.mjs and node review5/hosts.mjs. The nested probe is expected to exit 1 on the two older revisions. The hosts probe exits 1 on head for the four SSH cases. The diagnostic columns are case, workspace, record count, outside count, coverage complete and registry ambiguous. The page boundary probe was evaluated on head.
