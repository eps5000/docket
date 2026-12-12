#!/bin/sh
set -eu
if [ "$#" -ne 3 ]; then
  echo 'Usage: launch.sh CONFIG DOCKET_URL HOST_KEY_FILE' >&2
  exit 2
fi
DOCKET_CHATS_URL=$2
DOCKET_SYNC_HOST_KEY_FILE=$3
export DOCKET_CHATS_URL DOCKET_SYNC_HOST_KEY_FILE
exec node "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/docket-chats.mjs" "$1"
