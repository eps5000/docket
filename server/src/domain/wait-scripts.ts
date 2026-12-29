/**
 * The installed `docket-wait` script (owner decision 40; BUILD_SPEC §5.11):
 * `docket-wait.sh` (bash, with curl) and `docket-wait.ps1` (PowerShell 5.1
 * and 7), next to `docket-check`, in the manifest and covered by *Check* and
 * drift.
 *
 * It blocks on `GET /agent/changes/wait`, so a waiting agent spends no model
 * tokens until something relevant changes, and it retries through a Docket
 * restart. It prints one compact result, the status with the new cursor and
 * one line per event, and exits 0 (changed), 2 (timed out) or 1 (error).
 *
 * The address comes from `--url`, `DOCKET_URL`, the install's connection file,
 * or the default. In protected mode it sends `DOCKET_TOKEN`, on stdin so the
 * token never shows in a process list. It reads only. ASCII only, so
 * PowerShell 5.1 reads it the same in any code page.
 */
export const WAIT_EXIT = { changed: 0, error: 1, timeout: 2 } as const;

// Both shells reserve exit 75 for transient failures. Only a bound session
// reaches stdout, never a credential or a server error body.
const rebindScript = [
  'const [file,run,url]=process.argv.slice(-3);',
  'const c=require(file)({url});',
  'c.rebind(run).then(()=>{',
  'const s=JSON.parse(require("fs").readFileSync(c.credentialPath(run),"utf8")).session_id;',
  'if(!s)process.exitCode=1; else process.stdout.write(s);',
  '}).catch(e=>{process.exitCode=["transport","session_lost","rebind_retry"].includes(e.code)?75:1});',
].join('');

export function waitSh(): string {
  return renderWaitSh(false);
}

// The manual install always derives both URL and header from the same channel.
// Never send its key to a URL from flags, the environment or checkout config.
export function manualWaitSh(): string {
  return renderWaitSh(true);
}

