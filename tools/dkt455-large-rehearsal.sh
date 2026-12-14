#!/usr/bin/env bash
# Synthetic, disposable 500,000-event proof on the devbox. No private copy.
set -euo pipefail

copy_volume="dkt455-seeded-$$"
docker volume create "$copy_volume" >/dev/null
cleanup() { docker volume rm "$copy_volume" >/dev/null; }
trap cleanup EXIT

docker build -f docker/Dockerfile -t dkt455-base:large .
docker build -f tools/dkt455-cutover.Dockerfile --build-arg BASE=dkt455-base:large -t dkt455-rehearsal:large .
docker run --rm -i --network none --read-only --tmpfs /tmp --memory 2g \
  --mount "type=volume,source=$copy_volume,target=/data" \
  -e DKT455_SEED_EVENTS=500000 --entrypoint node dkt455-base:large \
  --input-type=module - < tools/dkt455-seed-rehearsal.mjs
docker run --rm -i --network none --read-only --tmpfs /tmp --memory 2g \
  --mount "type=volume,source=$copy_volume,target=/data" \
  --entrypoint node dkt455-base:large --input-type=module - <<'JS'
import { openDb } from '/app/server/dist/db/client.js';
import { NON_READY_LOSS_WAKE_SQL } from '/app/server/dist/domain/dispatcher.js';
const db = openDb('/data/docket.db');
try {
  const plan = db.sqlite.prepare(`EXPLAIN QUERY PLAN ${NON_READY_LOSS_WAKE_SQL}`).all()
    .map((row) => row.detail);
  const indexed = [
    /SEARCH d USING (?:COVERING )?INDEX dispatches_project_state/,
    /SEARCH other USING (?:COVERING )?INDEX runs_item/,
    /SEARCH e USING (?:COVERING )?INDEX events_item_type_seq/,
  ].every((pattern) => plan.some((step) => pattern.test(step)));
  const eventScans = plan.filter((step) => /\bSCAN (?:events|e)\b/.test(step)).length;
  process.stdout.write(JSON.stringify({wake_query_indexed:indexed,events_scanned:eventScans})+'\n');
  if (!indexed || eventScans) process.exitCode = 1;
} finally {
  db.sqlite.close();
}
JS
docker run --rm --network none --read-only --tmpfs /tmp --memory 2g \
  --mount "type=volume,source=$copy_volume,target=/data" \
  dkt455-rehearsal:large /data/docket.db RCP 2026-11-14T12:00:00.000Z
