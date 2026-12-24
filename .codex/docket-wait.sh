#!/usr/bin/env bash
# Docket docket-wait. Blocks until a matching change, costing no model tokens, then
# prints the new cursor and one line per event. It survives a Docket restart.
# Usage: docket-wait.sh [--cursor N] [--project KEY] [--item ID] [--types a,b]
#                       [--production SHA | --decision ITEM [--decision-ref REF]]
#                       [--run RUN_ID] [--timeout SECONDS] [--url URL]
# Exit: 0 changed, 2 timed out (prints the cursor to pass next), 1 error.
export LC_ALL=C
cursor=''; project=''; item=''; types=''; production=''; decision=''; ref=''; seen=''; timeout=300; url="${DOCKET_URL:-}"; run="${DOCKET_RUN_ID:-}"
fail() { echo "docket-wait: $1" >&2; exit 1; }
while [ $# -gt 0 ]; do
  case $1 in -h|--help) sed -n '2,6p' "$0" | cut -c3-; exit 0 ;; esac
  [ $# -ge 2 ] || fail "$1 needs a value"
  case $1 in
    --cursor) cursor=$2 ;;
    --project) project=$2 ;;
    --item) item=$2 ;;
    --types) types=$2 ;;
    --production) production=$2 ;;
    --decision) decision=$2 ;;
    --decision-ref) ref=$2 ;;
    --run) run=$2 ;;
    --timeout) timeout=$2 ;;
    --url) url=$2 ;;
    *) fail "unknown option $1" ;;
  esac
  shift 2
done
case $timeout in ''|*[!0-9]*) fail '--timeout must be a whole number of seconds' ;; esac
case $cursor in *[!0-9]*) fail '--cursor must be a number' ;; esac
if [ -n "$production" ] || [ -n "$decision" ]; then
  [ -z "$cursor$project$item$types" ] || fail 'conditional waits cannot filter change events'
  [ -z "$production" ] || [ -z "$decision" ] || fail 'choose one wait condition'
fi
[ -z "$ref" ] || [ -n "$decision" ] || fail '--decision-ref requires --decision'
if [ -n "$production" ]; then
  [[ "$production" =~ ^[a-f0-9]{40}$ ]] || fail '--production needs a 40-character commit SHA'
fi
command -v curl > /dev/null 2>&1 || fail 'curl is required'
here=$(cd "$(dirname "$0")" && pwd); base=$(dirname "$here")
if [ -z "$url" ]; then
  for f in "$base/.mcp.json" "$here/config.toml"; do
    [ -f "$f" ] || continue
    u=$(grep -A6 'docket' "$f" | grep -Eo 'https?://[^"[:space:]]+/mcp' | head -n 1)
    if [ -n "$u" ]; then url=$u; break; fi
  done
