# Docket docket-wait. Blocks until a matching change, costing no model tokens, then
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
      $m = [regex]::Match(($lines[$i..$end] -join ' '), 'https?://[^"\s]+/mcp')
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
function Rebind-Run {
  if (-not $run) { return }
  & node (Join-Path $here 'docket-mcp.cjs') --rebind-run $run --url $url | Out-Null
  if ($LASTEXITCODE -ne 0) { Stop-Wait 'run recovery failed' }
}
function Read-Body($res) {
  $sr = New-Object IO.StreamReader($res.GetResponseStream(), [Text.Encoding]::UTF8)
  try { return $sr.ReadToEnd() } finally { $sr.Close() }
}
function Invoke-Wait([int]$hold) {
  $q = @('format=text', "timeout_s=$hold")
  if ($script:cursor) { $q += "cursor=$script:cursor" }
  if ($project) { $q += 'project=' + [uri]::EscapeDataString($project) }
  if ($item) { $q += 'item_id=' + [uri]::EscapeDataString($item) }
  if ($types) { $q += 'types=' + [uri]::EscapeDataString($types) }
  if ($production) { $q += 'until_production=' + $production }
  if ($decision) { $q += 'until_decision=' + [uri]::EscapeDataString($decision) }
  if ($script:seen) { $q += 'since_commit=' + $script:seen }
  if ($script:ref) { $q += 'decision_ref=' + [uri]::EscapeDataString($script:ref) }
  $req = [Net.HttpWebRequest]::Create("$url/agent/changes/wait?" + ($q -join '&'))
  $req.Proxy = $null
  $req.Timeout = ($hold + 15) * 1000
  $req.ReadWriteTimeout = ($hold + 15) * 1000
  if ($env:DOCKET_TOKEN) { $req.Headers.Add('Authorization', "Bearer $env:DOCKET_TOKEN") }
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
    Rebind-Run
    $body = $r.body.TrimEnd()
    $first = ($body -split "`n")[0]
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
    if ([DateTime]::UtcNow -ge $deadline) { Stop-Wait "Docket at $url did not answer before the timeout" }
    Start-Sleep -Seconds $delay
    $delay = [Math]::Min($delay * 2, 5)
  }
}
