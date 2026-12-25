# Docket docket-update. Takes this project's current Docket agent files into this
# checkout, on the branch you are on. It never commits, pushes, opens a PR or
# touches another worktree: commit the result through your normal process.
# Usage: docket-update.ps1 [--project KEY] [--client claude|codex] [--url URL]
# Errors stop it before anything is written.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$project = ''; $only = ''; $url = "$env:DOCKET_URL"
function Stop-Update([string]$m) { throw "docket-update: $m" }
for ($a = 0; $a -lt $args.Count; $a += 2) {
  $k = [string]$args[$a]
  if ($a + 1 -ge $args.Count) { Stop-Update "$k needs a value" }
  $v = [string]$args[$a + 1]
  switch -CaseSensitive ($k) {
    '--project' { $project = $v }
    '--client' { $only = $v }
    '--url' { $url = $v }
    default { Stop-Update "unknown option $k" }
  }
}
if ($only -and @('claude', 'codex') -cnotcontains $only) { Stop-Update '--client must be claude or codex' }
if ($project -cnotmatch '^[A-Z0-9]*$') { Stop-Update '--project must be a project key like RCP' }
foreach ($x in @('git', 'tar')) {
  if (-not (Get-Command $x -ErrorAction SilentlyContinue)) { Stop-Update "$x is required" }
}
$prevEap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
$root = & git rev-parse --show-toplevel 2>$null
$gitExit = $LASTEXITCODE; $ErrorActionPreference = $prevEap
if ($root -is [array]) { $root = $root[0] }
if ($gitExit -ne 0 -or -not $root) { Stop-Update "this folder isn't in a git repository. Run it from a checkout of the project's repo. Nothing was written." }
$root = (Resolve-Path -LiteralPath ([string]$root)).ProviderPath
$enc = [Text.Encoding]::GetEncoding(28591)
$utf8 = New-Object Text.UTF8Encoding $false
$ord = [StringComparison]::Ordinal
$sha = [Security.Cryptography.SHA256]::Create()
$B = '<!-- docket:begin -->'; $E = '<!-- docket:end -->'; $OB = '<!-- tasklite:begin -->'; $OE = '<!-- tasklite:end -->'
function DkFail([string]$m) { throw ('dk:' + $m) }
function DkAfter($z, [int]$e) {
if ($z.dktrack -and $z.stack.Count -eq 2) { $z.dkEnd = $e; $z.dktrack = $false }
if ($z.stack.Count -eq 0) { $z.st = 'E' } else { $z.st = 'C' }
}
function DkClose($z, [int]$i, [string]$c) {
$want = 'a'; if ($c -ceq '}') { $want = 'o' }
if ($z.stack.Count -lt 1 -or $z.stack[$z.stack.Count - 1] -cne $want) { DkFail 'mismatched bracket' }
if ($z.insrv -and $z.stack.Count -eq 2) { $z.srvClose = $i; $z.insrv = $false }
$z.stack.RemoveAt($z.stack.Count - 1)
if ($z.stack.Count -eq 0) { $z.topClose = $i }
DkAfter $z ($i + 1)
}
function DkStr([string]$s, [int]$i) {
$j = $i + 1; $n = $s.Length
while ($j -lt $n) { $d = $s[$j]; if ($d -ceq '\') { $j += 2; continue }; if ($d -ceq '"') { break }; if ([int]$d -lt 32) { DkFail 'control character in a string' }; $j++ }
if ($j -ge $n) { DkFail 'unclosed string' }
return ($j + 1)
}
function DkJson([string]$s) {
$z = @{ st = 'V'; stack = (New-Object System.Collections.ArrayList); key1 = ''; key2 = ''; topOpen = -1; topClose = -1; topEmpty = $true; srvOpen = -1; srvClose = -1; srvEmpty = $true; insrv = $false; dkStart = -1; dkEnd = -1; dktrack = $false; nonEmpty = $false; ok = $true; error = $null }
$lit = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.+-'; $n = $s.Length; $i = 0
try {
while ($i -lt $n) {
$c = [string]$s[$i]
if ($c -ceq ' ' -or $c -ceq [string][char]9 -or $c -ceq [string][char]10 -or $c -ceq [string][char]13) { $i++; continue }
$z.nonEmpty = $true
if ($z.st -ceq 'E') { DkFail 'text after the end' }
if ($z.st -ceq 'V' -or $z.st -ceq 'A') {
if ($z.st -ceq 'A' -and $c -ceq ']') { DkClose $z $i $c; $i++; continue }
if ($z.stack.Count -eq 0 -and $c -cne '{') { DkFail 'not an object' }
if ($z.stack.Count -eq 1 -and $z.key1 -ceq '"mcpServers"') { if ($z.srvOpen -ge 0) { DkFail 'mcpServers appears twice' }; if ($c -cne '{') { DkFail 'mcpServers is not an object' }; $z.srvOpen = $i; $z.insrv = $true } elseif ($z.stack.Count -eq 2 -and $z.insrv -and $z.key2 -ceq '"docket"') { if ($z.dkStart -ge 0) { DkFail 'docket appears twice' }; $z.dkStart = $i; $z.dktrack = $true }
if ($c -ceq '{' -or $c -ceq '[') { if ($z.stack.Count -eq 0) { $z.topOpen = $i }; if ($c -ceq '{') { [void]$z.stack.Add('o'); $z.st = 'K' } else { [void]$z.stack.Add('a'); $z.st = 'A' }; $i++ } elseif ($c -ceq '"') { $i = DkStr $s $i; DkAfter $z $i } else { $j = $i; while ($j -lt $n -and $lit.IndexOf([string]$s[$j], [StringComparison]::Ordinal) -ge 0) { $j++ }; if ($j -eq $i) { DkFail 'unexpected character' }; if ($s.Substring($i, $j - $i) -cnotmatch '^(true|false|null|-?(0|[1-9][0-9]*)([.][0-9]+)?([eE][+-]?[0-9]+)?)$') { DkFail 'unexpected value' }; $i = $j; DkAfter $z $i }
continue
}
if ($z.st -ceq 'K' -or $z.st -ceq 'Q') {
if ($z.st -ceq 'K' -and $c -ceq '}') { DkClose $z $i $c; $i++; continue }
if ($c -cne '"') { DkFail 'unexpected character' }
$j = DkStr $s $i; $key = $s.Substring($i, $j - $i)
if ($z.stack.Count -eq 1) { $z.key1 = $key; $z.topEmpty = $false } elseif ($z.stack.Count -eq 2 -and $z.insrv) { $z.key2 = $key; $z.srvEmpty = $false }
$i = $j; $z.st = 'L'; continue
}
if ($z.st -ceq 'L') { if ($c -cne ':') { DkFail 'unexpected character' }; $z.st = 'V'; $i++; continue }
if ($c -ceq ',') { if ($z.stack[$z.stack.Count - 1] -ceq 'o') { $z.st = 'Q' } else { $z.st = 'V' }; $i++ } elseif ($c -ceq '}' -or $c -ceq ']') { DkClose $z $i $c; $i++ } else { DkFail 'unexpected character' }
}
if ($z.nonEmpty -and $z.st -cne 'E') { DkFail 'ends early' }
} catch { $m = [string]$_.Exception.Message; if (-not $m.StartsWith('dk:')) { throw }; $z.ok = $false; $z.error = $m.Substring(3) }
return $z
}
function DkCompact([string]$s, [int]$from, [int]$to) {
$o = New-Object System.Text.StringBuilder; $in = $false; $i = $from
while ($i -lt $to) { $c = [string]$s[$i]; if ($in) { [void]$o.Append($c); if ($c -ceq '\') { $i++; if ($i -lt $s.Length) { [void]$o.Append([string]$s[$i]) } } elseif ($c -ceq '"') { $in = $false } } elseif ($c -ceq '"') { $in = $true; [void]$o.Append($c) } elseif (-not ($c -ceq ' ' -or $c -ceq [string][char]9 -or $c -ceq [string][char]10 -or $c -ceq [string][char]13)) { [void]$o.Append($c) }; $i++ }
return $o.ToString()
}
function DkTrim([string]$t) { return $t.Trim([char[]]@([char]32, [char]9, [char]13)) }
function DkKey([string]$k) { $parts = @(); foreach ($p in $k.Split('.')) { $p = DkTrim $p; if ($p.Length -ge 2 -and (($p.StartsWith('"') -and $p.EndsWith('"')) -or ($p.StartsWith("'") -and $p.EndsWith("'")))) { $p = $p.Substring(1, $p.Length - 2) }; $parts += $p }; return ($parts -join '.') }
function DkValue($z, [string]$line, [int]$from) {
$i = $from; $q3 = '"""'; $s3 = "'''"
while ($i -lt $line.Length) {
$c = [string]$line[$i]
if ($c -ceq '#') { return }
$d = ''; if ($i + 3 -le $line.Length) { $d = $line.Substring($i, 3) }
if ($d -ceq $q3 -or $d -ceq $s3) { $cl = $line.IndexOf($d, $i + 3, [StringComparison]::Ordinal); if ($cl -lt 0) { $z.ml = $d; return }; $i = $cl + 3 } elseif ($c -ceq '"') { $j = $i + 1; while ($j -lt $line.Length -and [string]$line[$j] -cne '"') { if ([string]$line[$j] -ceq '\') { $j += 2 } else { $j++ } }; if ($j -ge $line.Length) { DkFail 'unclosed string' }; $i = $j + 1 } elseif ($c -ceq "'") { $j = $line.IndexOf("'", $i + 1, [StringComparison]::Ordinal); if ($j -lt 0) { DkFail 'unclosed string' }; $i = $j + 1 } else { if ($c -ceq '[' -or $c -ceq '{') { $z.depth++ }; if ($c -ceq ']' -or $c -ceq '}') { $z.depth-- }; if ($z.depth -lt 0) { DkFail 'unexpected bracket' }; $i++ }
}
}
function DkHeader([string]$t) {
$arr = $t.StartsWith('[['); if ($arr) { $rest = $t.Substring(2) } else { $rest = $t.Substring(1) }
$p = $rest.IndexOf(']'); if ($p -le 0) { return $null }
$name = $rest.Substring(0, $p); if ($name.Contains('[')) { return $null }
$after = $rest.Substring($p); if ($arr) { if (-not $after.StartsWith(']]')) { return $null }; $after = $after.Substring(2) } else { $after = $after.Substring(1) }
$after = $after.TrimStart([char[]]@([char]32, [char]9)); if ($after -cne '' -and -not $after.StartsWith('#')) { return $null }
return @{ array = $arr; name = $name }
}
function DkToml([string]$s) {
$z = @{ ok = $true; error = $null; hdrStart = -1; regionEnd = -1; lines = @(); ml = ''; depth = 0 }
$kp = '([A-Za-z0-9_-]+|"[^"]*"|''[^'']*'')'; $keyre = '^' + $kp + '([ \t]*[.][ \t]*' + $kp + ')*[ \t]*='; $dt = 'mcp_servers.docket'
$tl = $s.Split([char]10); $starts = @(); $at = 0; foreach ($one in $tl) { $starts += $at; $at += $one.Length + 1 }
$kinds = @(); $table = ''; $hdr = -1; $endi = -1
try {
for ($n = 0; $n -lt $tl.Length; $n++) {
$line = $tl[$n]
if ($z.ml -cne '') { $kinds += 'cont'; $cl = $line.IndexOf($z.ml, [StringComparison]::Ordinal); if ($cl -ge 0) { $z.ml = ''; DkValue $z $line ($cl + 3) }; continue }
if ($z.depth -gt 0) { $kinds += 'cont'; DkValue $z $line 0; continue }
$t = DkTrim $line
if ($t -ceq '') { $kinds += 'blank'; continue }
if ($t.StartsWith('#')) { $kinds += 'comment'; continue }
if ($t.StartsWith('[')) { $h = DkHeader $t; if ($null -eq $h) { DkFail ('bad table header on line ' + ($n + 1)) }; $kinds += 'header'; $table = DkKey $h.name; if ($hdr -ge 0 -and $endi -lt 0) { $endi = $n }; if ($table -ceq $dt -and -not $h.array) { if ($hdr -ge 0) { DkFail 'docket table twice' }; $hdr = $n; $z.hdrStart = $starts[$n] }; continue }
$m = [regex]::Match($t, $keyre); if (-not $m.Success) { DkFail ('bad line ' + ($n + 1)) }
$kinds += 'key'; $key = DkKey $m.Value.Substring(0, $m.Value.Length - 1); if ($table -ceq '') { $full = $key } else { $full = $table + '.' + $key }
$indk = ($table -ceq $dt) -or $table.StartsWith($dt + '.', [StringComparison]::Ordinal)
if ((($full -ceq $dt) -or $full.StartsWith($dt + '.', [StringComparison]::Ordinal)) -and -not $indk) { DkFail 'docket defined another way' }
DkValue $z $t $m.Value.Length
}
if ($z.ml -cne '') { DkFail 'unclosed string' }
if ($z.depth -ne 0) { DkFail 'unclosed bracket' }
if ($hdr -ge 0) { if ($endi -lt 0) { $endi = $tl.Length }; $last = $endi - 1; while ($last -gt $hdr -and ($kinds[$last] -ceq 'blank' -or $kinds[$last] -ceq 'comment')) { $last-- }; $z.regionEnd = $starts[$last] + $tl[$last].Length + 1; $z.lines = @($tl[$hdr..($endi - 1)]) }
} catch { $m = [string]$_.Exception.Message; if (-not $m.StartsWith('dk:')) { throw }; $z.ok = $false; $z.error = $m.Substring(3) }
return $z
}
function DkCanon([string]$client, [string]$s) {
if ($client -ceq 'codex') { $r = DkToml $s; if (-not $r.ok) { return '!invalid' }; if ($r.hdrStart -lt 0) { return $null }; $o = @(); foreach ($l in $r.lines) { $t = DkTrim $l; if ($t -cne '' -and -not $t.StartsWith('#')) { $o += $t } }; return ($o -join [string][char]10) }
$r = DkJson $s; if (-not $r.ok) { return '!invalid' }; if ($r.dkStart -lt 0) { return $null }; return (DkCompact $s $r.dkStart $r.dkEnd)
}
function Get-DkHash([string]$s) { -join ($sha.ComputeHash($enc.GetBytes($s.Replace("`r", ''))) | ForEach-Object { $_.ToString('x2') }) }
function Read-DkBytes([string]$f) { $enc.GetString([IO.File]::ReadAllBytes($f)) }
function Get-DkManifest([string]$c) {
  $d = Join-Path $root ".$c"
  foreach ($n in @('.docket-manifest.json', '.tasklite-manifest.json')) {
    $m = Join-Path $d $n
    if (Test-Path -LiteralPath $m -PathType Leaf) { return $m }
  }
  return $null
}
function Get-LocalHash([string]$k, [string]$c) {
  if ($k -ceq 'agents_block') {
    $n = 'AGENTS.md'; if ($c -ceq 'claude') { $n = 'CLAUDE.md' }
    $f = Join-Path $root $n
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { return $null }
    $x = (Read-DkBytes $f).Replace("`r", '')
    $mb = $B; $me = $E
    if ($x.IndexOf($B, $ord) -lt 0) { $mb = $OB; $me = $OE }
    $i = $x.IndexOf($mb, $ord); $j = $x.IndexOf($me, $ord)
    if ($i -lt 0 -or $j -lt $i) { return $null }
    $x = $x.Substring($i + $mb.Length, $j - $i - $mb.Length)
    if ($x.StartsWith("`n", $ord)) { $x = $x.Substring(1) }
    if ($x.EndsWith("`n", $ord)) { $x = $x.Substring(0, $x.Length - 1) }
    return (Get-DkHash $x)
  }
  if ($k -ceq 'connection') {
    $n = '.codex/config.toml'; if ($c -ceq 'claude') { $n = '.mcp.json' }
    $f = Join-Path $root $n
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { return $null }
    $x = DkCanon $c (Read-DkBytes $f)
    if ($null -eq $x) { return $null }
    if ($x -ceq '!invalid') { return ('0' * 64) }
    return (Get-DkHash $x)
  }
  if ($k -cmatch '^skill:([a-z0-9-]+)--([a-z0-9-]+)$') { $f = Join-Path $root (".$c/skills/" + $Matches[1] + '/references/' + $Matches[2] + '.md') }
  elseif ($k.StartsWith('skill:', $ord)) { $f = Join-Path $root (".$c/skills/" + $k.Substring(6) + '/SKILL.md') }
  elseif ($k.StartsWith('script:', $ord)) { $f = Join-Path $root (".$c/" + $k.Substring(7)) }
  else { return $null }
  if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { return $null }
  return (Get-DkHash (Read-DkBytes $f))
}

$clients = @(); $seen = ''
foreach ($c in @('claude', 'codex')) {
  if ($only -and $only -cne $c) { continue }
  $m = Get-DkManifest $c
  if ($m) {
    $j = [IO.File]::ReadAllText($m) | ConvertFrom-Json
    if ([string]$j.target -cne 'repo') { Stop-Update "$m isn't a repo install." }
    $p = [string]$j.project
    if (-not $p) { Stop-Update "$m names no project. Pass --project KEY." }
    if ($project -and $project -cne $p) { Stop-Update "this checkout is installed for $p, not $project." }
    if ($seen -and $seen -cne $p) { Stop-Update "the clients here are installed for different projects ($seen and $p)." }
    $seen = $p; $clients += $c
  } elseif ($only -ceq $c) { $clients += $c }
}
if ($clients.Count -eq 0) { Stop-Update 'no Docket install here. Pass --project KEY and --client claude or codex.' }
if (-not $project) { $project = $seen }
if (-not $project) { Stop-Update 'pass --project KEY for a first install.' }

if (-not $url) {
  foreach ($f in @((Join-Path $root '.mcp.json'), (Join-Path $root '.codex/config.toml'))) {
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { continue }
    $lines = [IO.File]::ReadAllLines($f)
    for ($i = 0; $i -lt $lines.Count -and -not $url; $i++) {
      if ($lines[$i] -notmatch 'docket') { continue }
      $end = [Math]::Min($i + 6, $lines.Count - 1)
      $hit = [regex]::Match(($lines[$i..$end] -join ' '), 'https?://[^"\s]+/mcp')
      if ($hit.Success) { $url = $hit.Value }
    }
    if ($url) { break }
  }
}
if (-not $url) { $url = 'http://127.0.0.1:7420' }
$url = $url.TrimEnd('/'); if ($url.EndsWith('/mcp')) { $url = $url.Substring(0, $url.Length - 4) }

function Invoke-Update([string]$json, [string]$out) {
  $req = [Net.HttpWebRequest]::Create("$url/agent/update")
  $req.Method = 'POST'; $req.ContentType = 'application/json'; $req.Proxy = $null
  $req.Timeout = 60000; $req.ReadWriteTimeout = 60000
  if ($env:DOCKET_TOKEN) { $req.Headers.Add('Authorization', "Bearer $env:DOCKET_TOKEN") }
  $bytes = $utf8.GetBytes($json)
  try {
    $st = $req.GetRequestStream(); try { $st.Write($bytes, 0, $bytes.Length) } finally { $st.Close() }
    $res = $req.GetResponse()
    try {
      $fs = [IO.File]::Create($out)
      try { $res.GetResponseStream().CopyTo($fs) } finally { $fs.Close() }
    } finally { $res.Close() }
    return @{ code = 200; body = '' }
  } catch {
    $e = $_.Exception
    while ($e -and -not ($e -is [Net.WebException])) { $e = $e.InnerException }
    if ($e -and $e.Response) {
      $sr = New-Object IO.StreamReader($e.Response.GetResponseStream(), [Text.Encoding]::UTF8)
      try { return @{ code = [int]$e.Response.StatusCode; body = $sr.ReadToEnd() } } finally { $sr.Close(); $e.Response.Close() }
    }
    return @{ code = 0; body = '' }
  }
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('docket-update-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  $tar = 'tar'
  if ($env:SystemRoot) { $w = Join-Path $env:SystemRoot 'System32/tar.exe'; if (Test-Path -LiteralPath $w) { $tar = $w } }
  $steps = @{}
  foreach ($c in $clients) {
    $files = New-Object System.Collections.ArrayList
    $listed = @{}
    $from = $null
    $m = Get-DkManifest $c
    if ($m) {
      $j = [IO.File]::ReadAllText($m) | ConvertFrom-Json
      if ([string]$j.install_id -cmatch '^ins_[0-9A-Za-z]+$') { $from = [string]$j.install_id }
      foreach ($r in @($j.files)) {
        $k = [string]$r.key; $v = [string]$r.version_id; $s = [string]$r.sha256
        if ($k.StartsWith('skill:tasklite-', $ord)) { continue }
        if ($k -cnotmatch '^(agents_block|connection|skill:[a-z0-9-]+|script:[A-Za-z0-9._-]+)$') { continue }
        if ($v -cnotmatch '^[A-Za-z0-9:._-]+$' -or $s -cnotmatch '^[0-9a-fA-F]{64}$') { continue }
        $listed[$k] = $true
        $got = Get-LocalHash $k $c
        if ($got) { [void]$files.Add([ordered]@{ key = $k; sha256 = $got; sent = $s; version_id = $v }) }
      }
    }
    foreach ($k in @('agents_block', 'connection', 'script:docket-check.sh', 'script:docket-check.ps1', 'script:docket-wait.sh', 'script:docket-wait.ps1', 'script:docket-update.sh', 'script:docket-update.ps1', 'script:docket-mcp.cjs')) {
      if ($listed.ContainsKey($k)) { continue }
      $got = Get-LocalHash $k $c
      if ($got) { [void]$files.Add([ordered]@{ key = $k; sha256 = $got }) }
    }
    $sk = Join-Path $root ".$c/skills"
    if (Test-Path -LiteralPath $sk) {
      foreach ($x in @(Get-ChildItem -LiteralPath $sk -Directory -Force -Filter 'docket-*')) {
        if ($x.Name -cnotmatch '^[a-z0-9-]{1,60}$' -or $listed.ContainsKey('skill:' + $x.Name)) { continue }
        $got = Get-LocalHash ('skill:' + $x.Name) $c
        if ($got) { [void]$files.Add([ordered]@{ key = 'skill:' + $x.Name; sha256 = $got }) }
      }
    }
    $o = [ordered]@{ project = $project; client = $c }
    if ($from) { $o.from = $from }
    $o.files = @($files)
    $json = ConvertTo-Json -InputObject $o -Depth 4 -Compress
    $tgz = Join-Path $tmp "$c.tgz"
    $r = Invoke-Update $json $tgz
    if ($r.code -eq 0) { Stop-Update "Docket isn't reachable at $url. Start it, or pass --url. Nothing was written." }
    if ($r.code -eq 401) { Stop-Update 'Docket is in protected mode and refused the request. Set the DOCKET_TOKEN environment variable, then run this again. Nothing was written.' }
    if ($r.code -ne 200) {
      $msg = ([regex]::Match($r.body, '"message":"([^"]*)"')).Groups[1].Value
      if (-not $msg) { $msg = 'no details' }
      Stop-Update "Docket refused the update ($($r.code)): $msg. Nothing was written."
    }
    $to = Join-Path $tmp $c
    New-Item -ItemType Directory -Path $to | Out-Null
    & $tar -xzf $tgz -C $to
    if ($LASTEXITCODE) { Stop-Update "couldn't unpack Docket's answer. Nothing was written." }
    $here = Join-Path $to 'docket-update'
    $i = Join-Path $here 'install.ps1'
    $sb = $null
    if (Test-Path -LiteralPath $i -PathType Leaf) { $sb = [scriptblock]::Create((Get-Content -Raw -LiteralPath $i)) }
    $steps[$c] = @{ here = $here; run = $sb }
  }

  # Every client is checked before any of them writes.
  foreach ($c in $clients) {
    $s = $steps[$c]
    if ($s.run) {
      try { & $s.run $s.here $root 'check' | Out-Null }
      catch { Stop-Update ("$($_.Exception.Message -replace '^Docket: ', '') Stopped before writing anything. Fix that, then run this again.") }
    }
  }

  # Apply, and say exactly what changed.
  $changed = 0; $kept = 0
  foreach ($c in $clients) {
    $s = $steps[$c]
    $label = 'Codex'; if ($c -ceq 'claude') { $label = 'Claude Code' }
    $log = @()
    if ($s.run) {
      try { $log = @(& $s.run $s.here $root) }
      catch { Stop-Update "$($label): the install step failed part way: $($_.Exception.Message) Check 'git status' in $root." }
    }
    $plan = @([IO.File]::ReadAllLines((Join-Path $s.here 'plan.txt')) | Where-Object { $_ })
    $n = 0
    foreach ($l in $plan) {
      $w = $l.Split("`t")[0]
      if ($w -ceq 'added' -or $w -ceq 'updated' -or $w -ceq 'removed') { $n++; $changed++ }
      elseif ($w -ceq 'kept') { $kept++ }
    }
    if ($n -eq 0) { "$($label): already current." } else { "$($label): $n file(s) changed." }
    foreach ($l in $plan) {
      $p = $l.Split("`t")
      if ($p[0] -ceq 'same') { continue }
      $note = ''; if ($p.Count -gt 2 -and $p[2]) { $note = " ($($p[2]))" }
      '  {0,-8} {1}{2}' -f $p[0], $p[1], $note
    }
    foreach ($x in $log) { if ([string]$x -cmatch '^  (removed|kept|left) ' -and [string]$x -cnotmatch '/references/') { [string]$x } }
  }
  if ($kept -gt 0) { "Kept $kept file(s) edited locally. The owner can Adopt, Restore or Keep local in Docket's Agent files." }
  if ($changed -gt 0) { 'Nothing was committed or pushed. Commit these files through your normal process.' }
} finally {
  Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
}
