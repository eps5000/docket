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
docker run --rm --network none --read-only --tmpfs /tmp --memory 2g \
  --mount "type=volume,source=$copy_volume,target=/data" \
  dkt455-rehearsal:large /data/docket.db RCP 2026-11-14T12:00:00.000Z
