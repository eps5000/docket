# Foreground wrapper only. Installation, registration and scheduling are separate owner actions.
param(
  [Parameter(Mandatory = $true)][string]$Node,
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$CapabilityFile,
  [Parameter(Mandatory = $true)][string]$StateDir,
  [Parameter(Mandatory = $true)][string]$CommandWorkdir
)

$runner = Join-Path $PSScriptRoot 'docket-promote.mjs'
& $Node $runner serve --url $Url --capability-file $CapabilityFile --state-dir $StateDir --cwd $CommandWorkdir
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
