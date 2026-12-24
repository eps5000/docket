#!/usr/bin/env bash
# Docket docket-check (Agent files). Hashes the installed agent files, compares
# them with .docket-manifest.json, and prints the report to pass as instructions
# on claim_lead: one line of JSON, with the text only of files that differ.
# It reads only: it writes and downloads nothing.
export LC_ALL=C
here=$(cd "$(dirname "$0")" && pwd)
base=$(dirname "$here")
m="$here/.docket-manifest.json"
[ -f "$m" ] || { [ -f "$here/.tasklite-manifest.json" ] && m="$here/.tasklite-manifest.json"; }
B='<!-- docket:begin -->'
E='<!-- docket:end -->'
OB='<!-- tasklite:begin -->'
OE='<!-- tasklite:end -->'
TAB=$(printf '\t')
[ -f "$m" ] || { echo "No Docket install found: $m is missing." >&2; exit 1; }
h() { tr -d '\r' | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-64; }
# A JSON string's body from stdin: CRs and other control characters (but tab and
# newline) dropped, backslash, quote and tab escaped, newlines as \n. The x keeps
# a final newline through sed and awk.
js() { r=$({ tr -d '\r\001-\010\013\014\016-\037\177'; printf x; } | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e "s/$TAB/\\\\t/g" | awk 'BEGIN{ORS=""} NR>1{print "\\n"} {print}'); printf '%s' "${r%x}"; }
id=$(grep -o 'ins_[0-9A-Za-z]*' "$m" | head -n 1)
out=''; n=0; known=' '
add() { # key sha [file whose text to include]
  e="{\"key\":\"$1\",\"sha256\":\"$2\""
  if [ -n "${3-}" ]; then
    sz=$(wc -c < "$3"); sz=$((sz + 0))
    if [ "$sz" -le 50000 ]; then e="$e,\"content\":\"$(js < "$3")\""; fi
  fi
  out="$out${out:+,}$e}"; n=$((n + 1))
}
t=$(mktemp); trap 'rm -f "$t"' EXIT
while IFS= read -r l; do
  case $l in *'"key":"'*) ;; *) continue ;; esac
  k=${l#*'"key":"'}; k=${k%%'"'*}; p=${l#*'"path":"'}; p=${p%%'"'*}; s=${l#*'"sha256":"'}; s=${s%%'"'*}
  known="$known$k "
  # The connection file isn't reported (decision 32): an agent that claims is connected.
  [ "$k" = connection ] && continue
  # Nor are the installed scripts (decision 40): the push check and the check command cover them.
  case $k in script:*) continue ;; esac
  f="$base/$p"
  [ -f "$f" ] || continue
  if [ "$k" = agents_block ]; then
    x=$(cat "$f"; printf x); x=${x%x}
    mb=$B; me=$E
    case $x in *"$B"*) ;; *) mb=$OB; me=$OE ;; esac
    case $x in *"$mb"*"$me"*) ;; *) continue ;; esac
    x=${x#*"$mb"}; x=${x%%"$me"*}; x=$(printf '%s' "$x" | tr -d '\r'; printf x); x=${x%x}; x=${x#$'\n'}; x=${x%$'\n'}
    printf '%s' "$x" > "$t"
  else
    tr -d '\r' < "$f" > "$t"
  fi
  got=$(h < "$t")
  # A skill reference is reported only when it differs (decision 66), so a claim stays small.
  case $k in skill:*--*) [ "$got" = "$s" ] && continue ;; esac
  if [ "$got" = "$s" ]; then add "$k" "$got"; else add "$k" "$got" "$t"; fi
done < "$m"
for x in "$here"/skills/docket-*/ "$here"/skills/tasklite-*/; do
  [ -d "$x" ] || continue
  y=${x%/}; y=${y##*/}
  case $y in *[!a-z0-9-]*) continue ;; esac
  [ ${#y} -le 60 ] || continue
  case $known in *" skill:$y "*) continue ;; esac
  [ "$n" -lt 60 ] || break
  if [ -f "${x}SKILL.md" ]; then
    tr -d '\r' < "${x}SKILL.md" > "$t"; add "skill:$y" "$(h < "$t")" "$t"
  else
    add "skill:$y" "$(printf '' | h)"
  fi
done
printf '{"install_id":"%s","files":[%s]}\n' "$id" "$out"
