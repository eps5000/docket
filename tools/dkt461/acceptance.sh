#!/usr/bin/env bash
set -euo pipefail
# Run both DKT-478 comparisons and the full test suite on one throwaway devbox.
# acceptance.sh <fix-sha> <main-before-sha>
FIX=$1
MAIN=$2
MICRO=30 DKT461_BENCH_DIR=/workspaces/bench-micro \
  bash tools/dkt461/box.sh 6 60 3 0 e901c429 "$FIX" | tee /workspaces/dkt478-micro.log
node tools/dkt461/acceptance-summary.mjs /workspaces/dkt478-micro.log e901c429 "$FIX" micro
DKT461_BENCH_DIR=/workspaces/bench-replay \
  bash tools/dkt461/box.sh 3 300 2 0 649428ac "$MAIN" "$FIX" | tee /workspaces/dkt478-replay.log
node tools/dkt461/acceptance-summary.mjs /workspaces/dkt478-replay.log 649428ac "$FIX" replay
node tools/dkt461/acceptance-summary.mjs /workspaces/dkt478-replay.log "$MAIN" "$FIX" replay
pnpm test
