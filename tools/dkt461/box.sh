#!/usr/bin/env bash
# DKT-461, on the devbox: build commits, seed once with the first, then replay them.
# box.sh <rounds> <seconds> <parallel> <prof 0|1> <sha...>   (the first sha is the base that seeds)
set -euo pipefail
ROUNDS=$1; SECS=$2; PAR=$3; PROF=$4; shift 4
B=/workspaces/bench; mkdir -p $B
node --version; nproc; free -g | sed -n 2p
for c in "$@"; do (
  mkdir -p $B/$c; git archive ${c%%+*} | tar -x -C $B/$c; cd $B/$c
  pnpm install --frozen-lockfile --prefer-offline >install.log 2>&1 || { tail -5 install.log; exit 1; }
  pnpm --filter @docket/shared build >build.log 2>&1 && pnpm --filter @docket/server build >>build.log 2>&1 || { tail -20 build.log; exit 1; }
  # "<sha>+nostall": the same build with DKT-406's stalled-epic pass left out of Needs you.
  if [[ $c == *+nostall ]]; then
    grep -q 'problemSet(r, scope, undefined, true)' server/dist/domain/views.js || { echo "no stall call in $c"; exit 1; }
    sed -i 's/problemSet(r, scope, undefined, true)/problemSet(r, scope, undefined, false)/' server/dist/domain/views.js
  fi
  echo "built $c"
) & while [ $(jobs -rp | wc -l) -ge 4 ]; do wait -n; done; done; wait
node tools/dkt461/seed.mjs $B/$1 $B/seed
# One boot on the base writes the first-boot records production already has.
node tools/dkt461/replay.mjs --build=$B/$1 --data=$B/seed --label=warmup --seconds=1 --keepdata=$B/seeded >/dev/null
du -sh $B/seeded/docket.db
shas=("$@"); n=${#shas[@]}; job=0
for r in $(seq 1 $ROUNDS); do for i in $(seq 0 $((n-1))); do
  c=${shas[$(( (i + (r-1)*2) % n ))]}; slot=$((job % PAR)); job=$((job+1))
  (
    extra=""; [ -n "${MICRO:-}" ] && extra="--micro=$MICRO"; [ "$PROF" = 1 ] && extra="--prof=$B/prof-$c-$r"
    node tools/dkt461/replay.mjs --build=$B/$c --data=$B/seeded --label=$c --seconds=$SECS --port=$((17500+slot)) --cpu=$((slot*2)),$((slot*2+1)) $extra | sed "s/^/R$r S$slot /"
    if [ "$PROF" = 1 ]; then echo "#### profile $c r$r"; node tools/dkt461/prof.mjs $B/prof-$c-$r 8000; fi
  ) &
  [ $((job % PAR)) -eq 0 ] && wait
done; done; wait
