#!/usr/bin/env bash
set -euo pipefail
node_path=$1
program=$2
config=$3
main_pid=$4
"$node_path" "$program" stop --config "$config"
for ((i=0; i<180; i++)); do
  if ! kill -0 "$main_pid" 2>/dev/null; then exit 0; fi
  sleep 1
done
echo 'Updater did not stop cooperatively in 180 seconds.' >&2
exit 1