fi
url=${url:-http://127.0.0.1:7420}; url=${url%/}; url=${url%/mcp}
if [ -n "$run" ]; then
  command -v node > /dev/null 2>&1 || fail 'node is required for run recovery'
  [ -f "$here/docket-mcp.cjs" ] || fail 'docket-mcp.cjs is missing from this install'
fi
rebind() {
  [ -z "$run" ] || node "$here/docket-mcp.cjs" --rebind-run "$run" --url "$url" > /dev/null || fail 'run recovery failed'
}
q=(--data-urlencode format=text)
[ -n "$project" ] && q+=(--data-urlencode "project=$project")
[ -n "$item" ] && q+=(--data-urlencode "item_id=$item")
[ -n "$types" ] && q+=(--data-urlencode "types=$types")
[ -n "$production" ] && q+=(--data-urlencode "until_production=$production")
[ -n "$decision" ] && q+=(--data-urlencode "until_decision=$decision")
hdr=(); [ -n "${DOCKET_TOKEN:-}" ] && hdr=(-H @-)
nl=$'\n'
ask() { # seconds to hold; sets code and body
  local c=() o
  [ -n "$cursor" ] && c=(--data-urlencode "cursor=$cursor")
  [ -n "$seen" ] && c+=(--data-urlencode "since_commit=$seen")
  [ -n "$ref" ] && c+=(--data-urlencode "decision_ref=$ref")
  o=$(printf 'Authorization: Bearer %s\n' "${DOCKET_TOKEN:-}" | curl -sS --noproxy '*' --connect-timeout 5 --max-time $(($1 + 15)) -G -w "$nl%{http_code}" "${hdr[@]}" "${q[@]}" "${c[@]}" --data-urlencode "timeout_s=$1" "$url/agent/changes/wait" 2> /dev/null) || o="$nl"000
  code=${o##*"$nl"}; body=${o%"$nl"*}
}
deadline=$(($(date +%s) + timeout)); delay=1
while :; do
  left=$((deadline - $(date +%s))); [ "$left" -lt 0 ] && left=0
  hold=$left; [ "$hold" -gt 240 ] && hold=240
  had=$cursor; [ -z "$had" ] && [ -z "$production$decision" ] && hold=0
  [ -n "$production$decision" ] && [ -z "$seen$ref" ] && hold=0
  ask "$hold"
  case $code in
    200)
      delay=1
      rebind
      first=${body%%"$nl"*}
      if [ -n "$production" ]; then
        case $first in *server_commit=*) seen=${first##*server_commit=}; seen=${seen%% *} ;; *) fail 'missing running commit' ;; esac
        [[ "$seen" =~ ^[a-f0-9]{40}$ ]] || fail 'invalid running commit'
        if [ "$seen" = "$production" ]; then printf 'changed server_commit=%s contains=%s via=exact\n' "$seen" "$production"; exit 0; fi
        if command -v git > /dev/null 2>&1; then
          git -C "$base" fetch -q origin || fail 'git fetch failed; cannot prove production ancestry'
          if git -C "$base" merge-base --is-ancestor "$production" "$seen"; then
            printf 'changed server_commit=%s contains=%s via=git\n' "$seen" "$production"; exit 0
          fi
          git -C "$base" cat-file -e "$production^{commit}" 2> /dev/null && git -C "$base" cat-file -e "$seen^{commit}" 2> /dev/null || fail 'commit missing after fetch; cannot prove ancestry'
        else
          case $first in *'linear_main=yes'*) printf 'changed server_commit=%s contains=%s via=linear-main\n' "$seen" "$production"; exit 0 ;; *'linear_main=unknown'*) fail 'no git and synced PR order cannot prove ancestry' ;; esac
        fi
        [ "$left" -gt 0 ] || { printf 'timeout server_commit=%s contains=%s\n' "$seen" "$production"; exit 2; }
        continue
      fi
      if [ -n "$decision" ]; then
        case $first in *decision_ref=*) ref=${first##*decision_ref=} ;; *) fail 'missing decision reference' ;; esac
        [ -n "$ref" ] || fail 'empty decision reference'
        case $first in changed\ *) printf '%s\n' "$first"; exit 0 ;; timeout\ *) [ "$left" -gt 0 ] || { printf '%s\n' "$first"; exit 2; } ;; *) fail 'unexpected decision answer' ;; esac
        continue
      fi
      case $first in
        changed\ *) printf '%s\n' "$body"; exit 0 ;;
        timeout\ *)
          n=${first#*cursor=}; cursor=${n%% *}
          if [ -n "$had" ] && [ "$left" -le "$hold" ]; then printf 'timeout cursor=%s events=0\n' "$cursor"; exit 2; fi
          ;;
        *) fail "unexpected answer from $url" ;;
      esac
      ;;
    400|401|403|404|421) fail "Docket refused the wait ($code): $body" ;;
    *)
      # Docket is down or restarting: keep trying until the deadline.
      [ "$(date +%s)" -lt "$deadline" ] || fail "Docket at $url did not answer before the timeout"
      sleep "$delay"; delay=$((delay * 2)); [ "$delay" -gt 5 ] && delay=5
      ;;
  esac
done
