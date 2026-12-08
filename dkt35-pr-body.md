## Scope

DKT-35 fake-provider contract and fail-closed startup model. The diff is limited to three new `docker/smoke/task-auth-broker.*` files and one CI test-collection line. The module accepts only synthetic provider/key values and invokes only a task-profile Node fixture, not an installed client or a real broker.

## Evidence

- Independent source/privacy/behavior review PASS at `da5fed8cf25da36f5bd17bc8ab4a63eb25adf5ea`; prior findings about no-op revocation and forged provider errors were corrected and re-reviewed.
- Focused fake-provider tests: 8/8 PASS. Normal CI Node collection: 118/118 PASS. Prettier 3.10.1 and diff check PASS.
- Exact Docket registry: `file:dkt-auth-broker` owns the three new files; `file:dkt-smoke-ci` owns `.github/workflows/ci.yml`. Docket reports no overlap, lease or radar conflict.

## Boundary

Source-only. A task-only API credential broker, account/billing-bound real leases, installed Codex/Claude tool containment, and actual Orca Dispatch environment binding remain unproven. This PR does not authorize a real client, Docker/host action, DKT-10 checks, or DKT-2 Release.