function renderWaitSh(manual: boolean): string {
  const channel = manual
    ? String.raw`unset DOCKET_TOKEN
base=$PWD
read -r port gateway_key < <(node -e 'const {port,key}=require(process.argv[1]).channel(); console.log(port,key)' "$here/docket-mcp.cjs") || fail 'worker channel unavailable'
url="http://127.0.0.1:$port"
`
    : '';
  const gatewayHeader = manual
    ? String.raw`printf 'x-docket-gateway-key: %s\n' "$gateway_key"; `
    : '';
  return `#!/usr/bin/env bash
# Docket docket-wait. Blocks until a matching change, costing no model tokens, then
# prints the new cursor and one line per event. It survives a Docket restart.
# Usage: docket-wait.sh [--cursor N] [--project KEY] [--item ID] [--types a,b]
#                       [--production SHA | --decision ITEM [--decision-ref REF]]
#                       [--run RUN_ID] [--timeout SECONDS] [--url URL]
# Exit: 0 changed, 2 timed out (prints the cursor to pass next), 1 error.
export LC_ALL=C
cursor=''; project=''; item=''; types=''; production=''; decision=''; ref=''; seen=''; timeout=300; url="\${DOCKET_URL:-}"; run="\${DOCKET_RUN_ID:-}"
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
${channel}if [ -z "$url" ]; then
  for f in "$base/.mcp.json" "$here/config.toml"; do
    [ -f "$f" ] || continue
    u=$(grep -A6 'docket' "$f" | grep -Eo 'https?://[^"[:space:]]+/mcp' | head -n 1)
    if [ -n "$u" ]; then url=$u; break; fi
  done
fi
url=\${url:-http://127.0.0.1:7420}; url=\${url%/}; url=\${url%/mcp}
if [ -n "$run" ]; then
  command -v node > /dev/null 2>&1 || fail 'node is required for run recovery'
  [ -f "$here/docket-mcp.cjs" ] || fail 'docket-mcp.cjs is missing from this install'
fi
run_session=''
rebind() {
  [ -z "$run" ] && return
  # The bridge rebinds the private run credential; only its session ID leaves Node.
  run_session=$(node -e '${rebindScript}' "$here/docket-mcp.cjs" "$run" "$url") || {
    [ "$?" -eq 75 ] && return 75
    fail 'run recovery failed'
  }
  [ -n "$run_session" ] || fail 'run recovery failed'
}
q=(--data-urlencode format=text)
[ -n "$project" ] && q+=(--data-urlencode "project=$project")
[ -n "$item" ] && q+=(--data-urlencode "item_id=$item")
[ -n "$types" ] && q+=(--data-urlencode "types=$types")
[ -n "$production" ] && q+=(--data-urlencode "until_production=$production")
[ -n "$decision" ] && q+=(--data-urlencode "until_decision=$decision")
hdr=(); [ -n "\${DOCKET_TOKEN:-}$run${manual ? '$gateway_key' : ''}" ] && hdr=(-H @-)
nl=$'\\n'
ask() { # seconds to hold; sets code and body
  local c=() o
  rebind || { code=000; body=; return; }
  [ -n "$cursor" ] && c=(--data-urlencode "cursor=$cursor")
  [ -n "$seen" ] && c+=(--data-urlencode "since_commit=$seen")
  [ -n "$ref" ] && c+=(--data-urlencode "decision_ref=$ref")
  [ -z "$decision" ] || [ -z "$run" ] || c+=(--data-urlencode "run=$run")
  o=$({ ${gatewayHeader}[ -z "\${DOCKET_TOKEN:-}" ] || printf 'Authorization: Bearer %s\\n' "$DOCKET_TOKEN"; [ -z "$run_session" ] || printf 'Mcp-Session-Id: %s\\n' "$run_session"; } | curl ${manual ? '-q ' : ''}-sS --noproxy '*' --connect-timeout 5 --max-time $(($1 + 15)) -G -w "$nl%{http_code}" "\${hdr[@]}" "\${q[@]}" "\${c[@]}" --data-urlencode "timeout_s=$1" "$url/agent/changes/wait" 2> /dev/null) || o="$nl"000
  code=\${o##*"$nl"}; body=\${o%"$nl"*}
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
      first=\${body%%"$nl"*}
      if [ -n "$production" ]; then
        case $first in *server_commit=*) seen=\${first##*server_commit=}; seen=\${seen%% *} ;; *) fail 'missing running commit' ;; esac
        [[ "$seen" =~ ^[a-f0-9]{40}$ ]] || fail 'invalid running commit'
        if [ "$seen" = "$production" ]; then printf 'changed server_commit=%s contains=%s via=exact\\n' "$seen" "$production"; exit 0; fi
        if command -v git > /dev/null 2>&1; then
          git -C "$base" fetch -q origin || fail 'git fetch failed; cannot prove production ancestry'
          if git -C "$base" merge-base --is-ancestor "$production" "$seen"; then
            printf 'changed server_commit=%s contains=%s via=git\\n' "$seen" "$production"; exit 0
          fi
          git -C "$base" cat-file -e "$production^{commit}" 2> /dev/null && git -C "$base" cat-file -e "$seen^{commit}" 2> /dev/null || fail 'commit missing after fetch; cannot prove ancestry'
        else
          case $first in *'linear_main=yes'*) printf 'changed server_commit=%s contains=%s via=linear-main\\n' "$seen" "$production"; exit 0 ;; *'linear_main=unknown'*) fail 'no git and synced PR order cannot prove ancestry' ;; esac
        fi
        [ "$left" -gt 0 ] || { printf 'timeout server_commit=%s contains=%s\\n' "$seen" "$production"; exit 2; }
        continue
      fi
      if [ -n "$decision" ]; then
        case $first in *decision_ref=*) ref=\${first##*decision_ref=} ;; *) fail 'missing decision reference' ;; esac
        [ -n "$ref" ] || fail 'empty decision reference'
        case $first in changed\\ *) printf '%s\\n' "$first"; exit 0 ;; timeout\\ *) [ "$left" -gt 0 ] || { printf '%s\\n' "$first"; exit 2; } ;; *) fail 'unexpected decision answer' ;; esac
        continue
      fi
      case $first in
        changed\\ *) printf '%s\\n' "$body"; exit 0 ;;
        timeout\\ *)
          n=\${first#*cursor=}; cursor=\${n%% *}
          if [ -n "$had" ] && [ "$left" -le "$hold" ]; then printf 'timeout cursor=%s events=0\\n' "$cursor"; exit 2; fi
          ;;
        *) fail "unexpected answer from $url" ;;
      esac
      ;;
    400|401|403|404|421) fail "Docket refused the wait ($code): $body" ;;
    *)
      # Docket is down or restarting: keep trying until the deadline.
      remaining=$((deadline - $(date +%s)))
      [ "$remaining" -gt 0 ] || fail "Docket at $url did not answer before the timeout"
      [ "$delay" -le "$remaining" ] || delay=$remaining
      sleep "$delay"
      [ "$(date +%s)" -lt "$deadline" ] || fail "Docket at $url did not answer before the timeout"
      delay=$((delay * 2)); [ "$delay" -gt 5 ] && delay=5
      ;;
  esac
done
`;
}

