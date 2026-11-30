# Docket measurement

Run from the repository root after `pnpm install`:

```text
node tools/docket-measure/measure.cjs --from 2026-11-24 --to 2026-11-30 --project DKT
```

The range is UTC, inclusive at `--from` and exclusive at `--to`. Dates or UTC timestamps are accepted. The command copies `docket.db`, its WAL and SHM from the running `docket` container with `docker cp` into a unique OS temporary directory, opens the copy read-only, prints Markdown, and removes the copy on exit. It does not write a report file in the repo. Add `--json` for machine-readable stdout.

To reuse a database copy already made with `docker cp`, pass `--db` with the `docket.db` path under the OS temporary directory. Paths outside that directory are rejected. The original DKT-52 baseline used a 2026-11-29 18:29 UTC snapshot; use `--as-of 2026-11-29T18:29:00Z` when measuring its GF before window, whose `--to` date is earlier than the snapshot. `--as-of` controls contextual records such as epic starts and readiness that the original script read from the full snapshot.

The five refusal counters use persisted event `data.code` values. A zero means there is no recorded refusal for that code; Docket does not currently persist every refused call, so zero is not proof that no attempt occurred. Producer identities use the recorded epic producer when present, then the DKT-52 label and run inference. The JSON includes per-row detail; keep database copies and that output private.

```text
node --test tools/docket-measure/measure.test.cjs
```
