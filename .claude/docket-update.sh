#!/usr/bin/env bash
# Docket docket-update. Takes this project's current Docket agent files into this
# checkout, on the branch you are on. It never commits, pushes, opens a PR or
# touches another worktree: commit the result through your normal process.
# Usage: docket-update.sh [--project KEY] [--client claude|codex] [--url URL]
# Exit: 0 updated or already current, 1 error (nothing was written).
export LC_ALL=C
main() {
  local project='' only='' url="${DOCKET_URL:-}" script=$0
  fail() { echo "docket-update: $1" >&2; exit 1; }
  while [ $# -gt 0 ]; do
    case $1 in -h|--help) sed -n '2,6p' "$script" | cut -c3-; exit 0 ;; esac
    [ $# -ge 2 ] || fail "$1 needs a value"
    case $1 in
      --project) project=$2 ;;
      --client) only=$2 ;;
      --url) url=$2 ;;
      *) fail "unknown option $1" ;;
    esac
    shift 2
  done
  case $only in ''|claude|codex) ;; *) fail '--client must be claude or codex' ;; esac
  case $project in *[!A-Z0-9]*) fail '--project must be a project key like RCP' ;; esac
  for x in git curl tar awk; do command -v "$x" > /dev/null 2>&1 || fail "$x is required"; done
  local root
  root=$(git rev-parse --show-toplevel 2> /dev/null) || root=''
  [ -n "$root" ] || fail "this folder isn't in a git repository. Run it from a checkout of the project's repo. Nothing was written."
  cd "$root" || fail "can't enter $root"

  # Which clients: those installed here, or the one named.
  local clients='' c d m p seen=''
  for c in claude codex; do
    [ -z "$only" ] || [ "$only" = "$c" ] || continue
    d=.$c; m=$d/.docket-manifest.json
    [ -f "$m" ] || m=$d/.tasklite-manifest.json
    if [ -f "$m" ]; then
      grep -q '"target": *"repo"' "$m" || fail "$m isn't a repo install."
      p=$(sed -n 's/^ *"project": *"\([A-Z0-9]*\)",*$/\1/p' "$m" | head -n 1)
      [ -n "$p" ] || fail "$m names no project. Pass --project KEY."
      if [ -n "$project" ] && [ "$project" != "$p" ]; then fail "this checkout is installed for $p, not $project."; fi
      if [ -n "$seen" ] && [ "$seen" != "$p" ]; then fail "the clients here are installed for different projects ($seen and $p)."; fi
      seen=$p; clients="$clients $c"
    elif [ "$only" = "$c" ]; then
      clients="$clients $c"
    fi
  done
  [ -n "$clients" ] || fail 'no Docket install here. Pass --project KEY and --client claude or codex.'
  project=${project:-$seen}
  [ -n "$project" ] || fail 'pass --project KEY for a first install.'

  if [ -z "$url" ]; then
    local f u
    for f in .mcp.json .codex/config.toml; do
      [ -f "$f" ] || continue
      u=$(grep -A6 'docket' "$f" | grep -Eo 'https?://[^"[:space:]]+/mcp' | head -n 1)
      if [ -n "$u" ]; then url=$u; break; fi
    done
  fi
  url=${url:-http://127.0.0.1:7420}; url=${url%/}; url=${url%/mcp}

  tmp=$(mktemp -d) || fail "can't make a temporary folder"
  trap 'rm -rf "$tmp"' EXIT
  local A; A=$(printf '%s\n' 'BEGIN { BINMODE = 3; for (k = 1; k < 32; k++) ctl = ctl sprintf("%c", k); q = "\""; sq = sprintf("%c", 39); bs = "\\"; lit = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.+-"; kp = "([A-Za-z0-9_-]+|\"[^\"]*\"|" sq "[^" sq "]*" sq ")"; keyre = "^" kp "([ \t]*[.][ \t]*" kp ")*[ \t]*="; s = ""; first = 1 }' '{ if (first) { s = $0; first = 0 } else { s = s "\n" $0 } }' 'function fail(m) { if (out == "canon") printf "!invalid"; else print "err " m; exit 0 }' 'function jafter(e) { if (dktrack && sp == 2) { dkend = e; dktrack = 0 } st = (sp == 0) ? "E" : "C" }' 'function jvstart(i, c) { if (sp == 0 && c != "{") fail("not an object"); if (sp == 1 && key1 == "\"mcpServers\"") { if (srvopen >= 0) fail("mcpServers appears twice"); if (c != "{") fail("mcpServers is not an object"); srvopen = i - 1; insrv = 1 } else if (sp == 2 && insrv && key2 == "\"docket\"") { if (dkstart >= 0) fail("docket appears twice"); dkstart = i - 1; dktrack = 1 } }' 'function jclose(i, c,   want) { want = (c == "}") ? "o" : "a"; if (sp < 1 || stk[sp] != want) fail("mismatched bracket"); if (insrv && sp == 2) { srvclose = i - 1; insrv = 0 } sp--; if (sp == 0) topclose = i - 1; jafter(i) }' 'function jstr(i,   j, d) { j = i + 1; while (j <= n) { d = substr(s, j, 1); if (d == bs) { j += 2; continue } if (d == q) break; if (index(ctl, d)) fail("control character in a string"); j++ } if (j > n) fail("unclosed string"); return j + 1 }' 'function json(   i, c, j, key, tok) { st = "V"; sp = 0; key1 = ""; key2 = ""; topopen = -1; topclose = -1; topempty = 1; srvopen = -1; srvclose = -1; srvempty = 1; insrv = 0; dkstart = -1; dkend = -1; dktrack = 0; nonempty = 0; i = 1; while (i <= n) { c = substr(s, i, 1); if (c == " " || c == "\t" || c == "\n" || c == "\r") { i++; continue } nonempty = 1; if (st == "E") fail("text after the end"); if (st == "V" || st == "A") { if (st == "A" && c == "]") { jclose(i, c); i++; continue } jvstart(i, c); if (c == "{" || c == "[") { if (sp == 0) topopen = i - 1; sp++; stk[sp] = (c == "{") ? "o" : "a"; st = (c == "{") ? "K" : "A"; i++ } else if (c == q) { i = jstr(i); jafter(i - 1) } else { j = i; while (j <= n && index(lit, substr(s, j, 1))) j++; if (j == i) fail("unexpected character"); tok = substr(s, i, j - i); if (tok !~ /^(true|false|null|-?(0|[1-9][0-9]*)([.][0-9]+)?([eE][+-]?[0-9]+)?)$/) fail("unexpected value"); i = j; jafter(i - 1) } continue } if (st == "K" || st == "Q") { if (st == "K" && c == "}") { jclose(i, c); i++; continue } if (c != q) fail("unexpected character"); j = jstr(i); key = substr(s, i, j - i); if (sp == 1) { key1 = key; topempty = 0 } else if (sp == 2 && insrv) { key2 = key; srvempty = 0 } i = j; st = "L"; continue } if (st == "L") { if (c != ":") fail("unexpected character"); st = "V"; i++; continue } if (c == ",") { st = (stk[sp] == "o") ? "Q" : "V"; i++ } else if (c == "}" || c == "]") { jclose(i, c); i++ } else fail("unexpected character") } if (nonempty && st != "E") fail("ends early") }' 'function jcompact(from, to,   i, c, o, instr) { o = ""; instr = 0; for (i = from + 1; i <= to; i++) { c = substr(s, i, 1); if (instr) { o = o c; if (c == bs) { i++; o = o substr(s, i, 1) } else if (c == q) instr = 0 } else if (c == q) { instr = 1; o = o c } else if (c != " " && c != "\t" && c != "\n" && c != "\r") o = o c } return o }' 'function trim(t) { sub(/^[ \t\r]+/, "", t); sub(/[ \t\r]+$/, "", t); return t }' 'function nkey(k,   parts, m, i, p, o) { m = split(k, parts, "."); o = ""; for (i = 1; i <= m; i++) { p = trim(parts[i]); if (length(p) >= 2 && ((substr(p, 1, 1) == q && substr(p, length(p), 1) == q) || (substr(p, 1, 1) == sq && substr(p, length(p), 1) == sq))) p = substr(p, 2, length(p) - 2); o = (i == 1) ? p : o "." p } return o }' 'function tvalue(line, from,   i, c, d, cl, j, rest) { i = from; while (i <= length(line)) { c = substr(line, i, 1); if (c == "#") return; d = substr(line, i, 3); if (d == q q q || d == sq sq sq) { rest = substr(line, i + 3); cl = index(rest, d); if (cl == 0) { ml = d; return } i = i + 3 + cl - 1 + 3 } else if (c == q) { j = i + 1; while (j <= length(line) && substr(line, j, 1) != q) j += (substr(line, j, 1) == bs) ? 2 : 1; if (j > length(line)) fail("unclosed string"); i = j + 1 } else if (c == sq) { rest = substr(line, i + 1); j = index(rest, sq); if (j == 0) fail("unclosed string"); i = i + j + 1 } else { if (c == "[" || c == "{") depth++; if (c == "]" || c == "}") depth--; if (depth < 0) fail("unexpected bracket"); i++ } } }' 'function theader(t,   arr, rest, p, after) { arr = (substr(t, 1, 2) == "[[") ? 1 : 0; rest = substr(t, arr ? 3 : 2); p = index(rest, "]"); if (p <= 1) return ""; hname = substr(rest, 1, p - 1); if (index(hname, "[")) return ""; after = substr(rest, p); if (arr) { if (substr(after, 1, 2) != "]]") return ""; after = substr(after, 3) } else after = substr(after, 2); sub(/^[ \t]+/, "", after); if (after != "" && substr(after, 1, 1) != "#") return ""; return arr ? "array" : "table" }' 'function toml(   nl, L, st0, n0, at, t, h, key, full, indk, last, cl, rest) { ml = ""; depth = 0; table = ""; hdr = -1; endi = -1; nl = split(s, L, "\n"); if (s == "") nl = 0; at = 0; for (n0 = 1; n0 <= nl; n0++) { st0[n0] = at; at += length(L[n0]) + 1 } for (n0 = 1; n0 <= nl; n0++) { if (ml != "") { kind[n0] = "cont"; cl = index(L[n0], ml); if (cl > 0) { ml = ""; tvalue(L[n0], cl + 3) } continue } if (depth > 0) { kind[n0] = "cont"; tvalue(L[n0], 1); continue } t = trim(L[n0]); if (t == "") { kind[n0] = "blank"; continue } if (substr(t, 1, 1) == "#") { kind[n0] = "comment"; continue } if (substr(t, 1, 1) == "[") { h = theader(t); if (h == "") fail("bad table header on line " n0); kind[n0] = "header"; table = nkey(hname); if (hdr >= 0 && endi < 0) endi = n0; if (table == "mcp_servers.docket" && h == "table") { if (hdr >= 0) fail("docket table twice"); hdr = n0 } continue } if (!match(t, keyre)) fail("bad line " n0); kind[n0] = "key"; key = nkey(substr(t, 1, RLENGTH - 1)); full = (table == "") ? key : table "." key; indk = (table == "mcp_servers.docket" || index(table, "mcp_servers.docket.") == 1); if ((full == "mcp_servers.docket" || index(full, "mcp_servers.docket.") == 1) && !indk) fail("docket defined another way"); tvalue(t, RLENGTH + 1) } if (ml != "") fail("unclosed string"); if (depth != 0) fail("unclosed bracket"); if (hdr < 0) { tstart = -1; tend = -1; return } if (endi < 0) endi = nl + 1; last = endi - 1; while (last > hdr && (kind[last] == "blank" || kind[last] == "comment")) last--; tstart = st0[hdr]; tend = st0[last] + length(L[last]) + 1; tfrom = hdr; tto = endi - 1; for (n0 = 1; n0 <= nl; n0++) TL[n0] = L[n0] }' 'function tcanon(   i, t, o) { o = ""; for (i = tfrom; i <= tto; i++) { t = trim(TL[i]); if (t == "" || substr(t, 1, 1) == "#") continue; o = (o == "") ? t : o "\n" t } return o }' 'END { n = length(s); if (mode == "toml") { toml(); if (out == "canon") { if (tstart < 0) printf "!absent"; else printf "%s", tcanon() } else print "ok " tstart " " tend } else { json(); if (out == "canon") { if (dkstart < 0) printf "!absent"; else printf "%s", jcompact(dkstart, dkend) } else print "ok " nonempty " " topopen " " topclose " " topempty " " srvopen " " srvclose " " srvempty " " dkstart " " dkend } }')
  local B='<!-- docket:begin -->' E='<!-- docket:end -->' OB='<!-- tasklite:begin -->' OE='<!-- tasklite:end -->'
  h() { tr -d '\r' | { sha256sum 2> /dev/null || shasum -a 256; } | cut -c1-64; }

  # The local hash of one key; empty when the file or its section isn't there.
  local_hash() { # key client
    local k=$1 cl=$2 f x mb me
    case $k in
      agents_block)
        if [ "$cl" = claude ]; then f=CLAUDE.md; else f=AGENTS.md; fi
        [ -f "$f" ] || return 0
        x=$(cat "$f"; printf x); x=${x%x}
        mb=$B; me=$E
        case $x in *"$B"*) ;; *) mb=$OB; me=$OE ;; esac
        case $x in *"$mb"*"$me"*) ;; *) return 0 ;; esac
        x=${x#*"$mb"}; x=${x%%"$me"*}; x=$(printf '%s' "$x" | tr -d '\r'; printf x); x=${x%x}; x=${x#$'\n'}; x=${x%$'\n'}
        printf '%s' "$x" | h ;;
      connection)
        if [ "$cl" = claude ]; then f=.mcp.json; x=json; else f=.codex/config.toml; x=toml; fi
        [ -f "$f" ] || return 0
        x=$(awk -v mode=$x -v out=canon "$A" "$f")
        case $x in '!absent') return 0 ;; '!invalid') printf '%064d' 0; return 0 ;; esac
        printf '%s' "$x" | h ;;
      skill:*--*) x=${k#skill:}; f=.$cl/skills/${x%%--*}/references/${x#*--}.md; [ -f "$f" ] && h < "$f" ;;
      skill:*) f=.$cl/skills/${k#skill:}/SKILL.md; [ -f "$f" ] && h < "$f" ;;
      script:*) f=.$cl/${k#script:}; [ -f "$f" ] && h < "$f" ;;
    esac
    return 0
  }

  # One request per client: what is here, and what the manifest says was sent.
  local from body l k v s got n listed code msg hdr
  for c in $clients; do
    d=.$c; m=$d/.docket-manifest.json
    [ -f "$m" ] || m=$d/.tasklite-manifest.json
    from=''; body=''; listed=' '
    if [ -f "$m" ]; then
      from=$(grep -o 'ins_[0-9A-Za-z]*' "$m" | head -n 1)
      while IFS= read -r l; do
        case $l in *'"key":"'*) ;; *) continue ;; esac
        k=${l#*'"key":"'}; k=${k%%'"'*}; v=${l#*'"version_id":"'}; v=${v%%'"'*}; s=${l#*'"sha256":"'}; s=${s%%'"'*}
        case $k in skill:tasklite-*) continue ;; esac
        case $k in agents_block|connection|skill:*|script:*) ;; *) continue ;; esac
        case $k$v in *[!A-Za-z0-9:._-]*) continue ;; esac
        case $s in *[!0-9a-fA-F]*|'') continue ;; esac
        listed="$listed$k "
        got=$(local_hash "$k" "$c")
        if [ -n "$got" ]; then
          body="$body${body:+,}{\"key\":\"$k\",\"sha256\":\"$got\",\"sent\":\"$s\",\"version_id\":\"$v\"}"
        fi
      done < "$m"
    fi
    # What's here that the manifest doesn't list can't be overwritten blindly.
    for k in agents_block connection script:docket-check.sh script:docket-check.ps1 script:docket-wait.sh script:docket-wait.ps1 script:docket-update.sh script:docket-update.ps1 script:docket-mcp.cjs; do
      case $listed in *" $k "*) continue ;; esac
      got=$(local_hash "$k" "$c")
      if [ -n "$got" ]; then body="$body${body:+,}{\"key\":\"$k\",\"sha256\":\"$got\"}"; fi
    done
    for x in "$d"/skills/docket-*/; do
      [ -f "${x}SKILL.md" ] || continue
      n=${x%/}; n=${n##*/}
      case $n in *[!a-z0-9-]*) continue ;; esac
      case $listed in *" skill:$n "*) continue ;; esac
      body="$body${body:+,}{\"key\":\"skill:$n\",\"sha256\":\"$(h < "${x}SKILL.md")\"}"
    done
    printf '{"project":"%s","client":"%s"%s,"files":[%s]}' "$project" "$c" "${from:+,\"from\":\"$from\"}" "$body" > "$tmp/$c.json"
    hdr=(); [ -n "${DOCKET_TOKEN:-}" ] && hdr=(-H @-)
    code=$(printf 'Authorization: Bearer %s\n' "${DOCKET_TOKEN:-}" | curl -sS --noproxy '*' --connect-timeout 5 --max-time 60 -o "$tmp/$c.tgz" -w '%{http_code}' "${hdr[@]}" -H 'Content-Type: application/json' --data-binary @"$tmp/$c.json" "$url/agent/update" 2> /dev/null) || code=000
    case $code in
      200) ;;
      000) fail "Docket isn't reachable at $url. Start it, or pass --url. Nothing was written." ;;
      401) fail "Docket is in protected mode and refused the request. Set the DOCKET_TOKEN environment variable, then run this again. Nothing was written." ;;
      *)
        msg=$(sed -n 's/.*"message":"\([^"]*\)".*/\1/p' "$tmp/$c.tgz" | head -n 1)
        fail "Docket refused the update ($code): ${msg:-no details}. Nothing was written." ;;
    esac
    mkdir -p "$tmp/$c"
    tar -xzf "$tmp/$c.tgz" -C "$tmp/$c" || fail "couldn't unpack Docket's answer. Nothing was written."
  done

  # Every client is checked before any of them writes.
  for c in $clients; do
    if [ -f "$tmp/$c/docket-update/install.sh" ]; then
      DOCKET_CHECK_ONLY=1 bash "$tmp/$c/docket-update/install.sh" "$root" > /dev/null 2> "$tmp/err" || {
        sed 's/^Docket: //' "$tmp/err" >&2
        fail 'stopped before writing anything. Fix that, then run this again.'
      }
    fi
  done

  # Apply, and say exactly what changed.
  local changed=0 kept=0 label what path note
  for c in $clients; do
    if [ "$c" = claude ]; then label='Claude Code'; else label=Codex; fi
    if [ -f "$tmp/$c/docket-update/install.sh" ]; then
      bash "$tmp/$c/docket-update/install.sh" "$root" > "$tmp/$c.log" 2>&1 || {
        cat "$tmp/$c.log" >&2
        fail "$label: the install step failed part way. Check 'git status' in $root."
      }
    fi
    n=0
    while IFS="$(printf '\t')" read -r what path note; do
      case $what in
        added|updated|removed) n=$((n + 1)); changed=$((changed + 1)) ;;
        kept) kept=$((kept + 1)) ;;
      esac
    done < "$tmp/$c/docket-update/plan.txt"
    if [ "$n" = 0 ]; then echo "$label: already current."; else echo "$label: $n file(s) changed."; fi
    while IFS="$(printf '\t')" read -r what path note; do
      [ "$what" = same ] && continue
      printf '  %-8s %s%s\n' "$what" "$path" "${note:+ ($note)}"
    done < "$tmp/$c/docket-update/plan.txt"
    if [ -f "$tmp/$c.log" ]; then grep -E '^  (removed|kept|left) ' "$tmp/$c.log" | grep -v '/references/' || true; fi
  done
  if [ "$kept" -gt 0 ]; then
    echo "Kept $kept file(s) edited locally. The owner can Adopt, Restore or Keep local in Docket's Agent files."
  fi
  if [ "$changed" -gt 0 ]; then
    echo 'Nothing was committed or pushed. Commit these files through your normal process.'
  fi
}
main "$@"; exit $?