export function waitPs1(): string {
  return `# Docket docket-wait. Blocks until a matching change, costing no model tokens, then
# prints the new cursor and one line per event. It survives a Docket restart.
# Usage: docket-wait.ps1 [--cursor N] [--project KEY] [--item ID] [--types a,b]
#                        [--production SHA | --decision ITEM [--decision-ref REF]]
#                        [--run RUN_ID] [--timeout SECONDS] [--url URL]
# Exit: 0 changed, 2 timed out (prints the cursor to pass next), 1 error.
$ErrorActionPreference = 'Stop'
$cursor = ''; $project = ''; $item = ''; $types = ''; $production = ''; $decision = ''; $ref = ''; $seen = ''; $timeout = '300'; $url = "$env:DOCKET_URL"; $run = "$env:DOCKET_RUN_ID"
function Stop-Wait([string]$m) { [Console]::Error.WriteLine("docket-wait: $m"); exit 1 }
for ($a = 0; $a -lt $args.Count; $a += 2) {
  $k = [string]$args[$a]
  if ($k -eq '-h' -or $k -eq '--help') { Get-Content -LiteralPath $PSCommandPath -TotalCount 5 | ForEach-Object { $_.Substring(2) }; exit 0 }
  if ($a + 1 -ge $args.Count) { Stop-Wait "$k needs a value" }
  $v = [string]$args[$a + 1]
  switch -CaseSensitive ($k) {
    '--cursor' { $cursor = $v }
    '--project' { $project = $v }
    '--item' { $item = $v }
    '--types' { $types = $v }
    '--production' { $production = $v }
    '--decision' { $decision = $v }
    '--decision-ref' { $ref = $v }
    '--run' { $run = $v }
    '--timeout' { $timeout = $v }
    '--url' { $url = $v }
    default { Stop-Wait "unknown option $k" }
  }
}
if ($timeout -notmatch '^[0-9]+$') { Stop-Wait '--timeout must be a whole number of seconds' }
if ($cursor -notmatch '^[0-9]*$') { Stop-Wait '--cursor must be a number' }
if ($production -or $decision) {
  if ($cursor -or $project -or $item -or $types) { Stop-Wait 'conditional waits cannot filter change events' }
  if ($production -and $decision) { Stop-Wait 'choose one wait condition' }
}
if ($production -and $production -cnotmatch '^[a-f0-9]{40}$') { Stop-Wait '--production needs a 40-character commit SHA' }
if ($ref -and -not $decision) { Stop-Wait '--decision-ref requires --decision' }
$here = $PSScriptRoot; $base = Split-Path -Parent $here
if (-not $url) {
  foreach ($f in @((Join-Path $base '.mcp.json'), (Join-Path $here 'config.toml'))) {
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { continue }
    $lines = [IO.File]::ReadAllLines($f)
    for ($i = 0; $i -lt $lines.Count -and -not $url; $i++) {
      if ($lines[$i] -notmatch 'docket') { continue }
      $end = [Math]::Min($i + 6, $lines.Count - 1)
      $m = [regex]::Match(($lines[$i..$end] -join ' '), 'https?://[^"\\s]+/mcp')
      if ($m.Success) { $url = $m.Value }
    }
    if ($url) { break }
  }
}
if (-not $url) { $url = 'http://127.0.0.1:7420' }
$url = $url.TrimEnd('/'); if ($url.EndsWith('/mcp')) { $url = $url.Substring(0, $url.Length - 4) }
if ($run) {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Stop-Wait 'node is required for run recovery' }
  if (-not (Test-Path -LiteralPath (Join-Path $here 'docket-mcp.cjs') -PathType Leaf)) { Stop-Wait 'docket-mcp.cjs is missing from this install' }
}
$script:runSession = ''
function Rebind-Run {
  if (-not $run) { return $true }
  # The bridge rebinds the private run credential; only its session ID leaves Node.
  $bridgeJs = '${rebindScript}'
  $script:runSession = $bridgeJs | & node - (Join-Path $here 'docket-mcp.cjs') $run $url
  if ($LASTEXITCODE -eq 75) { return $false }
  if ($LASTEXITCODE -ne 0 -or -not $script:runSession) { Stop-Wait 'run recovery failed' }
  return $true
}
function Read-Body($res) {
  $sr = New-Object IO.StreamReader($res.GetResponseStream(), [Text.Encoding]::UTF8)
  try { return $sr.ReadToEnd() } finally { $sr.Close() }
}
function Invoke-Wait([int]$hold) {
  if (-not (Rebind-Run)) { return @{ code = 0; body = '' } }
  $q = @('format=text', "timeout_s=$hold")
  if ($script:cursor) { $q += "cursor=$script:cursor" }
  if ($project) { $q += 'project=' + [uri]::EscapeDataString($project) }
  if ($item) { $q += 'item_id=' + [uri]::EscapeDataString($item) }
  if ($types) { $q += 'types=' + [uri]::EscapeDataString($types) }
  if ($production) { $q += 'until_production=' + $production }
  if ($decision) { $q += 'until_decision=' + [uri]::EscapeDataString($decision) }
  if ($decision -and $run) { $q += 'run=' + [uri]::EscapeDataString($run) }
  if ($script:seen) { $q += 'since_commit=' + $script:seen }
  if ($script:ref) { $q += 'decision_ref=' + [uri]::EscapeDataString($script:ref) }
  $req = [Net.HttpWebRequest]::Create("$url/agent/changes/wait?" + ($q -join '&'))
  $req.Proxy = $null
  $req.Timeout = ($hold + 15) * 1000
  $req.ReadWriteTimeout = ($hold + 15) * 1000
  if ($env:DOCKET_TOKEN) { $req.Headers.Add('Authorization', "Bearer $env:DOCKET_TOKEN") }
  if ($script:runSession) { $req.Headers.Add('Mcp-Session-Id', $script:runSession) }
  try {
    $res = $req.GetResponse()
    try { return @{ code = [int]$res.StatusCode; body = (Read-Body $res) } } finally { $res.Close() }
  } catch {
    $e = $_.Exception
    while ($e -and -not ($e -is [Net.WebException])) { $e = $e.InnerException }
    if ($e -and $e.Response) {
      try { return @{ code = [int]$e.Response.StatusCode; body = (Read-Body $e.Response) } } finally { $e.Response.Close() }
    }
    return @{ code = 0; body = '' }
  }
}
$deadline = [DateTime]::UtcNow.AddSeconds([double]$timeout); $delay = 1
while ($true) {
  $left = [int][Math]::Ceiling(($deadline - [DateTime]::UtcNow).TotalSeconds)
  if ($left -lt 0) { $left = 0 }
  $hold = [Math]::Min($left, 240)
  $had = $cursor
  if (-not $had -and -not ($production -or $decision)) { $hold = 0 }
  if (($production -or $decision) -and -not ($seen -or $ref)) { $hold = 0 }
  $r = Invoke-Wait $hold
  if ($r.code -eq 200) {
    $delay = 1
    $body = $r.body.TrimEnd()
    $first = ($body -split "\`n")[0]
    if ($production) {
      $m = [regex]::Match($first, 'server_commit=([a-f0-9]{40})')
      if (-not $m.Success) { Stop-Wait 'missing or invalid running commit' }
      $seen = $m.Groups[1].Value
      if ($seen -eq $production) { [Console]::Out.WriteLine("changed server_commit=$seen contains=$production via=exact"); exit 0 }
      if (Get-Command git -ErrorAction SilentlyContinue) {
        & git -C $base fetch -q origin 2>$null
        if ($LASTEXITCODE -ne 0) { Stop-Wait 'git fetch failed; cannot prove production ancestry' }
        & git -C $base merge-base --is-ancestor $production $seen 2>$null
        if ($LASTEXITCODE -eq 0) { [Console]::Out.WriteLine("changed server_commit=$seen contains=$production via=git"); exit 0 }
        & git -C $base cat-file -e "$production^{commit}" 2>$null
        if ($LASTEXITCODE -ne 0) { Stop-Wait 'target commit missing after fetch' }
        & git -C $base cat-file -e "$seen^{commit}" 2>$null
        if ($LASTEXITCODE -ne 0) { Stop-Wait 'running commit missing after fetch' }
      } elseif ($first -match 'linear_main=yes') {
        [Console]::Out.WriteLine("changed server_commit=$seen contains=$production via=linear-main"); exit 0
      } elseif ($first -match 'linear_main=unknown') { Stop-Wait 'no git and synced PR order cannot prove ancestry' }
      if ($left -le 0) { [Console]::Out.WriteLine("timeout server_commit=$seen contains=$production"); exit 2 }
      continue
    }
    if ($decision) {
      $m = [regex]::Match($first, 'decision_ref=([a-zA-Z0-9_-]{1,80})')
      if (-not $m.Success) { Stop-Wait 'missing decision reference' }
      $ref = $m.Groups[1].Value
      if ($first.StartsWith('changed ')) { [Console]::Out.WriteLine($first); exit 0 }
      if (-not $first.StartsWith('timeout ')) { Stop-Wait 'unexpected decision answer' }
      if ($left -le 0) { [Console]::Out.WriteLine($first); exit 2 }
      continue
    }
    if ($first.StartsWith('changed ')) { [Console]::Out.WriteLine($body); exit 0 }
    if (-not $first.StartsWith('timeout ')) { Stop-Wait "unexpected answer from $url" }
    $cursor = ([regex]::Match($first, 'cursor=([0-9]+)')).Groups[1].Value
    if ($had -and $left -le $hold) { [Console]::Out.WriteLine("timeout cursor=$cursor events=0"); exit 2 }
  } elseif (@(400, 401, 403, 404, 421) -contains $r.code) {
    Stop-Wait "Docket refused the wait ($($r.code)): $($r.body)"
  } else {
    # Docket is down or restarting: keep trying until the deadline.
    $remaining = ($deadline - [DateTime]::UtcNow).TotalMilliseconds
    if ($remaining -le 0) { Stop-Wait "Docket at $url did not answer before the timeout" }
    Start-Sleep -Milliseconds ([Math]::Min($remaining, $delay * 1000))
    if ([DateTime]::UtcNow -ge $deadline) { Stop-Wait "Docket at $url did not answer before the timeout" }
    $delay = [Math]::Min($delay * 2, 5)
  }
}
`;
}
