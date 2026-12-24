# Docket docket-check (Agent files). Hashes the installed agent files, compares
# them with .docket-manifest.json, and prints the report to pass as instructions
# on claim_lead: one line of JSON, with the text only of files that differ.
# It reads only: it writes and downloads nothing.
param([string]$Dir)
$ErrorActionPreference = 'Stop'
if (-not $Dir) { $Dir = $PSScriptRoot }
$here = (Resolve-Path -LiteralPath $Dir).ProviderPath
$base = Split-Path -Parent $here
$m = Join-Path $here '.docket-manifest.json'
if (-not (Test-Path -LiteralPath $m -PathType Leaf)) {
  $o = Join-Path $here '.tasklite-manifest.json'
  if (Test-Path -LiteralPath $o -PathType Leaf) { $m = $o }
}
if (-not (Test-Path -LiteralPath $m -PathType Leaf)) { throw "No Docket install found: $m is missing." }
$enc = [Text.Encoding]::GetEncoding(28591)
$utf8 = New-Object Text.UTF8Encoding $false
$B = '<!-- docket:begin -->'
$E = '<!-- docket:end -->'
$OB = '<!-- tasklite:begin -->'
$OE = '<!-- tasklite:end -->'
$ord = [StringComparison]::Ordinal
$sha = [Security.Cryptography.SHA256]::Create()
function TlHash([string]$s) { -join ($sha.ComputeHash($enc.GetBytes($s)) | ForEach-Object { $_.ToString('x2') }) }
$j = [IO.File]::ReadAllText($m) | ConvertFrom-Json
$out = New-Object System.Collections.ArrayList
$known = @($j.files | ForEach-Object { $_.key })
function Add-File([string]$k, [string]$x, [bool]$withText) {
  $e = [ordered]@{ key = $k; sha256 = (TlHash $x) }
  if ($withText) {
    $t = $utf8.GetString($enc.GetBytes($x))
    if ($t.Length -le 50000) { $e.content = $t }
  }
  [void]$out.Add($e)
}
foreach ($r in $j.files) {
  if ($r.key -eq 'connection' -or $r.key -like 'script:*') { continue }
  $f = Join-Path $base $r.path
  if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { continue }
  $x = $enc.GetString([IO.File]::ReadAllBytes($f)).Replace("`r", '')
  if ($r.key -eq 'agents_block') {
    $mb = $B; $me = $E
    if ($x.IndexOf($B, $ord) -lt 0) { $mb = $OB; $me = $OE }
    $i = $x.IndexOf($mb, $ord); $k = $x.IndexOf($me, $ord)
    if ($i -lt 0 -or $k -lt $i) { continue }
    $x = $x.Substring($i + $mb.Length, $k - $i - $mb.Length)
    if ($x.StartsWith("`n", $ord)) { $x = $x.Substring(1) }
    if ($x.EndsWith("`n", $ord)) { $x = $x.Substring(0, $x.Length - 1) }
  }
  $same = (TlHash $x) -eq $r.sha256
  # A skill reference is reported only when it differs (decision 66), so a claim stays small.
  if ($same -and $r.key -like 'skill:*--*') { continue }
  Add-File $r.key $x (-not $same)
}
$sk = Join-Path $here 'skills'
if (Test-Path -LiteralPath $sk) {
  $dirs = @(Get-ChildItem -LiteralPath $sk -Directory -Force -Filter 'docket-*' | Sort-Object Name) + @(Get-ChildItem -LiteralPath $sk -Directory -Force -Filter 'tasklite-*' | Sort-Object Name)
  foreach ($d in $dirs) {
    $y = $d.Name
    if ($y -cnotmatch '^[a-z0-9-]{1,60}$' -or $known -contains ('skill:' + $y)) { continue }
    if ($out.Count -ge 60) { break }
    $f = Join-Path $d.FullName 'SKILL.md'
    if (Test-Path -LiteralPath $f -PathType Leaf) {
      Add-File ('skill:' + $y) ($enc.GetString([IO.File]::ReadAllBytes($f)).Replace("`r", '')) $true
    } else {
      Add-File ('skill:' + $y) '' $false
    }
  }
}
$o = [ordered]@{ install_id = $j.install_id; files = @($out) }
$json = ConvertTo-Json -InputObject $o -Depth 4 -Compress
[regex]::Replace($json, '[^\x00-\x7F]', { param($c) '\u{0:x4}' -f [int][char]$c.Value })
